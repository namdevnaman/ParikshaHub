import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const assessmentSchema = pgSchema("assessment");

export const uploadStatus = assessmentSchema.enum("upload_status", [
  "UPLOADING",
  "RECEIVED",
  "FAILED",
  "ABORTED",
]);

export const batchStatus = assessmentSchema.enum("batch_status", [
  "RECEIVED",
  "PROCESSING",
  "COMPLETED",
  "PARTIAL",
]);

export const sheetStatus = assessmentSchema.enum("sheet_status", [
  "UPLOADING",
  "RECEIVED",
  "VALIDATING",
  "EXTRACTED",
  "SCORED",
  "MANUAL_REVIEW",
  "QUARANTINED",
  "FLAGGED",
]);

export const keyStatus = assessmentSchema.enum("answer_key_status", [
  "DRAFT",
  "PROVISIONAL",
  "FINAL",
  "SUPERSEDED",
]);

export const objectionStatus = assessmentSchema.enum("objection_status", [
  "SUBMITTED",
  "PAYMENT_CONFIRMED",
  "UNDER_REVIEW",
  "REJECTED",
  "UPHELD",
  "REFUND_PENDING",
  "REFUNDED",
]);

export const scoringRunStatus = assessmentSchema.enum("scoring_run_status", [
  "PENDING",
  "RUNNING",
  "COMPLETED",
  "FAILED",
]);

export const uploads = assessmentSchema.table(
  "uploads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    hubId: text("hub_id").notNull(),
    batchKey: text("batch_key").notNull(),
    centreId: uuid("centre_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    fileName: text("file_name").notNull(),
    totalSize: integer("total_size").notNull(),
    checksum: text("checksum").notNull(),
    s3Key: text("s3_key").notNull(),
    s3UploadId: text("s3_upload_id").notNull(),
    status: uploadStatus("status").notNull().default("UPLOADING"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("uploads_hub_batch").on(t.hubId, t.batchKey)],
);

export const uploadParts = assessmentSchema.table(
  "upload_parts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    uploadId: uuid("upload_id").notNull(),
    partNumber: integer("part_number").notNull(),
    etag: text("etag").notNull(),
    size: integer("size").notNull(),
    checksum: text("checksum").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("upload_parts_unique").on(t.uploadId, t.partNumber)],
);

export const batches = assessmentSchema.table(
  "batches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    uploadId: uuid("upload_id").notNull(),
    hubId: text("hub_id").notNull(),
    centreId: uuid("centre_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    sheetCount: integer("sheet_count").notNull().default(0),
    status: batchStatus("status").notNull().default("RECEIVED"),
    checksum: text("checksum").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("batches_upload").on(t.uploadId)],
);

export const sheets = assessmentSchema.table(
  "sheets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    batchId: uuid("batch_id").notNull(),
    candidateId: uuid("candidate_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    centreId: uuid("centre_id").notNull(),
    objectKey: text("object_key").notNull(),
    checksum: text("checksum").notNull(),
    status: sheetStatus("status").notNull().default("RECEIVED"),
    responses: jsonb("responses").$type<string[] | null>(),
    confidence: numeric("confidence", { precision: 5, scale: 4 }),
    reviewReason: text("review_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    scoredAt: timestamp("scored_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("sheets_shift_checksum").on(t.shiftId, t.checksum),
    index("sheets_status").on(t.status),
    index("sheets_candidate").on(t.candidateId),
  ],
);

export const answerKeys = assessmentSchema.table(
  "answer_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    examId: uuid("exam_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    version: integer("version").notNull(),
    status: keyStatus("status").notNull().default("DRAFT"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    notes: text("notes"),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("answer_keys_shift_version").on(t.shiftId, t.version)],
);

export const answerKeyQuestions = assessmentSchema.table(
  "answer_key_questions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    keyId: uuid("key_id").notNull(),
    questionNo: integer("question_no").notNull(),
    acceptedAnswers: jsonb("accepted_answers").$type<string[]>().notNull(),
    dropped: boolean("dropped").notNull().default(false),
  },
  (t) => [uniqueIndex("answer_key_questions_unique").on(t.keyId, t.questionNo)],
);

export const objections = assessmentSchema.table(
  "objections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    candidateId: uuid("candidate_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    keyId: uuid("key_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    questionNo: integer("question_no").notNull(),
    reason: text("reason").notNull(),
    status: objectionStatus("status").notNull().default("SUBMITTED"),
    obligationId: uuid("obligation_id"),
    reviewedBy: text("reviewed_by"),
    resolution: text("resolution"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("objections_candidate_question").on(t.candidateId, t.keyId, t.questionNo),
    index("objections_status").on(t.status),
  ],
);

export const scores = assessmentSchema.table(
  "scores",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sheetId: uuid("sheet_id").notNull(),
    candidateId: uuid("candidate_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    keyVersionId: uuid("key_version_id").notNull(),
    rawQuarters: integer("raw_quarters").notNull(),
    rawScore: numeric("raw_score", { precision: 6, scale: 2 }).notNull(),
    correct: integer("correct").notNull(),
    wrong: integer("wrong").notNull(),
    blank: integer("blank").notNull(),
    dropped: integer("dropped").notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("scores_sheet_key").on(t.sheetId, t.keyVersionId),
    index("scores_key").on(t.keyVersionId),
    index("scores_candidate").on(t.candidateId),
  ],
);

export const scoringRuns = assessmentSchema.table("scoring_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  examId: uuid("exam_id").notNull(),
  keyVersionId: uuid("key_version_id").notNull(),
  status: scoringRunStatus("status").notNull().default("PENDING"),
  totalSheets: integer("total_sheets").notNull().default(0),
  scoredSheets: integer("scored_sheets").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  correlationId: text("correlation_id"),
});

export const attendanceProjection = assessmentSchema.table(
  "attendance_projection",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shiftId: uuid("shift_id").notNull(),
    candidateId: uuid("candidate_id").notNull(),
    status: text("status").notNull(),
    markedAt: timestamp("marked_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("attendance_projection_unique").on(t.shiftId, t.candidateId)],
);

export const assessmentScoringStatus = assessmentSchema.table("scoring_status", {
  keyVersionId: uuid("key_version_id").primaryKey(),
  examId: uuid("exam_id").notNull(),
  totalSheets: integer("total_sheets").notNull().default(0),
  scoredSheets: integer("scored_sheets").notNull().default(0),
  pending: integer("pending").notNull().default(0),
  manualReview: integer("manual_review").notNull().default(0),
  quarantined: integer("quarantined").notNull().default(0),
  flagged: integer("flagged").notNull().default(0),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const assessmentOutbox = assessmentSchema.table("outbox", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: uuid("event_id").notNull(),
  type: text("type").notNull(),
  version: integer("version").notNull().default(1),
  payload: jsonb("payload").notNull(),
  correlationId: text("correlation_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
});

export const assessmentProcessedEvents = assessmentSchema.table("processed_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  consumer: text("consumer").notNull(),
  eventId: uuid("event_id").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("assessment_processed_unique").on(t.consumer, t.eventId)]);
