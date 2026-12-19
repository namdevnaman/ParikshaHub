import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const paymentSchema = pgSchema("payment");

export const obligationPurpose = paymentSchema.enum("obligation_purpose", [
  "EXAM_FEE",
  "OBJECTION_FEE",
]);

export const obligationStatus = paymentSchema.enum("obligation_status", [
  "PENDING",
  "PAID",
  "WAIVED",
  "REFUNDED",
  "CANCELLED",
]);

export const paymentStatus = paymentSchema.enum("payment_status", [
  "INITIATED",
  "PENDING",
  "SUCCESS",
  "FAILED",
]);

export const refundStatus = paymentSchema.enum("refund_status", [
  "PENDING",
  "SUCCESS",
  "FAILED",
]);

export const obligations = paymentSchema.table(
  "obligations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id"),
    objectionId: uuid("objection_id"),
    candidateId: uuid("candidate_id").notNull(),
    purpose: obligationPurpose("purpose").notNull(),
    amountPaise: integer("amount_paise").notNull(),
    status: obligationStatus("status").notNull().default("PENDING"),
    paymentReference: text("payment_reference").notNull(),
    waiverReason: text("waiver_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One exam-fee obligation per application. Scoped to EXAM_FEE only: a
    // candidate may owe several objection fees over time (one per objection,
    // guarded by obligations_objection_purpose below).
    uniqueIndex("obligations_application_exam_fee")
      .on(t.applicationId)
      .where(sql`${t.applicationId} is not null and ${t.purpose} = 'EXAM_FEE'`),
    uniqueIndex("obligations_objection_purpose")
      .on(t.objectionId, t.purpose)
      .where(sql`${t.objectionId} is not null`),
    uniqueIndex("obligations_reference").on(t.paymentReference),
    index("obligations_candidate").on(t.candidateId),
  ],
);

export const payments = paymentSchema.table(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    obligationId: uuid("obligation_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    gatewayRef: text("gateway_ref"),
    amountPaise: integer("amount_paise").notNull(),
    status: paymentStatus("status").notNull().default("INITIATED"),
    method: text("method"),
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("payments_idempotency").on(t.idempotencyKey),
    uniqueIndex("payments_gateway_ref")
      .on(t.gatewayRef)
      .where(sql`${t.gatewayRef} is not null`),
    uniqueIndex("payments_one_success_per_obligation")
      .on(t.obligationId)
      .where(sql`${t.status} = 'SUCCESS'`),
    index("payments_obligation").on(t.obligationId),
  ],
);

export const gatewayEvents = paymentSchema.table(
  "gateway_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    gatewayEventId: text("gateway_event_id").notNull(),
    type: text("type").notNull(),
    gatewayRef: text("gateway_ref"),
    payload: jsonb("payload").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("gateway_events_event_id").on(t.gatewayEventId)],
);

export const refunds = paymentSchema.table(
  "refunds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    objectionId: uuid("objection_id").notNull(),
    paymentId: uuid("payment_id"),
    obligationId: uuid("obligation_id"),
    amountPaise: integer("amount_paise").notNull(),
    status: refundStatus("status").notNull().default("PENDING"),
    idempotencyKey: text("idempotency_key").notNull(),
    gatewayRef: text("gateway_ref"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("refunds_objection").on(t.objectionId),
    uniqueIndex("refunds_idempotency").on(t.idempotencyKey),
  ],
);

export const reconciliationRuns = paymentSchema.table("reconciliation_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  checked: integer("checked").notNull().default(0),
  fixed: integer("fixed").notNull().default(0),
  conflicts: jsonb("conflicts").notNull().default([]),
});

export const paymentOutbox = paymentSchema.table("outbox", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: uuid("event_id").notNull(),
  type: text("type").notNull(),
  version: integer("version").notNull().default(1),
  payload: jsonb("payload").notNull(),
  correlationId: text("correlation_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
});

export const paymentProcessedEvents = paymentSchema.table("processed_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  consumer: text("consumer").notNull(),
  eventId: uuid("event_id").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("payment_processed_unique").on(t.consumer, t.eventId)]);
