import { z } from "zod";
import { and, eq, notInArray } from "drizzle-orm";
import {
  applicationProcessedEvents,
  applications,
  applicationStatusHistory,
  claimProcessed,
  db,
  paymentProjection,
} from "@ph/db";
import { getLogger, type EventEnvelope } from "@ph/core";
import type { Bus } from "@ph/bus";
import { enqueueConfirmed } from "./lib";

const logger = getLogger("application:consumers");

const paymentSucceeded = z.object({
  applicationId: z.string().uuid().nullable().optional(),
  objectionId: z.string().uuid().nullable().optional(),
  candidateId: z.string().uuid(),
  obligationId: z.string().uuid(),
  paymentId: z.string().uuid().optional(),
  amountPaise: z.number().int().nonnegative(),
  purpose: z.enum(["EXAM_FEE", "OBJECTION_FEE"]),
  method: z.string().optional(),
  paidAt: z.string().optional(),
});

const paymentFailed = z.object({
  applicationId: z.string().uuid().nullable().optional(),
  purpose: z.enum(["EXAM_FEE", "OBJECTION_FEE"]).optional(),
  reason: z.string().optional(),
});

export async function registerConsumers(bus: Bus): Promise<void> {
  await bus.consumeEvents(
    "events.application",
    ["payment.succeeded", "payment.failed", "refund.succeeded"],
    async ({ envelope }) => {
      if (envelope.type === "payment.succeeded") {
        await onPaymentSucceeded(envelope);
      } else if (envelope.type === "payment.failed") {
        await onPaymentFailed(envelope);
      } else {
        // refund.succeeded does not change the application state.
        logger.debug({ eventId: envelope.id }, "refund event noted");
      }
    },
    10,
  );
}

async function onPaymentSucceeded(envelope: EventEnvelope): Promise<void> {
  const payload = paymentSucceeded.parse(envelope.payload);
  if (payload.purpose !== "EXAM_FEE" || !payload.applicationId) return;

  await db().transaction(async (tx) => {
    if (
      !(await claimProcessed(
        tx,
        applicationProcessedEvents,
        "payment-succeeded",
        envelope.id,
      ))
    ) {
      return;
    }

    const paidAt = payload.paidAt ? new Date(payload.paidAt) : new Date();
    await tx
      .insert(paymentProjection)
      .values({
        applicationId: payload.applicationId!,
        obligationId: payload.obligationId,
        status: payload.method === "WAIVER" ? "WAIVED" : "PAID",
        amountPaise: payload.amountPaise,
        updatedAt: paidAt,
      })
      .onConflictDoUpdate({
        target: paymentProjection.applicationId,
        set: {
          obligationId: payload.obligationId,
          status: payload.method === "WAIVER" ? "WAIVED" : "PAID",
          amountPaise: payload.amountPaise,
          updatedAt: paidAt,
        },
      });

    const [updated] = await tx
      .update(applications)
      .set({
        status: "CONFIRMED",
        waiverStatus: payload.method === "WAIVER" ? "APPROVED" : "NONE",
        updatedAt: paidAt,
      })
      .where(
        and(
          eq(applications.id, payload.applicationId!),
          notInArray(applications.status, ["CONFIRMED", "CANCELLED"]),
        ),
      )
      .returning();

    if (!updated) return;

    await tx.insert(applicationStatusHistory).values({
      applicationId: updated.id,
      status: "CONFIRMED",
      note:
        payload.method === "WAIVER"
          ? "Fee waiver approved; application confirmed"
          : "Exam fee received; application confirmed",
    });
    await enqueueConfirmed(tx, updated.id, envelope.correlationId);
    logger.info(
      { applicationId: updated.id, eventId: envelope.id },
      "application confirmed",
    );
  });
}

async function onPaymentFailed(envelope: EventEnvelope): Promise<void> {
  const payload = paymentFailed.parse(envelope.payload);
  if (!payload.applicationId) return;
  await db().transaction(async (tx) => {
    if (
      !(await claimProcessed(
        tx,
        applicationProcessedEvents,
        "payment-failed",
        envelope.id,
      ))
    ) {
      return;
    }
    await tx
      .update(paymentProjection)
      .set({ status: "FAILED", updatedAt: new Date() })
      .where(eq(paymentProjection.applicationId, payload.applicationId!));
  });
}
