import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import {
  addOutbox,
  claimProcessed,
  db,
  obligations,
  paymentOutbox,
  paymentProcessedEvents,
  payments,
  refunds,
} from "@ph/db";
import { getLogger, makeEvent, newId } from "@ph/core";
import type { Bus } from "@ph/bus";
import { paymentReference, paymentSucceededEvent, simRequest } from "./lib";

const logger = getLogger("payment:consumers");

const WAIVER_CATEGORIES = new Set(["SC", "ST", "EWS", "PWD", "EX_SERVICEMAN"]);

const submittedSchema = z.object({
  applicationId: z.string().uuid(),
  candidateId: z.string().uuid(),
  waiverRequested: z.boolean().optional().default(false),
  waiverCategory: z.string().nullable().optional(),
  submittedAt: z.string().optional(),
});

const objectionCreatedSchema = z.object({
  objectionId: z.string().uuid(),
  candidateId: z.string().uuid(),
  applicationId: z.string().uuid(),
  amountPaise: z.number().int().positive().optional(),
});

const objectionUpheldSchema = z.object({
  objectionId: z.string().uuid(),
  candidateId: z.string().uuid(),
  applicationId: z.string().uuid().optional(),
  amountPaise: z.number().int().positive().optional(),
});

export async function registerConsumers(bus: Bus): Promise<void> {
  await bus.consumeEvents(
    "events.payment",
    ["application.submitted", "objection.created", "objection.upheld"],
    async ({ envelope }) => {
      if (envelope.type === "application.submitted") {
        await onApplicationSubmitted(envelope.payload, envelope.id, envelope.correlationId);
      } else if (envelope.type === "objection.created") {
        await onObjectionCreated(envelope.payload, envelope.id, envelope.correlationId);
      } else if (envelope.type === "objection.upheld") {
        await onObjectionUpheld(envelope.payload, envelope.correlationId);
      }
    },
    10,
  );
}

async function onApplicationSubmitted(
  raw: unknown,
  eventId: string,
  correlationId: string,
): Promise<void> {
  const payload = submittedSchema.parse(raw);
  await db().transaction(async (tx) => {
    if (!(await claimProcessed(tx, paymentProcessedEvents, "application-submitted", eventId))) {
      return;
    }
    const existing = await tx
      .select()
      .from(obligations)
      .where(
        and(
          eq(obligations.applicationId, payload.applicationId),
          eq(obligations.purpose, "EXAM_FEE"),
        ),
      )
      .limit(1);
    if (existing.length) return;

    const waived = payload.waiverRequested && WAIVER_CATEGORIES.has(payload.waiverCategory || "");
    const now = new Date();
    const [obligation] = await tx
      .insert(obligations)
      .values({
        applicationId: payload.applicationId,
        candidateId: payload.candidateId,
        purpose: "EXAM_FEE",
        amountPaise: waived ? 0 : 50_000,
        status: waived ? "WAIVED" : "PENDING",
        paymentReference: paymentReference(),
        waiverReason: waived ? `Eligible category ${payload.waiverCategory}` : null,
        paidAt: waived ? now : null,
      })
      .returning();

    await addOutbox(
      tx,
      paymentOutbox,
      makeEvent(
        "obligation.created",
        {
          obligationId: obligation.id,
          applicationId: obligation.applicationId,
          objectionId: null,
          candidateId: obligation.candidateId,
          purpose: obligation.purpose,
          amountPaise: obligation.amountPaise,
          paymentReference: obligation.paymentReference,
        },
        { producer: "payment", correlationId },
      ),
    );

    if (waived) {
      const [payment] = await tx
        .insert(payments)
        .values({
          obligationId: obligation.id,
          idempotencyKey: `waiver:${obligation.id}`,
          gatewayRef: `waiver:${obligation.id}`,
          amountPaise: 0,
          status: "SUCCESS",
          method: "WAIVER",
        })
        .returning();
      const event = paymentSucceededEvent({
        paymentId: payment.id,
        obligationId: obligation.id,
        applicationId: obligation.applicationId,
        objectionId: null,
        candidateId: obligation.candidateId,
        purpose: obligation.purpose,
        amountPaise: 0,
        method: "WAIVER",
        gatewayRef: `waiver:${obligation.id}`,
        paidAt: now,
        correlationId,
      });
      await addOutbox(tx, paymentOutbox, event);
      logger.info({ applicationId: payload.applicationId, obligationId: obligation.id }, "fee waived");
    } else {
      logger.info(
        { applicationId: payload.applicationId, obligationId: obligation.id },
        "exam fee obligation created",
      );
    }
  });
}

async function onObjectionCreated(
  raw: unknown,
  eventId: string,
  correlationId: string,
): Promise<void> {
  const payload = objectionCreatedSchema.parse(raw);
  await db().transaction(async (tx) => {
    if (!(await claimProcessed(tx, paymentProcessedEvents, "objection-created", eventId))) {
      return;
    }
    const existing = await tx
      .select()
      .from(obligations)
      .where(eq(obligations.objectionId, payload.objectionId))
      .limit(1);
    if (existing.length) return;
    const amount = payload.amountPaise || 10_000;
    const [obligation] = await tx
      .insert(obligations)
      .values({
        objectionId: payload.objectionId,
        applicationId: payload.applicationId,
        candidateId: payload.candidateId,
        purpose: "OBJECTION_FEE",
        amountPaise: amount,
        status: "PENDING",
        paymentReference: paymentReference("OBJ"),
      })
      .returning();
    await addOutbox(
      tx,
      paymentOutbox,
      makeEvent(
        "obligation.created",
        {
          obligationId: obligation.id,
          applicationId: obligation.applicationId,
          objectionId: obligation.objectionId,
          candidateId: obligation.candidateId,
          purpose: obligation.purpose,
          amountPaise: obligation.amountPaise,
          paymentReference: obligation.paymentReference,
        },
        { producer: "payment", correlationId },
      ),
    );
  });
}

async function onObjectionUpheld(raw: unknown, correlationId: string): Promise<void> {
  const payload = objectionUpheldSchema.parse(raw);

  const rows = await db()
    .select({ obligation: obligations, payment: payments })
    .from(obligations)
    .leftJoin(
      payments,
      and(eq(payments.obligationId, obligations.id), eq(payments.status, "SUCCESS")),
    )
    .where(
      and(
        eq(obligations.objectionId, payload.objectionId),
        eq(obligations.purpose, "OBJECTION_FEE"),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) {
    logger.warn({ objectionId: payload.objectionId }, "upheld objection has no fee obligation");
    return;
  }
  if (!row.payment) {
    logger.warn({ objectionId: payload.objectionId }, "upheld objection was never paid; no refund due");
    return;
  }

  const amountPaise = row.obligation.amountPaise;
  const idempotencyKey = `refund:${payload.objectionId}`;

  await db()
    .insert(refunds)
    .values({
      objectionId: payload.objectionId,
      paymentId: row.payment.id,
      obligationId: row.obligation.id,
      amountPaise,
      status: "PENDING",
      idempotencyKey,
    })
    .onConflictDoNothing();

  const [refund] = await db()
    .select()
    .from(refunds)
    .where(eq(refunds.objectionId, payload.objectionId))
    .limit(1);
  if (!refund) throw new Error("refund row missing");
  if (refund.status === "SUCCESS") {
    logger.info({ objectionId: payload.objectionId }, "refund already completed");
    return;
  }

  const res = await simRequest("POST", "/refund", {
    idempotencyKey,
    refundKey: idempotencyKey,
    gatewayRef: row.payment.gatewayRef,
    amountPaise,
    obligationId: row.obligation.id,
  });
  if (res.httpStatus !== 200 || res.body?.status !== "SUCCESS") {
    throw new Error(`gateway refund failed: ${res.httpStatus} ${JSON.stringify(res.body)}`);
  }
  const refundRef = res.body.refundRef || `rf_${newId().slice(0, 12)}`;

  await db().transaction(async (tx) => {
    const updatedRefund = await tx
      .update(refunds)
      .set({ status: "SUCCESS", gatewayRef: refundRef, updatedAt: new Date() })
      .where(and(eq(refunds.id, refund.id), sql`${refunds.status} <> 'SUCCESS'`))
      .returning();
    if (!updatedRefund.length) return;
    await tx
      .update(obligations)
      .set({ status: "REFUNDED", updatedAt: new Date() })
      .where(eq(obligations.id, row.obligation.id));
    await addOutbox(
      tx,
      paymentOutbox,
      makeEvent(
        "refund.succeeded",
        {
          refundId: refund.id,
          objectionId: payload.objectionId,
          obligationId: row.obligation.id,
          paymentId: row.payment!.id,
          candidateId: row.obligation.candidateId,
          amountPaise,
          gatewayRef: refundRef,
          refundedAt: new Date().toISOString(),
        },
        { producer: "payment", correlationId },
      ),
    );
    logger.info({ objectionId: payload.objectionId, refundRef }, "objection fee refunded");
  });
}

