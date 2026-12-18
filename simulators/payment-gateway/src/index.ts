import express from "express";
import { z } from "zod";
import {
  asyncHandler,
  badRequest,
  createApp,
  env,
  getLogger,
  newId,
  signWebhook,
} from "@ph/core";

const logger = getLogger("payment-sim");
const port = Number(process.env.PORT || 4100);

interface Charge {
  gatewayRef: string;
  idempotencyKey: string;
  obligationId: string;
  amountPaise: number;
  customerRef: string;
  callbackUrl: string;
  status: "SUCCESS" | "FAILED" | "PENDING";
  method: string;
  createdAt: string;
  callbacksSent: number;
}

interface RefundRecord {
  refundRef: string;
  idempotencyKey: string;
  gatewayRef: string;
  amountPaise: number;
  status: "SUCCESS";
  createdAt: string;
}

const charges = new Map<string, Charge>();
const byKey = new Map<string, string>();
const refunds = new Map<string, RefundRecord>();
const timers = new Set<NodeJS.Timeout>();

const chargeSchema = z.object({
  idempotencyKey: z.string().min(3),
  amountPaise: z.number().int().positive(),
  currency: z.string().default("INR"),
  obligationId: z.string().min(1),
  customerRef: z.string().min(1),
  callbackUrl: z.string().url(),
  scenario: z.string().default("normal"),
  delayMs: z.number().int().min(0).max(86_400_000).optional(),
  lateDelayMs: z.number().int().min(0).max(86_400_000).optional(),
  noCallback: z.boolean().optional(),
});

function sleepTimer(ms: number, fn: () => void): void {
  const t = setTimeout(() => {
    timers.delete(t);
    fn();
  }, ms);
  timers.add(t);
}

function callbackPayload(charge: Charge, type: "payment.succeeded" | "payment.failed") {
  return {
    eventId: `evt_${newId()}`,
    type,
    gatewayRef: charge.gatewayRef,
    idempotencyKey: charge.idempotencyKey,
    obligationId: charge.obligationId,
    amountPaise: charge.amountPaise,
    status: type === "payment.succeeded" ? "SUCCESS" : "FAILED",
    method: charge.method,
    occurredAt: new Date().toISOString(),
  };
}

async function deliverCallback(charge: Charge, type: "payment.succeeded" | "payment.failed") {
  const payload = callbackPayload(charge, type);
  const body = JSON.stringify(payload);
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const timestamp = String(Date.now());
      const signature = signWebhook(env().PAYMENT_SIM_SECRET, body, timestamp);
      const res = await fetch(charge.callbackUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-sim-timestamp": timestamp,
          "x-sim-signature": signature,
        },
        body,
        signal: AbortSignal.timeout(5_000),
      });
      if (res.ok) {
        charge.callbacksSent++;
        return;
      }
      logger.warn({ status: res.status, attempt, ref: charge.gatewayRef }, "callback rejected");
    } catch (err) {
      logger.warn({ err, attempt, ref: charge.gatewayRef }, "callback failed");
    }
    await new Promise((r) => setTimeout(r, 250 * attempt));
  }
}

function scheduleCallback(charge: Charge, type: "payment.succeeded" | "payment.failed", delayMs: number) {
  sleepTimer(Math.max(delayMs, 0), () => {
    void deliverCallback(charge, type);
  });
}

const app = createApp("payment-sim");

function requireSimKey(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (req.headers["x-sim-key"] !== env().PAYMENT_SIM_SECRET) {
    res.status(401).json({ error: "UNAUTHORIZED" });
    return;
  }
  next();
}

app.post(
  "/charge",
  requireSimKey,
  asyncHandler(async (req, res) => {
    const body = chargeSchema.parse(req.body);
    const existingRef = byKey.get(body.idempotencyKey);
    if (existingRef) {
      const existing = charges.get(existingRef)!;
      // Same key: same charge, never a second debit.
      if (existing.status === "FAILED") {
        res.json({ gatewayRef: existing.gatewayRef, status: existing.status, idempotent: true });
        return;
      }
      res.json({
        gatewayRef: existing.gatewayRef,
        status: existing.status === "PENDING" ? "PENDING" : "SUCCESS",
        idempotent: true,
      });
      return;
    }

    const gatewayRef = `gw_${newId().replace(/-/g, "").slice(0, 16)}`;
    const method = ["UPI", "NETBANKING", "CARD"][charges.size % 3];
    const charge: Charge = {
      gatewayRef,
      idempotencyKey: body.idempotencyKey,
      obligationId: body.obligationId,
      amountPaise: body.amountPaise,
      customerRef: body.customerRef,
      callbackUrl: body.callbackUrl,
      status: "SUCCESS",
      method,
      createdAt: new Date().toISOString(),
      callbacksSent: 0,
    };
    charges.set(gatewayRef, charge);
    byKey.set(body.idempotencyKey, gatewayRef);

    const scenario = body.scenario;
    if (scenario === "timeout") {
      // Money moved, but the caller never hears a synchronous answer.
      charge.status = "PENDING";
      if (!body.noCallback) {
        scheduleCallback(charge, "payment.succeeded", body.delayMs ?? 400);
        scheduleCallback(charge, "payment.succeeded", body.lateDelayMs ?? 3_600_000);
      }
      await new Promise((r) => setTimeout(r, 30));
      res.status(504).json({ error: "GATEWAY_TIMEOUT", message: "No response from gateway" });
      return;
    }
    if (scenario === "late") {
      charge.status = "PENDING";
      if (!body.noCallback) {
        scheduleCallback(charge, "payment.succeeded", body.lateDelayMs ?? 3_600_000);
        scheduleCallback(charge, "payment.succeeded", (body.lateDelayMs ?? 3_600_000) + 250);
      }
      res.json({ gatewayRef, status: "PENDING" });
      return;
    }
    if (scenario === "pending") {
      charge.status = "PENDING";
      if (!body.noCallback) scheduleCallback(charge, "payment.succeeded", body.delayMs ?? 5_000);
      res.json({ gatewayRef, status: "PENDING" });
      return;
    }
    if (scenario === "fail") {
      charge.status = "FAILED";
      if (!body.noCallback) scheduleCallback(charge, "payment.failed", body.delayMs ?? 50);
      res.json({ gatewayRef, status: "FAILED" });
      return;
    }
    // normal and duplicate
    if (!body.noCallback) {
      scheduleCallback(charge, "payment.succeeded", body.delayMs ?? 80);
      if (scenario === "duplicate") {
        scheduleCallback(charge, "payment.succeeded", (body.delayMs ?? 80) + 30);
      }
    }
    res.json({ gatewayRef, status: "SUCCESS" });
  }),
);

app.get(
  "/charge/key/:key",
  requireSimKey,
  asyncHandler(async (req, res) => {
    const ref = byKey.get(req.params.key);
    const charge = ref ? charges.get(ref) : undefined;
    if (!charge) {
      res.status(404).json({ error: "NOT_FOUND" });
      return;
    }
    res.json({
      gatewayRef: charge.gatewayRef,
      idempotencyKey: charge.idempotencyKey,
      status: charge.status,
      amountPaise: charge.amountPaise,
      method: charge.method,
    });
  }),
);

app.get(
  "/charge/:gatewayRef",
  requireSimKey,
  asyncHandler(async (req, res) => {
    const charge = charges.get(req.params.gatewayRef);
    if (!charge) {
      res.status(404).json({ error: "NOT_FOUND" });
      return;
    }
    res.json({
      gatewayRef: charge.gatewayRef,
      idempotencyKey: charge.idempotencyKey,
      status: charge.status,
      amountPaise: charge.amountPaise,
      method: charge.method,
    });
  }),
);

const refundSchema = z.object({
  idempotencyKey: z.string().min(3),
  gatewayRef: z.string().optional(),
  amountPaise: z.number().int().positive(),
});

app.post(
  "/refund",
  requireSimKey,
  asyncHandler(async (req, res) => {
    const body = refundSchema.parse(req.body);
    const existing = refunds.get(body.idempotencyKey);
    if (existing) {
      res.json({ refundRef: existing.refundRef, status: existing.status, idempotent: true });
      return;
    }
    if (!body.gatewayRef || !charges.has(body.gatewayRef)) {
      res.status(404).json({ error: "CHARGE_NOT_FOUND" });
      return;
    }
    const refund: RefundRecord = {
      refundRef: `rf_${newId().replace(/-/g, "").slice(0, 16)}`,
      idempotencyKey: body.idempotencyKey,
      gatewayRef: body.gatewayRef,
      amountPaise: body.amountPaise,
      status: "SUCCESS",
      createdAt: new Date().toISOString(),
    };
    refunds.set(body.idempotencyKey, refund);
    res.json({ refundRef: refund.refundRef, status: refund.status });
  }),
);

// --- Simulator controls (demo only, exposed through the gateway under /sim/pay) ---

app.post(
  "/sim/trigger",
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        gatewayRef: z.string(),
        count: z.number().int().min(1).max(10).default(1),
        delayMs: z.number().int().min(0).max(60_000).default(0),
        type: z.enum(["payment.succeeded", "payment.failed"]).default("payment.succeeded"),
      })
      .parse(req.body || {});
    const charge = charges.get(body.gatewayRef);
    if (!charge) throw badRequest("Unknown charge");
    for (let i = 0; i < body.count; i++) {
      scheduleCallback(charge, body.type, body.delayMs + i * 20);
    }
    res.json({ ok: true, scheduled: body.count });
  }),
);

app.post("/sim/reset", (_req, res) => {
  for (const t of timers) clearTimeout(t);
  timers.clear();
  charges.clear();
  byKey.clear();
  refunds.clear();
  res.json({ ok: true });
});

app.get("/sim/state", (_req, res) => {
  res.json({
    charges: Array.from(charges.values()),
    refunds: Array.from(refunds.values()),
    pendingTimers: timers.size,
  });
});

app.listen(port, () => {
  logger.info({ port }, "payment gateway simulator listening");
});
