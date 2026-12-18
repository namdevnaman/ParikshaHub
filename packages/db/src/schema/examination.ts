import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const examinationSchema = pgSchema("examination");

export const centreStatus = examinationSchema.enum("centre_status", [
  "ACTIVE",
  "CANCELLED",
]);

export const allocationRunStatus = examinationSchema.enum("allocation_run_status", [
  "PENDING",
  "RUNNING",
  "COMPLETED",
  "FAILED",
  "SHORTAGE",
]);

export const admitCardStatus = examinationSchema.enum("admit_card_status", [
  "PENDING",
  "PROCESSING",
  "READY",
  "SUPERSEDED",
  "REVOKED",
  "FAILED",
]);

export const cardJobStatus = examinationSchema.enum("card_job_status", [
  "PENDING",
  "PROCESSING",
  "DONE",
  "FAILED",
  "CANCELLED",
]);

export const attendanceStatus = examinationSchema.enum("attendance_status", [
  "PRESENT",
  "ABSENT",
]);

export const districts = examinationSchema.table("districts", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull(),
  name: text("name").notNull(),
});

export const centres = examinationSchema.table(
  "centres",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    districtId: uuid("district_id").notNull(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    address: text("address").notNull(),
    status: centreStatus("status").notNull().default("ACTIVE"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("centres_code").on(t.code),
    index("centres_district").on(t.districtId),
  ],
);

export const shifts = examinationSchema.table(
  "shifts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    examId: uuid("exam_id").notNull(),
    code: text("code").notNull(),
    examDate: date("exam_date").notNull(),
    startTime: text("start_time").notNull(),
    endTime: text("end_time").notNull(),
    reportingTime: text("reporting_time").notNull(),
    paperCode: text("paper_code").notNull(),
  },
  (t) => [uniqueIndex("shifts_exam_code").on(t.examId, t.code)],
);

export const centreShifts = examinationSchema.table(
  "centre_shifts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    centreId: uuid("centre_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    capacity: integer("capacity").notNull(),
    groundFloorSeats: integer("ground_floor_seats").notNull().default(0),
    scribeSeats: integer("scribe_seats").notNull().default(0),
    allocated: integer("allocated").notNull().default(0),
    groundFloorAllocated: integer("ground_floor_allocated").notNull().default(0),
    scribeAllocated: integer("scribe_allocated").notNull().default(0),
  },
  (t) => [
    uniqueIndex("centre_shifts_unique").on(t.centreId, t.shiftId),
    check(
      "centre_shifts_capacity",
      sql`${t.allocated} >= 0 and ${t.allocated} <= ${t.capacity} and ${t.capacity} > 0`,
    ),
    check(
      "centre_shifts_ground_floor",
      sql`${t.groundFloorAllocated} >= 0 and ${t.groundFloorAllocated} <= ${t.groundFloorSeats}`,
    ),
    check(
      "centre_shifts_scribe",
      sql`${t.scribeAllocated} >= 0 and ${t.scribeAllocated} <= ${t.scribeSeats}`,
    ),
  ],
);

export const applicationProjection = examinationSchema.table(
  "application_projection",
  {
    applicationId: uuid("application_id").primaryKey(),
    candidateId: uuid("candidate_id").notNull(),
    candidateName: text("candidate_name").notNull(),
    applicationNo: text("application_no").notNull().default(""),
    dob: date("dob").notNull(),
    photoKey: text("photo_key"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull(),
    preferences: jsonb("preferences")
      .$type<{ districtId: string; districtName: string; priority: number }[]>()
      .notNull()
      .default([]),
    accessibility: boolean("accessibility").notNull().default(false),
    needsScribe: boolean("needs_scribe").notNull().default(false),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("application_projection_confirmed").on(t.confirmedAt),
    index("application_projection_candidate").on(t.candidateId),
  ],
);

export const allocationRuns = examinationSchema.table("allocation_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  examId: uuid("exam_id").notNull(),
  status: allocationRunStatus("status").notNull().default("PENDING"),
  inputHash: text("input_hash").notNull(),
  options: jsonb("options").notNull().default({}),
  algorithmVersion: text("algorithm_version").notNull().default("alloc-v1"),
  allocatedCount: integer("allocated_count").notNull().default(0),
  unallocatedCount: integer("unallocated_count").notNull().default(0),
  shortage: jsonb("shortage").notNull().default([]),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  triggeredBy: text("triggered_by"),
  correlationId: text("correlation_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const allocations = examinationSchema.table(
  "allocations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    candidateId: uuid("candidate_id").notNull(),
    centreId: uuid("centre_id").notNull(),
    centreShiftId: uuid("centre_shift_id").notNull(),
    districtId: uuid("district_id").notNull(),
    seatNo: integer("seat_no").notNull(),
    accessibilitySatisfied: boolean("accessibility_satisfied").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("allocations_run_application").on(t.runId, t.applicationId),
    uniqueIndex("allocations_run_seat").on(t.runId, t.centreShiftId, t.seatNo),
    index("allocations_candidate").on(t.candidateId),
    index("allocations_run").on(t.runId),
  ],
);

export const allocationState = examinationSchema.table("allocation_state", {
  examId: uuid("exam_id").primaryKey(),
  activeRunId: uuid("active_run_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const admitCards = examinationSchema.table(
  "admit_cards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    candidateId: uuid("candidate_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    allocationId: uuid("allocation_id").notNull(),
    version: integer("version").notNull().default(1),
    status: admitCardStatus("status").notNull().default("PENDING"),
    s3Key: text("s3_key"),
    qrToken: text("qr_token").notNull(),
    centreId: uuid("centre_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    examDate: date("exam_date").notNull(),
    reportingTime: text("reporting_time").notNull(),
    priority: text("priority").notNull().default("BULK"),
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("admit_cards_qr_token").on(t.qrToken),
    uniqueIndex("admit_cards_one_active")
      .on(t.candidateId)
      .where(sql`${t.status} in ('PENDING', 'PROCESSING', 'READY')`),
    index("admit_cards_candidate").on(t.candidateId),
  ],
);

export const admitCardJobs = examinationSchema.table(
  "admit_card_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    cardId: uuid("card_id").notNull(),
    priority: text("priority").notNull().default("BULK"),
    status: cardJobStatus("status").notNull().default("PENDING"),
    attempts: integer("attempts").notNull().default(0),
    payload: jsonb("payload").notNull().default({}),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    enqueuedAt: timestamp("enqueued_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("admit_card_jobs_card").on(t.cardId),
    index("admit_card_jobs_pending").on(t.status, t.priority, t.createdAt),
    index("admit_card_jobs_enqueued").on(t.status, t.enqueuedAt),
  ],
);

export const attendance = examinationSchema.table(
  "attendance",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    centreId: uuid("centre_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    candidateId: uuid("candidate_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    status: attendanceStatus("status").notNull(),
    markedAt: timestamp("marked_at", { withTimezone: true }).notNull(),
    source: text("source").notNull().default("CENTRE"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("attendance_shift_candidate").on(t.shiftId, t.candidateId)],
);

export const examinationOutbox = examinationSchema.table("outbox", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: uuid("event_id").notNull(),
  type: text("type").notNull(),
  version: integer("version").notNull().default(1),
  payload: jsonb("payload").notNull(),
  correlationId: text("correlation_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
});

export const examinationProcessedEvents = examinationSchema.table("processed_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  consumer: text("consumer").notNull(),
  eventId: uuid("event_id").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("examination_processed_unique").on(t.consumer, t.eventId)]);
