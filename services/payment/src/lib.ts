import { eq } from "drizzle-orm";
import {
  addOutbox,
  obligations,
  paymentOutbox,
  payments,
} from "@ph/db";
import {
  env,
  makeEvent,
  newId,
  type EventEnvelope,
} from "@ph/core";

export type Obligation = typeof obligations.$inferSelect;
export type Payment = typeof payments.$inferSelect;

export function paymentReference(prefix = "PAY"): string {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${newId().slice(0, 6).toUpperCase()}`;
}

export interface SimResult {
  httpStatus: number;
  body: any;
}

export async function simRequest(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<SimResult> {
  const res = await fetch(`${env().PAYMENT_SIM_URL}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-sim-key": env().PAYMENT_SIM_SECRET,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8_000),
  });
  let parsed: any = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  return { httpStatus: res.status, body: parsed };
}

export async function simCharge(input: {
  idempotencyKey: string;
  amountPaise: number;
  obligationId: string;
  candidateId: string;
  scenario?: string;
  delayMs?: number;
  lateDelayMs?: number;
  noCallback?: boolean;
}): Promise<SimResult> {
  return simRequest("POST", "/charge", {
    idempotencyKey: input.idempotencyKey,
    amountPaise: input.amountPaise,
    currency: "INR",
    obligationId: input.obligationId,
    customerRef: input.candidateId,
    callbackUrl: `${env().PAYMENT_URL}/api/pay/webhooks/gateway`,
    scenario: input.scenario || "normal",
    delayMs: input.delayMs,
    lateDelayMs: input.lateDelayMs,
    noCallback: input.noCallback,
  });
}

export function paymentSucceededEvent(input: {
  paymentId: string;
  obligationId: string;
  applicationId: string | null;
  objectionId: string | null;
  candidateId: string;
  purpose: string;
  amountPaise: number;
  method: string;
  gatewayRef: string;
  paidAt: Date;
  correlationId: string;
  version?: number;
}): EventEnvelope {
  const payload: Record<string, unknown> = {
    paymentId: input.paymentId,
    obligationId: input.obligationId,
    applicationId: input.applicationId,
    objectionId: input.objectionId,
    candidateId: input.candidateId,
    purpose: input.purpose,
    amountPaise: input.amountPaise,
    method: input.method,
    gatewayRef: input.gatewayRef,
    paidAt: input.paidAt.toISOString(),
  };
  // v1 predates gatewayRef; consumers accept both shapes.
  if ((input.version ?? 2) === 1) delete payload.gatewayRef;
  return makeEvent("payment.succeeded", payload, {
    producer: "payment",
    version: input.version ?? 2,
    correlationId: input.correlationId,
  });
}

/**
 * The single place a payment becomes successful. Must run inside a transaction
 * that already holds a row lock on the obligation.
 */
export async function applyPaymentSuccess(
  tx: any,
  input: {
    payment: Payment;
    obligation: Obligation;
    gatewayRef: string;
    method: string;
    paidAt?: Date;
    correlationId: string;
    eventVersion?: number;
  },
): Promise<EventEnvelope | null> {
  const { payment, obligation } = input;
  const paidAt = input.paidAt || new Date();
  const version = input.eventVersion ?? 2;

  if (["PAID", "WAIVED", "REFUNDED"].includes(obligation.status)) {
    return null;
  }

  await tx
    .update(payments)
    .set({
      status: "SUCCESS",
      gatewayRef: input.gatewayRef,
      method: input.method,
      updatedAt: paidAt,
    })
    .where(eq(payments.id, payment.id));

  await tx
    .update(obligations)
    .set({ status: "PAID", paidAt, updatedAt: paidAt })
    .where(eq(obligations.id, obligation.id));

  const event = paymentSucceededEvent({
    paymentId: payment.id,
    obligationId: obligation.id,
    applicationId: obligation.applicationId,
    objectionId: obligation.objectionId,
    candidateId: obligation.candidateId,
    purpose: obligation.purpose,
    amountPaise: obligation.amountPaise,
    method: input.method,
    gatewayRef: input.gatewayRef,
    paidAt,
    correlationId: input.correlationId,
    version,
  });
  await addOutbox(tx, paymentOutbox, event);
  return event;
}
