import {
  boolean,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const notificationSchema = pgSchema("notification");

export const channel = notificationSchema.enum("channel", ["SMS", "WHATSAPP"]);
export const deliveryStatus = notificationSchema.enum("delivery_status", [
  "PENDING",
  "SENT",
  "DELIVERED",
  "FAILED",
  "UNCONFIRMED",
]);
export const webhookStatus = notificationSchema.enum("webhook_status", [
  "PENDING",
  "SENT",
  "DELIVERED",
  "FAILED",
  "DEAD",
]);

export const notifications = notificationSchema.table(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    candidateId: uuid("candidate_id").notNull(),
    eventKey: text("event_key").notNull(),
    channel: channel("channel").notNull(),
    status: deliveryStatus("status").notNull().default("PENDING"),
    attempts: integer("attempts").notNull().default(0),
    providerRef: text("provider_ref"),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    lastError: text("last_error"),
  },
  (t) => [
    uniqueIndex("notifications_candidate_event_channel").on(
      t.candidateId,
      t.eventKey,
      t.channel,
    ),
    index("notifications_status").on(t.status),
    index("notifications_channel_status").on(t.channel, t.status, t.sentAt),
  ],
);

export const receipts = notificationSchema.table(
  "receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: text("provider").notNull(),
    providerRef: text("provider_ref").notNull(),
    status: text("status").notNull(),
    payload: jsonb("payload").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("receipts_unique").on(t.provider, t.providerRef, t.status)],
);

export const departmentEndpoints = notificationSchema.table(
  "department_endpoints",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    departmentId: uuid("department_id").notNull(),
    name: text("name").notNull(),
    url: text("url").notNull(),
    secret: text("secret").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("department_endpoints_department").on(t.departmentId)],
);

export const departmentDeliveries = notificationSchema.table(
  "department_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    departmentId: uuid("department_id").notNull(),
    eventKey: text("event_key").notNull(),
    revisionId: uuid("revision_id"),
    status: webhookStatus("status").notNull().default("PENDING"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    lastError: text("last_error"),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("department_deliveries_event").on(t.departmentId, t.eventKey),
    index("department_deliveries_due").on(t.status, t.nextAttemptAt),
  ],
);

export const notificationOutbox = notificationSchema.table("outbox", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: uuid("event_id").notNull(),
  type: text("type").notNull(),
  version: integer("version").notNull().default(1),
  payload: jsonb("payload").notNull(),
  correlationId: text("correlation_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
});

export const notificationProcessedEvents = notificationSchema.table("processed_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  consumer: text("consumer").notNull(),
  eventId: uuid("event_id").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("notification_processed_unique").on(t.consumer, t.eventId)]);
