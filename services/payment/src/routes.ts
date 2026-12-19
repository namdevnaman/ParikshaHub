import { Router } from "express";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  addOutbox,
  db,
  gatewayEvents,
  obligations,
  paymentOutbox,
  payments,
  reconciliationRuns,
  refunds,
} from "@ph/db";
import {
  ApiError,
  STAFF_ROLES,
  asyncHandler,
  conflict,
  env,
  forbidden,
  makeEvent,
  newId,
  notFound,
  pageParams,
  requireRole,
  verifyWebhook,
} from "@ph/core";
import {
  applyPaymentSuccess,
  simCharge,
  simRequest,
  type Obligation,
  type Payment,
} from "./lib";

export const router: Router = Router();

const paySchema = z.object({
  scenario: z.string().max(40).optional(),
  delayMs: z.number().int().min(0).max(600_000).optional(),
  lateDelayMs: z.number().int().min(0).max(600_000).optional(),
  noCallback: z.boolean().optional(),
});

const webhookSchema = z.object({
  eventId: z.string().min(4),
  type: z.enum(["payment.succeeded", "payment.failed"]),
  gatewayRef: z.string().min(3),
  idempotencyKey: z.string().min(3),
  obligationId: z.string().uuid(),
  amountPaise: z.number().int().nonnegative(),
  status: z.string(),
  method: z.string().optional(),
  occurredAt: z.string().optional(),
});

type AttemptResult =
  | { paid: true; obligation: Obligation; payment?: Payment }
  | { paid: false; payment: Payment; obligation: Obligation };

async function loadObligationForAuth(id: string, auth: { role: string; candidateId?: string }) {
  const [obligation] = await db().select().from(obligations).where(eq(obligations.id, id)).limit(1);
  if (!obligation) throw notFound("Payment obligation not found");
  if (auth.role === "CANDIDATE" && obligation.candidateId !== auth.candidateId) {
    throw forbidden("This payment belongs to another candidate");
  }
  return obligation;
}

router.post(
  "/api/pay/obligations/:id/pay",
  requireRole("CANDIDATE", "FINANCE", "EXAM_ADMIN"),
  asyncHandler(async (req, res) => {
    const body = paySchema.parse(req.body || {});
    const auth = req.auth;
    if (!auth) throw new ApiError(401, "UNAUTHENTICATED", "Sign in required");
    const obligation = await loadObligationForAuth(req.params.id, auth);

    if (["PAID", "WAIVED", "REFUNDED"].includes(obligation.status)) {
      const [payment] = await db()
        .select()
        .from(payments)
        .where(and(eq(payments.obligationId, obligation.id), eq(payments.status, "SUCCESS")))
        .limit(1);
      res.json({ alreadyPaid: true, obligation, payment: payment || null });
      return;
    }
    if (obligation.status === "CANCELLED") throw conflict("This obligation is cancelled");

    const headerKey = req.header("Idempotency-Key");
    const attempt: AttemptResult = await db().transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(obligations)
        .where(eq(obligations.id, obligation.id))
        .for("update");
      if (["PAID", "WAIVED", "REFUNDED"].includes(locked.status)) {
        return { paid: true as const, obligation: locked };
      }
      const active = await tx
        .select()
        .from(payments)
        .where(
          and(
            eq(payments.obligationId, locked.id),
            inArray(payments.status, ["INITIATED", "PENDING"]),
          ),
        )
        .orderBy(desc(payments.createdAt))
        .limit(1);
      if (active.length) {
        return { paid: false as const, payment: active[0], obligation: locked };
      }
      let key = headerKey || `obligation:${locked.id}:${newId().slice(0, 10)}`;
      const byKey = await tx
        .select()
        .from(payments)
        .where(eq(payments.idempotencyKey, key))
        .limit(1);
      if (byKey.length) key = `${key}:retry:${newId().slice(0, 6)}`;
      const [payment] = await tx
        .insert(payments)
        .values({
          obligationId: locked.id,
          idempotencyKey: key,
          amountPaise: locked.amountPaise,
          status: "INITIATED",
        })
        .returning();
      return { paid: false as const, payment, obligation: locked };
    });

    if (attempt.paid) {
      const [payment] = await db()
        .select()
        .from(payments)
        .where(and(eq(payments.obligationId, attempt.obligation.id), eq(payments.status, "SUCCESS")))
        .limit(1);
      res.json({ alreadyPaid: true, obligation: attempt.obligation, payment: payment || null });
      return;
    }

    const { payment } = attempt;
    if (payment.status === "INITIATED" || payment.status === "PENDING") {
      // The gateway call is idempotent on our key, so re-issuing it after a
      // crash or retry cannot charge twice.
      let sim: Awaited<ReturnType<typeof simCharge>> | null = null;
      try {
        sim = await simCharge({
          idempotencyKey: payment.idempotencyKey,
          amountPaise: payment.amountPaise,
          obligationId: obligation.id,
          candidateId: obligation.candidateId,
          scenario: body.scenario,
          delayMs: body.delayMs,
          lateDelayMs: body.lateDelayMs,
          noCallback: body.noCallback,
        });
      } catch {
        sim = null; // timeout or unreachable: reconciliation will settle it
      }

      if (sim?.httpStatus === 200 && sim.body?.status === "FAILED") {
        await markPaymentFailed(payment.id, "Gateway declined the charge", req.correlationId);
      } else if (sim?.httpStatus === 200 && sim.body?.gatewayRef) {
        await db()
          .update(payments)
          .set({ gatewayRef: sim.body.gatewayRef, status: "PENDING", updatedAt: new Date() })
          .where(and(eq(payments.id, payment.id), eq(payments.status, "INITIATED")));
      } else if (payment.status === "INITIATED") {
        await db()
          .update(payments)
          .set({ status: "PENDING", updatedAt: new Date() })
          .where(and(eq(payments.id, payment.id), eq(payments.status, "INITIATED")));
      }
    }

    const [freshPayment] = await db()
      .select()
      .from(payments)
      .where(eq(payments.id, payment.id))
      .limit(1);
    const [freshObligation] = await db()
      .select()
      .from(obligations)
      .where(eq(obligations.id, obligation.id))
      .limit(1);
    res.status(202).json({
      payment: freshPayment,
      obligation: freshObligation,
      correlationId: req.correlationId,
    });
  }),
);

router.post(
  "/api/pay/webhooks/gateway",
  asyncHandler(async (req, res) => {
    const raw = req.body;
    const timestamp = req.header("x-sim-timestamp") || "";
    const signature = req.header("x-sim-signature") || "";
    const body = webhookSchema.parse(raw);
    const age = Math.abs(Date.now() - Number(timestamp));
    if (
      !timestamp ||
      Number.isNaN(age) ||
      age > 15 * 60 * 1000 ||
      !verifyWebhook(env().PAYMENT_SIM_SECRET, JSON.stringify(raw), timestamp, signature)
    ) {
      throw new ApiError(401, "INVALID_SIGNATURE", "Webhook signature is missing or invalid");
    }

    let result = "processed";
    await db().transaction(async (tx) => {
      const inserted = await tx
        .insert(gatewayEvents)
        .values({
          gatewayEventId: body.eventId,
          type: body.type,
          gatewayRef: body.gatewayRef,
          payload: body,
        })
        .onConflictDoNothing()
        .returning({ id: gatewayEvents.id });
      if (!inserted.length) {
        result = "duplicate";
        return;
      }

      const [obligation] = await tx
        .select()
        .from(obligations)
        .where(eq(obligations.id, body.obligationId))
        .for("update");
      if (!obligation) {
        result = "orphan";
        return;
      }

      let [payment] = await tx
        .select()
        .from(payments)
        .where(eq(payments.idempotencyKey, body.idempotencyKey))
        .limit(1);
      if (!payment) {
        [payment] = await tx
          .select()
          .from(payments)
          .where(eq(payments.gatewayRef, body.gatewayRef))
          .limit(1);
      }
      if (!payment) {
        [payment] = await tx
          .insert(payments)
          .values({
            obligationId: obligation.id,
            idempotencyKey: body.idempotencyKey,
            gatewayRef: body.gatewayRef,
            amountPaise: body.amountPaise,
            status: "PENDING",
            method: body.method,
          })
          .returning();
        result = "created_from_callback";
      }

      if (body.type === "payment.succeeded") {
        if (body.amountPaise !== payment.amountPaise) {
          result = "amount_mismatch";
          return;
        }
        const event = await applyPaymentSuccess(tx, {
          payment,
          obligation,
          gatewayRef: body.gatewayRef,
          method: body.method || "UPI",
          paidAt: body.occurredAt ? new Date(body.occurredAt) : new Date(),
          correlationId: req.correlationId,
        });
        result = event ? "processed" : "already_paid";
      } else {
        if (payment.status === "SUCCESS" || payment.status === "FAILED") {
          result = "ignored";
          return;
        }
        await tx
          .update(payments)
          .set({ status: "FAILED", failureReason: "Gateway reported failure", updatedAt: new Date() })
          .where(eq(payments.id, payment.id));
        await addOutbox(
          tx,
          paymentOutbox,
          makeEvent(
            "payment.failed",
            {
              paymentId: payment.id,
              obligationId: obligation.id,
              applicationId: obligation.applicationId,
              objectionId: obligation.objectionId,
              candidateId: obligation.candidateId,
              purpose: obligation.purpose,
              reason: "Gateway reported failure",
            },
            { producer: "payment", correlationId: req.correlationId },
          ),
        );
        result = "failed_recorded";
      }
    });

    res.json({ ok: true, result });
  }),
);

router.post(
  "/api/pay/reconcile",
  requireRole("FINANCE", "EXAM_ADMIN"),
  asyncHandler(async (req, res) => {
    const [run] = await db().insert(reconciliationRuns).values({ checked: 0 }).returning();
    const pending = await db()
      .select({ payment: payments, obligation: obligations })
      .from(payments)
      .innerJoin(obligations, eq(obligations.id, payments.obligationId))
      .where(and(eq(payments.status, "PENDING"), eq(obligations.status, "PENDING")))
      .limit(1000);

    let fixed = 0;
    let checked = 0;
    const conflicts: Array<{ paymentId: string; reason: string }> = [];

    for (const row of pending) {
      checked++;
      let sim;
      try {
        sim = await simRequest(
          "GET",
          `/charge/key/${encodeURIComponent(row.payment.idempotencyKey)}`,
        );
      } catch {
        continue;
      }
      if (sim.httpStatus === 404) continue;
      if (sim.httpStatus !== 200) {
        conflicts.push({ paymentId: row.payment.id, reason: `gateway status ${sim.httpStatus}` });
        continue;
      }
      if (sim.body.status === "SUCCESS") {
        const didFix = await db().transaction(async (tx) => {
          const inserted = await tx
            .insert(gatewayEvents)
            .values({
              gatewayEventId: `reconcile:${row.payment.id}`,
              type: "payment.succeeded",
              gatewayRef: sim.body.gatewayRef,
              payload: sim.body,
            })
            .onConflictDoNothing()
            .returning({ id: gatewayEvents.id });
          if (!inserted.length) return false;
          const [obligation] = await tx
            .select()
            .from(obligations)
            .where(eq(obligations.id, row.obligation.id))
            .for("update");
          const [payment] = await tx
            .select()
            .from(payments)
            .where(eq(payments.id, row.payment.id))
            .for("update");
          if (!obligation || !payment) return false;
          if (sim.body.amountPaise !== payment.amountPaise) {
            conflicts.push({ paymentId: payment.id, reason: "amount mismatch" });
            return false;
          }
          const event = await applyPaymentSuccess(tx, {
            payment,
            obligation,
            gatewayRef: sim.body.gatewayRef,
            method: sim.body.method || "UPI",
            correlationId: req.correlationId,
          });
          return !!event;
        });
        if (didFix) fixed++;
      } else if (sim.body.status === "FAILED") {
        await markPaymentFailed(row.payment.id, "Gateway status query reported failure", req.correlationId);
        fixed++;
      }
    }

    const [finished] = await db()
      .update(reconciliationRuns)
      .set({ finishedAt: new Date(), checked, fixed, conflicts })
      .where(eq(reconciliationRuns.id, run.id))
      .returning();
    res.json({ run: finished });
  }),
);

router.get(
  "/api/pay/obligations/mine",
  requireRole("CANDIDATE"),
  asyncHandler(async (req, res) => {
    const auth = req.auth!;
    if (!auth.candidateId) {
      res.json({ obligations: [] });
      return;
    }
    const rows = await db()
      .select({ obligation: obligations, payment: payments })
      .from(obligations)
      .leftJoin(payments, eq(payments.obligationId, obligations.id))
      .where(eq(obligations.candidateId, auth.candidateId))
      .orderBy(desc(obligations.createdAt), desc(payments.createdAt));
    res.json({ obligations: rows });
  }),
);

router.get(
  "/api/pay/obligations/by-objection/:objectionId",
  requireRole("CANDIDATE", "FINANCE", "EXAM_ADMIN", "HELPDESK"),
  asyncHandler(async (req, res) => {
    const auth = req.auth!;
    const [obligation] = await db()
      .select()
      .from(obligations)
      .where(
        and(
          eq(obligations.objectionId, req.params.objectionId),
          eq(obligations.purpose, "OBJECTION_FEE"),
        ),
      )
      .limit(1);
    if (!obligation) throw notFound("No fee obligation for that objection yet");
    if (auth.role === "CANDIDATE" && obligation.candidateId !== auth.candidateId) {
      throw forbidden("This payment belongs to another candidate");
    }
    const paymentRows = await db()
      .select()
      .from(payments)
      .where(eq(payments.obligationId, obligation.id))
      .orderBy(desc(payments.createdAt));
    res.json({ obligation, payments: paymentRows });
  }),
);

router.get(
  "/api/pay/obligations/:id",
  requireRole("CANDIDATE", "FINANCE", "EXAM_ADMIN", "HELPDESK"),
  asyncHandler(async (req, res) => {
    const obligation = await loadObligationForAuth(req.params.id, req.auth!);
    const paymentRows = await db()
      .select()
      .from(payments)
      .where(eq(payments.obligationId, obligation.id))
      .orderBy(desc(payments.createdAt));
    res.json({ obligation, payments: paymentRows });
  }),
);

router.get(
  "/api/pay/admin/overview",
  requireRole(...STAFF_ROLES.filter((r) => r !== "REVIEWER")),
  asyncHandler(async (_req, res) => {
    const byStatus = await db()
      .select({
        status: obligations.status,
        purpose: obligations.purpose,
        count: sql<number>`count(*)::int`,
        amountPaise: sql<number>`coalesce(sum(${obligations.amountPaise}), 0)::int`,
      })
      .from(obligations)
      .groupBy(obligations.status, obligations.purpose);
    const [refundAgg] = await db()
      .select({
        count: sql<number>`count(*)::int`,
        amountPaise: sql<number>`coalesce(sum(${refunds.amountPaise}), 0)::int`,
      })
      .from(refunds)
      .where(eq(refunds.status, "SUCCESS"));
    const recent = await db()
      .select({
        id: payments.id,
        obligationId: payments.obligationId,
        status: payments.status,
        amountPaise: payments.amountPaise,
        method: payments.method,
        gatewayRef: payments.gatewayRef,
        createdAt: payments.createdAt,
        purpose: obligations.purpose,
        candidateId: obligations.candidateId,
        reference: obligations.paymentReference,
      })
      .from(payments)
      .innerJoin(obligations, eq(obligations.id, payments.obligationId))
      .orderBy(desc(payments.createdAt))
      .limit(25);
    const [lastRun] = await db()
      .select()
      .from(reconciliationRuns)
      .orderBy(desc(reconciliationRuns.startedAt))
      .limit(1);
    const [paymentCounts] = await db()
      .select({
        total: sql<number>`count(*)::int`,
        succeeded: sql<number>`count(*) filter (where ${payments.status} = 'SUCCESS')::int`,
        pending: sql<number>`count(*) filter (where ${payments.status} = 'PENDING')::int`,
      })
      .from(payments);
    res.json({
      obligations: byStatus,
      refunds: refundAgg,
      payments: paymentCounts,
      recent,
      lastReconciliation: lastRun || null,
    });
  }),
);

router.get(
  "/api/pay/admin/reconciliation-runs",
  requireRole("FINANCE", "EXAM_ADMIN"),
  asyncHandler(async (_req, res) => {
    const runs = await db()
      .select()
      .from(reconciliationRuns)
      .orderBy(desc(reconciliationRuns.startedAt))
      .limit(20);
    res.json({ runs });
  }),
);

router.get(
  "/api/pay/admin/obligations",
  requireRole("FINANCE", "EXAM_ADMIN"),
  asyncHandler(async (req, res) => {
    const { limit, offset } = pageParams(req, 50, 200);
    const rows = await db()
      .select()
      .from(obligations)
      .orderBy(desc(obligations.createdAt))
      .limit(limit)
      .offset(offset);
    res.json({ obligations: rows, limit, offset });
  }),
);

async function markPaymentFailed(paymentId: string, reason: string, correlationId: string) {
  await db().transaction(async (tx) => {
    const [payment] = await tx
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId))
      .for("update");
    if (!payment || payment.status === "SUCCESS" || payment.status === "FAILED") return;
    await tx
      .update(payments)
      .set({ status: "FAILED", failureReason: reason, updatedAt: new Date() })
      .where(eq(payments.id, payment.id));
    const [obligation] = await tx
      .select()
      .from(obligations)
      .where(eq(obligations.id, payment.obligationId))
      .limit(1);
    if (!obligation) return;
    await addOutbox(
      tx,
      paymentOutbox,
      makeEvent(
        "payment.failed",
        {
          paymentId: payment.id,
          obligationId: obligation.id,
          applicationId: obligation.applicationId,
          objectionId: obligation.objectionId,
          candidateId: obligation.candidateId,
          purpose: obligation.purpose,
          reason,
        },
        { producer: "payment", correlationId },
      ),
    );
  });
}
