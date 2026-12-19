import { eq, sql } from "drizzle-orm";
import {
  addOutbox,
  answerKeyQuestions,
  answerKeys,
  assessmentOutbox,
  batches,
  db,
  pg,
  scoringRuns,
  sheets as sheetsTable,
  uploads,
} from "@ph/db";
import {
  getLogger,
  getObjectBuffer,
  makeEvent,
  putObject,
  sha256,
  type EventEnvelope,
} from "@ph/core";
import { decodeSheetPng, unpackBatch } from "./lib/sheets";
import {
  getActiveKey,
  loadKeyQuestions,
  recomputeScoringStatus,
  scoreSheetForClient,
} from "./lib/scoring-db";

export type PublishJob = (
  queue: string,
  payload: Record<string, unknown>,
  options?: { correlationId?: string; messageId?: string; priority?: "HIGH" | "BULK" },
) => Promise<void>;

export interface IngestJobPayload {
  batchId: string;
}

export interface ScoringJobPayload {
  kind: "key_published" | "score_pending";
  keyId?: string;
  shiftId?: string;
  correlationId?: string;
  crashAfterFirstPage?: boolean;
}

export function outboxEvent(type: string, payload: unknown, correlationId: string): EventEnvelope {
  return makeEvent(type, payload, { producer: "assessment", correlationId });
}

// ---------------------------------------------------------------------------
// Scan batch ingestion
// ---------------------------------------------------------------------------

interface PreparedSheet {
  candidateId: string;
  applicationId: string;
  checksum: string;
  png: Buffer;
  status: "EXTRACTED" | "MANUAL_REVIEW" | "QUARANTINED" | "FLAGGED";
  responses: string[] | null;
  confidence: string;
  reviewReason: string | null;
}

export async function handleIngestJob(
  payload: IngestJobPayload,
  publish?: PublishJob,
): Promise<void> {
  const logger = getLogger("assessment:ingest");
  if (!payload?.batchId) return;
  const [batch] = await db().select().from(batches).where(eq(batches.id, payload.batchId)).limit(1);
  if (!batch) throw new Error(`Scan batch ${payload.batchId} not found`);
  if (batch.status === "COMPLETED") return;

  const [upload] = await db().select().from(uploads).where(eq(uploads.id, batch.uploadId)).limit(1);
  if (!upload) throw new Error("Upload for scan batch is missing");
  await pg()`update assessment.batches set status = 'PROCESSING' where id = ${batch.id}`;

  const buffer = await getObjectBuffer(upload.s3Key);
  let records: ReturnType<typeof unpackBatch>;
  try {
    records = unpackBatch(buffer);
  } catch (err) {
    await pg()`update assessment.batches set status = 'PARTIAL' where id = ${batch.id}`;
    throw err;
  }

  const prepared: PreparedSheet[] = [];
  const seenChecksums = new Set<string>();
  const acceptedCandidates = new Set<string>();
  let duplicates = 0;
  let unattributable = 0;

  for (const record of records) {
    if (!record.meta) {
      unattributable += 1;
      logger.warn(
        { batchId: batch.id, index: record.index, reason: record.metaError },
        "record without usable envelope metadata",
      );
      continue;
    }
    if (record.meta.shiftId !== batch.shiftId || record.meta.centreId !== batch.centreId) {
      unattributable += 1;
      logger.warn(
        { batchId: batch.id, index: record.index },
        "envelope shift/centre does not match batch",
      );
      continue;
    }
    const checksum = sha256(record.png);
    if (seenChecksums.has(checksum)) {
      duplicates += 1;
      continue;
    }
    const [existing] = await pg()`select id from assessment.sheets where shift_id = ${batch.shiftId}::uuid and checksum = ${checksum} limit 1`;
    if (existing) {
      duplicates += 1;
      continue;
    }
    seenChecksums.add(checksum);
    const meta = record.meta;
    const base = {
      candidateId: meta.candidateId,
      applicationId: meta.applicationId,
      checksum,
      png: record.png,
    };

    const decode = decodeSheetPng(record.png);
    if (!decode.ok) {
      if (decode.reason === "corrupt_image") {
        prepared.push({
          ...base,
          status: "QUARANTINED",
          responses: null,
          confidence: "0.0000",
          reviewReason: `corrupt_image: ${decode.detail}`,
        });
      } else {
        prepared.push({
          ...base,
          status: "MANUAL_REVIEW",
          responses: null,
          confidence: "0.0000",
          reviewReason: `${decode.reason}: ${decode.detail}`,
        });
      }
      continue;
    }
    const qr = decode.payload;
    if (
      qr.cid !== meta.candidateId ||
      qr.aid !== meta.applicationId ||
      qr.sid !== batch.shiftId ||
      qr.centre !== batch.centreId
    ) {
      prepared.push({
        ...base,
        status: "QUARANTINED",
        responses: null,
        confidence: "0.0000",
        reviewReason: "qr_envelope_mismatch: QR payload does not match envelope metadata",
      });
      continue;
    }
    const [candidate] = await pg()`
      select application_id from examination.application_projection
      where application_id = ${meta.applicationId}::uuid and candidate_id = ${meta.candidateId}::uuid
      limit 1
    `;
    if (!candidate) {
      prepared.push({
        ...base,
        status: "QUARANTINED",
        responses: null,
        confidence: "0.0000",
        reviewReason: "unknown_candidate: application not found in examination roll",
      });
      continue;
    }
    const [attendance] = await pg()`
      select status from assessment.attendance_projection
      where shift_id = ${batch.shiftId}::uuid and candidate_id = ${meta.candidateId}::uuid
      limit 1
    `;
    const responses = qr.ans.split("");
    if (attendance?.status === "ABSENT") {
      // Absent flag wins over the duplicate guard: an absent candidate's sheet
      // must surface as FLAGGED, never silently become a duplicate review item.
      prepared.push({
        ...base,
        status: "FLAGGED",
        responses,
        confidence: "0.9900",
        reviewReason: "absent: candidate was marked absent for this shift",
      });
    } else if (acceptedCandidates.has(meta.candidateId)) {
      // One scored sheet per candidate per shift: a second, differently-
      // checksummed copy of the same physical sheet (re-scan at another hub)
      // must not be scored twice. It lands in manual review instead.
      prepared.push({
        ...base,
        status: "MANUAL_REVIEW",
        responses: null,
        confidence: "0.0000",
        reviewReason: "duplicate_candidate_sheet: candidate already has a sheet in this shift (same batch)",
      });
    } else {
      const [prior] = await pg()`
        select id, status from assessment.sheets
        where shift_id = ${batch.shiftId}::uuid and candidate_id = ${meta.candidateId}::uuid
          and status <> 'QUARANTINED'
        order by created_at limit 1
      `;
      if (prior) {
        prepared.push({
          ...base,
          status: "MANUAL_REVIEW",
          responses: null,
          confidence: "0.0000",
          reviewReason: `duplicate_candidate_sheet: sheet ${prior.id} (${prior.status}) already recorded for this candidate in this shift`,
        });
      } else {
        acceptedCandidates.add(meta.candidateId);
        prepared.push({
          ...base,
          status: "EXTRACTED",
          responses,
          confidence: "0.9900",
          reviewReason: null,
        });
      }
    }
  }

  let inserted = 0;
  let quarantined = 0;
  let manualReview = 0;
  let flagged = 0;

  await db().transaction(async (tx: any) => {
    for (const p of prepared) {
      if (p.status === "EXTRACTED") {
        // Re-check under an advisory lock inside the insert transaction: two
        // ingest jobs for the same candidate (e.g. duplicate hub uploads)
        // could otherwise both pass the prepare-time check before either
        // inserts, producing two scored sheets for one candidate.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${'ingest:' + batch.shiftId + ':' + p.candidateId}))`,
        );
        const [prior] = await tx.execute(sql`
          select id, status from assessment.sheets
          where shift_id = ${batch.shiftId}::uuid and candidate_id = ${p.candidateId}::uuid
            and status <> 'QUARANTINED'
          order by created_at limit 1
        `);
        if (prior) {
          p.status = "MANUAL_REVIEW";
          p.responses = null;
          p.confidence = "0.0000";
          p.reviewReason = `duplicate_candidate_sheet: sheet ${prior.id} (${prior.status}) already recorded for this candidate in this shift`;
        }
      }
      const objectKey = `sheets/${batch.shiftId}/${p.checksum}.png`;
      await putObject(objectKey, p.png, "image/png");
      const [row] = await tx
        .insert(sheetsTable)
        .values({
          batchId: batch.id,
          candidateId: p.candidateId,
          applicationId: p.applicationId,
          shiftId: batch.shiftId,
          centreId: batch.centreId,
          objectKey,
          checksum: p.checksum,
          status: p.status,
          responses: p.responses,
          confidence: p.confidence,
          reviewReason: p.reviewReason,
        })
        .onConflictDoNothing()
        .returning({ id: sheetsTable.id });
      if (!row) {
        duplicates += 1;
        continue;
      }
      inserted += 1;
      const common = {
        sheetId: row.id,
        batchId: batch.id,
        candidateId: p.candidateId,
        applicationId: p.applicationId,
        shiftId: batch.shiftId,
        centreId: batch.centreId,
        checksum: p.checksum,
      };
      if (p.status === "QUARANTINED") {
        quarantined += 1;
        await addOutbox(
          tx,
          assessmentOutbox,
          outboxEvent(
            "sheet.quarantined",
            { ...common, reason: p.reviewReason },
            batch.id,
          ),
        );
      } else if (p.status === "MANUAL_REVIEW") {
        manualReview += 1;
        await addOutbox(
          tx,
          assessmentOutbox,
          outboxEvent(
            "sheet.manual_review",
            { ...common, reason: p.reviewReason },
            batch.id,
          ),
        );
      } else {
        if (p.status === "FLAGGED") flagged += 1;
        await addOutbox(
          tx,
          assessmentOutbox,
          outboxEvent(
            "sheet.processed",
            {
              ...common,
              status: p.status,
              flagged: p.status === "FLAGGED",
              confidence: Number(p.confidence || 0),
              reviewReason: p.reviewReason,
            },
            batch.id,
          ),
        );
      }
    }
    const partial =
      duplicates > 0 || unattributable > 0 || quarantined > 0 || manualReview > 0 || flagged > 0;
    await tx
      .update(batches)
      .set({ sheetCount: records.length, status: partial ? "PARTIAL" : "COMPLETED" })
      .where(eq(batches.id, batch.id));
  });

  logger.info(
    {
      batchId: batch.id,
      records: records.length,
      inserted,
      duplicates,
      unattributable,
      quarantined,
      manualReview,
      flagged,
    },
    "scan batch ingested",
  );

  if (publish && inserted > 0) {
    const key = await getActiveKey(db(), batch.shiftId);
    if (key) {
      await publish(
        "q.scoring",
        { kind: "score_pending", keyId: key.id, shiftId: batch.shiftId, correlationId: batch.id },
        { correlationId: batch.id, messageId: `score:${key.id}:${batch.id}` },
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Scoring (versioned keys, rescoring)
// ---------------------------------------------------------------------------

const SCORE_PAGE = 200;

export async function scoreKeyVersion(
  keyId: string,
  options: { source?: string; correlationId?: string; forceComplete?: boolean; crashAfterFirstPage?: boolean } = {},
): Promise<{ keyId: string; newlyScored: number; totalScoreable: number; completed: boolean }> {
  const logger = getLogger("assessment:scoring");
  const [key] = await db().select().from(answerKeys).where(eq(answerKeys.id, keyId)).limit(1);
  if (!key) throw new Error(`Answer key ${keyId} not found`);
  if (key.status === "DRAFT" || key.status === "SUPERSEDED") {
    return { keyId, newlyScored: 0, totalScoreable: 0, completed: false };
  }
  const questions = await loadKeyQuestions(db(), keyId);
  const correlationId = options.correlationId || keyId;
  const source = options.source || "scoring.worker";

  // A redelivered job must not crash the replacement process a second time.
  const [prior] = await pg()`select id from assessment.scoring_runs where key_version_id = ${keyId}::uuid and correlation_id = ${correlationId} limit 1`;
  const injectCrash = options.crashAfterFirstPage && !prior;
  const pageSize = options.crashAfterFirstPage ? 1 : SCORE_PAGE;
  if (prior) {
    await pg()`update assessment.scoring_runs set status='FAILED', finished_at=now() where id = ${prior.id}::uuid and status='RUNNING'`;
  }
  const [run] = await db()
    .insert(scoringRuns)
    .values({
      examId: key.examId,
      keyVersionId: key.id,
      status: "RUNNING",
      startedAt: new Date(),
      correlationId,
    })
    .returning();
  const startedMs = Date.now();
  let newlyScored = 0;

  try {
    for (;;) {
      // Sheets of this shift that are scoreable but have no score for this key version.
      const page = await pg()`
        select s.id, s.candidate_id, s.application_id, s.shift_id, s.responses
        from assessment.sheets s
        where s.shift_id = ${key.shiftId}::uuid
          and s.status in ('EXTRACTED', 'SCORED')
          and not exists (
            select 1 from assessment.scores sc
            where sc.sheet_id = s.id and sc.key_version_id = ${key.id}::uuid
          )
        order by s.id asc
        limit ${pageSize}
      `;
      if (!page.length) break;
      await db().transaction(async (tx: any) => {
        for (const row of page) {
          const scored = await scoreSheetForClient(tx, {
            sheet: {
              id: row.id,
              candidateId: row.candidate_id,
              applicationId: row.application_id,
              shiftId: row.shift_id,
              responses: row.responses,
            },
            key,
            questions,
            correlationId,
          });
          if (scored) newlyScored++;
        }
      });
      if (injectCrash) process.exit(137);
      if (page.length < pageSize) break;
    }

    const snapshot = await db().transaction(async (tx: any) =>
      recomputeScoringStatus(tx, {
        key,
        correlationId,
        newlyScored,
        forceComplete: options.forceComplete ?? true,
        source,
      }),
    );

    await db()
      .update(scoringRuns)
      .set({
        status: "COMPLETED",
        totalSheets: snapshot.totalSheets,
        scoredSheets: snapshot.scoredSheets,
        finishedAt: new Date(),
      })
      .where(eq(scoringRuns.id, run.id));

    logger.info(
      {
        keyId,
        version: key.version,
        shiftId: key.shiftId,
        newlyScored,
        scoredSheets: snapshot.scoredSheets,
        totalSheets: snapshot.totalSheets,
        pending: snapshot.pending,
        ms: Date.now() - startedMs,
      },
      "scoring pass finished",
    );
    return {
      keyId,
      newlyScored,
      totalScoreable: snapshot.scoredSheets + snapshot.pending,
      completed: snapshot.completed,
    };
  } catch (err) {
    await db().update(scoringRuns).set({ status: "FAILED", finishedAt: new Date() }).where(eq(scoringRuns.id, run.id));
    throw err;
  }
}

export async function handleScoringJob(
  payload: ScoringJobPayload,
  publish?: PublishJob,
): Promise<void> {
  if (payload.kind === "key_published" && payload.keyId) {
    await scoreKeyVersion(payload.keyId, { source: "key_published", correlationId: payload.correlationId, crashAfterFirstPage: payload.crashAfterFirstPage });
    return;
  }
  if (payload.kind === "score_pending") {
    let keyId = payload.keyId;
    if (!keyId && payload.shiftId) {
      const key = await getActiveKey(db(), payload.shiftId);
      keyId = key?.id;
    }
    if (!keyId) return;
    await scoreKeyVersion(keyId, { source: "scan_ingest", correlationId: payload.correlationId });
    return;
  }
  void publish;
}

/** Scores one manually resolved sheet against the active key, if any. */
export async function rescoreSheet(
  sheetId: string,
  correlationId: string,
): Promise<{ scored: boolean; status: string }> {
  const [sheet] = await db().select().from(sheetsTable).where(eq(sheetsTable.id, sheetId)).limit(1);
  if (!sheet) throw new Error("Sheet not found");
  const key = await getActiveKey(db(), sheet.shiftId);
  if (!key) return { scored: false, status: sheet.status };
  const questions = await loadKeyQuestions(db(), key.id);
  const scored = await db().transaction(async (tx: any) => scoreSheetForClient(tx, { sheet, key, questions, correlationId }));
  return { scored: !!scored, status: scored ? "SCORED" : sheet.status };
}

/** Loads all questions of the current active key as plain rows (for admin UI). */
export async function activeKeyWithQuestions(shiftId: string) {
  const key = await getActiveKey(db(), shiftId);
  if (!key) return null;
  const questions = await db()
    .select()
    .from(answerKeyQuestions)
    .where(eq(answerKeyQuestions.keyId, key.id));
  return { key, questions };
}

export { answerKeys };
