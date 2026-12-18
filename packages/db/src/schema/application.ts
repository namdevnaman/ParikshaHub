import {
  boolean,
  date,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const applicationSchema = pgSchema("application");

export const userRole = applicationSchema.enum("user_role", [
  "CANDIDATE",
  "EXAM_ADMIN",
  "FINANCE",
  "SCANNING_OPERATOR",
  "REVIEWER",
  "SUBJECT_EXPERT",
  "RESULT_ADMIN",
  "DEPARTMENT",
  "HELPDESK",
]);

export const applicationStatus = applicationSchema.enum("application_status", [
  "DRAFT",
  "SUBMITTED",
  "PAYMENT_PENDING",
  "CONFIRMED",
  "ALLOCATED",
  "CANCELLED",
]);

export const waiverStatus = applicationSchema.enum("waiver_status", [
  "NONE",
  "PENDING",
  "APPROVED",
  "REJECTED",
]);

export const users = applicationSchema.table(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    name: text("name").notNull(),
    role: userRole("role").notNull().default("CANDIDATE"),
    phone: text("phone"),
    departmentId: uuid("department_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("users_email").on(t.email)],
);

export const candidates = applicationSchema.table("candidates", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull(),
  fullName: text("full_name").notNull(),
  dob: date("dob").notNull(),
  phone: text("phone"),
  photoKey: text("photo_key"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("candidates_user").on(t.userId)]);

export const applicationNoSeq = applicationSchema.sequence("application_no_seq");

export const applications = applicationSchema.table("applications", {
  id: uuid("id").primaryKey().defaultRandom(),
  candidateId: uuid("candidate_id").notNull(),
  examId: uuid("exam_id").notNull(),
  applicationNo: text("application_no").notNull(),
  status: applicationStatus("status").notNull().default("DRAFT"),
  personal: jsonb("personal")
    .$type<{
      fatherName?: string;
      gender?: string;
      category?: string;
      education?: string;
      address?: string;
    }>()
    .notNull()
    .default({}),
  accessibility: boolean("accessibility").notNull().default(false),
  needsScribe: boolean("needs_scribe").notNull().default(false),
  waiverRequested: boolean("waiver_requested").notNull().default(false),
  waiverCategory: text("waiver_category"),
  waiverStatus: waiverStatus("waiver_status").notNull().default("NONE"),
  photoKey: text("photo_key"),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("applications_candidate_exam").on(t.candidateId, t.examId)]);

export const applicationPreferences = applicationSchema.table(
  "application_preferences",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id").notNull(),
    districtId: uuid("district_id").notNull(),
    districtName: text("district_name").notNull(),
    priority: integer("priority").notNull(),
  },
  (t) => [
    uniqueIndex("application_preferences_application_priority").on(
      t.applicationId,
      t.priority,
    ),
  ],
);

export const applicationStatusHistory = applicationSchema.table(
  "application_status_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id").notNull(),
    status: applicationStatus("status").notNull(),
    note: text("note"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
);

export const paymentProjection = applicationSchema.table("payment_projection", {
  applicationId: uuid("application_id").primaryKey(),
  obligationId: uuid("obligation_id"),
  status: text("status").notNull(),
  amountPaise: integer("amount_paise").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const applicationOutbox = applicationSchema.table("outbox", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: uuid("event_id").notNull(),
  type: text("type").notNull(),
  version: integer("version").notNull().default(1),
  payload: jsonb("payload").notNull(),
  correlationId: text("correlation_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
});

export const applicationProcessedEvents = applicationSchema.table("processed_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  consumer: text("consumer").notNull(),
  eventId: uuid("event_id").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("application_processed_unique").on(t.consumer, t.eventId)]);
