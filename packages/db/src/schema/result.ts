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

export const resultSchema = pgSchema("result");

export const normalisationStatus = resultSchema.enum("normalisation_status", [
  "DRAFT",
  "ACTIVE",
  "SUPERSEDED",
]);

export const revisionStatus = resultSchema.enum("revision_status", [
  "DRAFT",
  "SCHEDULED",
  "PUBLISHED",
  "SUPERSEDED",
  "CANCELLED",
]);

export const candidateProfiles = resultSchema.table("candidate_profiles", {
  candidateId: uuid("candidate_id").primaryKey(),
  applicationId: uuid("application_id").notNull(),
  name: text("name").notNull(),
  dob: date("dob").notNull(),
  phone: text("phone"),
  shiftId: uuid("shift_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const rawScores = resultSchema.table(
  "raw_scores",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sheetId: uuid("sheet_id").notNull(),
    candidateId: uuid("candidate_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    keyVersionId: uuid("key_version_id").notNull(),
    rawScore: numeric("raw_score", { precision: 6, scale: 2 }).notNull(),
    rawQuarters: integer("raw_quarters").notNull(),
    correct: integer("correct").notNull().default(0),
    wrong: integer("wrong").notNull().default(0),
    dropped: integer("dropped").notNull().default(0),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("raw_scores_sheet_key").on(t.sheetId, t.keyVersionId),
    index("raw_scores_key").on(t.keyVersionId),
    index("raw_scores_candidate").on(t.candidateId),
  ],
);

export const normalisations = resultSchema.table(
  "normalisations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    examId: uuid("exam_id").notNull(),
    keyVersionId: uuid("key_version_id").notNull(),
    version: integer("version").notNull(),
    status: normalisationStatus("status").notNull().default("DRAFT"),
    overallMean: numeric("overall_mean", { precision: 8, scale: 4 }).notNull(),
    overallStddev: numeric("overall_stddev", { precision: 8, scale: 4 }).notNull(),
    candidateCount: integer("candidate_count").notNull(),
    inputHash: text("input_hash").notNull(),
    keyVersions: jsonb("key_versions").$type<Record<string, string>>().notNull().default({}),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("normalisations_exam_version").on(t.examId, t.version)],
);

export const shiftStats = resultSchema.table(
  "shift_stats",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    normalisationId: uuid("normalisation_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    mean: numeric("mean", { precision: 8, scale: 4 }).notNull(),
    stddev: numeric("stddev", { precision: 8, scale: 4 }).notNull(),
    candidateCount: integer("candidate_count").notNull(),
  },
  (t) => [uniqueIndex("shift_stats_unique").on(t.normalisationId, t.shiftId)],
);

export const departments = resultSchema.table("departments", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  vacancies: integer("vacancies").notNull().default(80),
});

export const meritEntries = resultSchema.table(
  "merit_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    normalisationId: uuid("normalisation_id").notNull(),
    candidateId: uuid("candidate_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    rawScore: numeric("raw_score", { precision: 6, scale: 2 }).notNull(),
    normalisedScore: numeric("normalised_score", { precision: 6, scale: 2 }).notNull(),
    wrong: integer("wrong").notNull(),
    dob: date("dob").notNull(),
    rank: integer("rank").notNull(),
    selected: boolean("selected").notNull().default(false),
    departmentId: uuid("department_id"),
  },
  (t) => [
    uniqueIndex("merit_normalisation_candidate").on(t.normalisationId, t.candidateId),
    uniqueIndex("merit_normalisation_rank").on(t.normalisationId, t.rank),
    index("merit_normalisation").on(t.normalisationId),
  ],
);

export const resultRevisions = resultSchema.table(
  "result_revisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    examId: uuid("exam_id").notNull(),
    revisionNo: integer("revision_no").notNull(),
    normalisationId: uuid("normalisation_id").notNull(),
    status: revisionStatus("status").notNull().default("DRAFT"),
    publishAt: timestamp("publish_at", { withTimezone: true }).notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    reason: text("reason").notNull(),
    snapshotKey: text("snapshot_key"),
    checksum: text("checksum"),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("revisions_exam_no").on(t.examId, t.revisionNo)],
);

export const resultEntries = resultSchema.table(
  "result_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    revisionId: uuid("revision_id").notNull(),
    candidateId: uuid("candidate_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    rank: integer("rank").notNull(),
    normalisedScore: numeric("normalised_score", { precision: 6, scale: 2 }).notNull(),
    rawScore: numeric("raw_score", { precision: 6, scale: 2 }).notNull(),
    wrong: integer("wrong").notNull(),
    selected: boolean("selected").notNull().default(false),
    departmentId: uuid("department_id"),
    shiftId: uuid("shift_id").notNull(),
    keyVersionId: uuid("key_version_id").notNull(),
    normalisationId: uuid("normalisation_id").notNull(),
  },
  (t) => [
    uniqueIndex("result_entries_revision_candidate").on(t.revisionId, t.candidateId),
    index("result_entries_revision_rank").on(t.revisionId, t.rank),
  ],
);

export const meritRebuilds = resultSchema.table("merit_rebuilds", {
  id: uuid("id").primaryKey().defaultRandom(),
  normalisationId: uuid("normalisation_id").notNull(),
  rebuiltAt: timestamp("rebuilt_at", { withTimezone: true }).notNull().defaultNow(),
  matched: boolean("matched").notNull(),
  checksum: text("checksum").notNull(),
  expectedChecksum: text("expected_checksum").notNull(),
});

export const resultScoringStatus = resultSchema.table("scoring_status", {
  keyVersionId: uuid("key_version_id").primaryKey(),
  examId: uuid("exam_id").notNull(),
  totalSheets: integer("total_sheets").notNull().default(0),
  scoredSheets: integer("scored_sheets").notNull().default(0),
  pending: integer("pending").notNull().default(0),
  manualReview: integer("manual_review").notNull().default(0),
  quarantined: integer("quarantined").notNull().default(0),
  flagged: integer("flagged").notNull().default(0),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  payload: jsonb("payload"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const resultOutbox = resultSchema.table("outbox", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventId: uuid("event_id").notNull(),
  type: text("type").notNull(),
  version: integer("version").notNull().default(1),
  payload: jsonb("payload").notNull(),
  correlationId: text("correlation_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
});

export const resultProcessedEvents = resultSchema.table("processed_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  consumer: text("consumer").notNull(),
  eventId: uuid("event_id").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("result_processed_unique").on(t.consumer, t.eventId)]);
