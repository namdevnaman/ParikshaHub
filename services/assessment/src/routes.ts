import { Router } from "express";
import express from "express";
import { z } from "zod";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  addOutbox,
  answerKeyQuestions,
  answerKeys,
  assessmentOutbox,
  assessmentScoringStatus,
  batches,
  db,
  objections,
  pg,
  sheets,
  uploadParts,
  uploads,
} from "@ph/db";
import {
  ApiError,
  DEFAULT_EXAM_ID,
  isDemo,
  OBJECTION_FEE_PAISE,
  STAFF_ROLES,
  asyncHandler,
  badRequest,
  conflict,
  putObject,
  completeMultipart,
  getObjectBuffer,
  makeEvent,
  newId,
  notFound,
  pageParams,
  requireRole,
  sha256,
  uploadPart,
  type EventEnvelope,
} from "@ph/core";
import type { Bus } from "@ph/bus";
import { normaliseResponses, TOTAL_QUESTIONS, validateKeyQuestions } from "./lib/scoring";
import { scoreKeyVersion, rescoreSheet } from "./jobs";

const QUESTIONS_MIN = 1;
const MAX_PARTS = 10000;
const STAFF = STAFF_ROLES;

const initSchema = z.object({
  hubId: z.string().min(1).max(64),
  batchKey: z.string().min(1).max(160),
  centreId: z.string().uuid(),
  shiftId: z.string().uuid(),
  fileName: z.string().min(1).max(255),
  totalSize: z.number().int().min(1).max(256 * 1024 * 1024),
  checksum: z.string().regex(/^[a-f0-9]{64}$/i, "checksum must be a sha256 hex digest"),
  contentType: z.string().max(100).optional(),
});

const keyQuestionSchema = z.object({
  questionNo: z.number().int().min(1).max(TOTAL_QUESTIONS),
  acceptedAnswers: z.array(z.string()).default([]),
  dropped: z.boolean().optional().default(false),
});

const keySchema = z.object({
  shiftId: z.string().uuid(),
  notes: z.string().max(1000).optional(),
  questions: z.array(keyQuestionSchema).optional(),
});

const keyUpdateSchema = z.object({
  notes: z.string().max(1000).optional(),
  questions: z.array(keyQuestionSchema),
});

const publishSchema = z.object({
  status: z.enum(["PROVISIONAL", "FINAL"]),
  crashAfterFirstPage: z.boolean().optional(),
  notes: z.string().max(1000).optional(),
});

const resolveSchema = z.object({
  responses: z.string().regex(new RegExp(`^[A-D-]{${TOTAL_QUESTIONS}}$`), `responses must be ${TOTAL_QUESTIONS} characters of A-D or -`),
  note: z.string().max(500).optional(),
});

const sheetStatusSchema = z.object({
  status: z.enum(["QUARANTINED", "FLAGGED", "MANUAL_REVIEW"]),
  reason: z.string().min(3).max(500),
});

const objectionCreateSchema = z.object({
  keyId: z.string().uuid(),
  questionNo: z.number().int().min(1).max(TOTAL_QUESTIONS),
  reason: z.string().min(10).max(2000),
});

const objectionReviewSchema = z.object({
  decision: z.enum(["UPHELD", "REJECTED"]),
  resolution: z.string().min(3).max(2000),
  correction: z
    .object({
      dropped: z.boolean().optional(),
      acceptedAnswers: z.array(z.enum(["A", "B", "C", "D"])).optional(),
    })
    .optional(),
});

function requireAuth(req: any): NonNullable<typeof req.auth> {
  if (!req.auth) throw new ApiError(401, "UNAUTHENTICATED", "Sign in required");
  return req.auth;
}

function assessmentEvent(type: string, payload: unknown, correlationId: string): EventEnvelope {
  return makeEvent(type, payload, { producer: "assessment", correlationId });
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as any;
  return e?.code === "23505" || e?.cause?.code === "23505" || e?.constraint_name !== undefined;
}

function cleanQuestions(
  questions: Array<{ questionNo: number; acceptedAnswers: string[]; dropped?: boolean }>,
) {
  return questions
    .map((q) => ({
      questionNo: q.questionNo,
      acceptedAnswers: (q.acceptedAnswers || []).map((a) => a.trim().toUpperCase()).filter(Boolean),
      dropped: !!q.dropped,
    }))
    .sort((a, b) => a.questionNo - b.questionNo);
}

async function insertKeyQuestions(tx: any, keyId: string, questions: ReturnType<typeof cleanQuestions>) {
  if (!questions.length) return;
  await tx.insert(answerKeyQuestions).values(
    questions.map((q) => ({
      keyId,
      questionNo: q.questionNo,
      acceptedAnswers: q.acceptedAnswers,
      dropped: q.dropped,
    })),
  );
}

interface SheetRow {
  id: string;
  batch_id: string;
  candidate_id: string;
  application_id: string;
  shift_id: string;
  centre_id: string;
  object_key: string;
  checksum: string;
  status: string;
  responses: string[] | null;
  confidence: string | null;
  review_reason: string | null;
  created_at: Date;
  updated_at: Date;
  scored_at: Date | null;
  candidate_name?: string | null;
  application_no?: string | null;
}

function mapSheet(r: SheetRow) {
  return {
    id: r.id,
    batchId: r.batch_id,
    candidateId: r.candidate_id,
    applicationId: r.application_id,
    shiftId: r.shift_id,
    centreId: r.centre_id,
    objectKey: r.object_key,
    checksum: r.checksum,
    status: r.status,
    responses: r.responses,
    responseString: Array.isArray(r.responses) ? r.responses.join("") : null,
    confidence: r.confidence === null ? null : Number(r.confidence),
    reviewReason: r.review_reason,
    candidateName: r.candidate_name ?? null,
    applicationNo: r.application_no ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    scoredAt: r.scored_at,
  };
}

export function createRouter(bus: Bus): Router {
  const router: Router = Router();

  // -------------------------------------------------------------------------
  // Resumable scan-batch uploads (dedupe on hubId + batchKey)
  // -------------------------------------------------------------------------

  router.post(
    "/api/assess/uploads/init",
    requireRole("SCANNING_OPERATOR", "EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const body = initSchema.parse(req.body);
      const checksum = body.checksum.toLowerCase();
      const [shift] = await pg()`select id from examination.shifts where id = ${body.shiftId}::uuid`;
      if (!shift) throw badRequest("Unknown shiftId");

      const [existing] = await db()
        .select()
        .from(uploads)
        .where(and(eq(uploads.hubId, body.hubId), eq(uploads.batchKey, body.batchKey)))
        .limit(1);

      if (existing) {
        const same =
          existing.totalSize === body.totalSize &&
          existing.checksum.toLowerCase() === checksum &&
          existing.shiftId === body.shiftId &&
          existing.centreId === body.centreId;
        if (!same) {
          throw conflict(
            "This hubId + batchKey was already used with different upload parameters",
            { uploadId: existing.id },
          );
        }
        if (existing.status === "RECEIVED") {
          const [batch] = await db()
            .select()
            .from(batches)
            .where(eq(batches.uploadId, existing.id))
            .limit(1);
          res.json({
            uploadId: existing.id,
            status: existing.status,
            deduped: true,
            completed: true,
            batchId: batch?.id || null,
            uploadedParts: [],
          });
          return;
        }
        if (existing.status === "UPLOADING") {
          const parts = await db()
            .select({
              partNumber: uploadParts.partNumber,
              etag: uploadParts.etag,
              size: uploadParts.size,
              checksum: uploadParts.checksum,
            })
            .from(uploadParts)
            .where(eq(uploadParts.uploadId, existing.id))
            .orderBy(asc(uploadParts.partNumber));
          res.json({
            uploadId: existing.id,
            status: existing.status,
            deduped: true,
            completed: false,
            s3Key: existing.s3Key,
            uploadedParts: parts,
          });
          return;
        }
        // FAILED or ABORTED: start a fresh multipart session on the same row.
        const uploadId = `staged:${newId()}`;
        await db().transaction(async (tx) => {
          await tx.delete(uploadParts).where(eq(uploadParts.uploadId, existing.id));
          await tx
            .update(uploads)
            .set({
              s3UploadId: uploadId,
              fileName: body.fileName,
              status: "UPLOADING",
              completedAt: null,
            })
            .where(eq(uploads.id, existing.id));
        });
        res.json({
          uploadId: existing.id,
          status: "UPLOADING",
          deduped: true,
          restarted: true,
          completed: false,
          s3Key: existing.s3Key,
          uploadedParts: [],
        });
        return;
      }

      const s3Key = `scans/${body.shiftId}/${body.hubId}/${body.batchKey}.bin`;
      const s3UploadId = `staged:${newId()}`;
      try {
        const [row] = await db()
          .insert(uploads)
          .values({
            hubId: body.hubId,
            batchKey: body.batchKey,
            centreId: body.centreId,
            shiftId: body.shiftId,
            fileName: body.fileName,
            totalSize: body.totalSize,
            checksum,
            s3Key,
            s3UploadId,
            status: "UPLOADING",
          })
          .returning();
        res.status(201).json({
          uploadId: row.id,
          status: "UPLOADING",
          deduped: false,
          completed: false,
          s3Key: row.s3Key,
          uploadedParts: [],
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("Upload for this batchKey was created concurrently; retry init");
        throw err;
      }
    }),
  );

  router.get(
    "/api/assess/uploads/:id",
    requireRole(...STAFF),
    asyncHandler(async (req, res) => {
      const [upload] = await db().select().from(uploads).where(eq(uploads.id, req.params.id)).limit(1);
      if (!upload) throw notFound("Upload not found");
      const parts = await db()
        .select({
          partNumber: uploadParts.partNumber,
          etag: uploadParts.etag,
          size: uploadParts.size,
          checksum: uploadParts.checksum,
          createdAt: uploadParts.createdAt,
        })
        .from(uploadParts)
        .where(eq(uploadParts.uploadId, upload.id))
        .orderBy(asc(uploadParts.partNumber));
      const [batch] = await db().select().from(batches).where(eq(batches.uploadId, upload.id)).limit(1);
      res.json({ upload, parts, batch: batch || null });
    }),
  );

  router.put(
    "/api/assess/uploads/:id/parts/:partNumber",
    requireRole("SCANNING_OPERATOR", "EXAM_ADMIN"),
    express.raw({ type: () => true, limit: "64mb" }),
    asyncHandler(async (req, res) => {
      const uploadId = String(req.params.id);
      const partNumber = Number(req.params.partNumber);
      if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > MAX_PARTS) {
        throw badRequest(`partNumber must be an integer between 1 and ${MAX_PARTS}`);
      }
      const body = req.body as Buffer;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        throw badRequest("Send the raw part bytes with Content-Type: application/octet-stream");
      }
      const [upload] = await db().select().from(uploads).where(eq(uploads.id, uploadId)).limit(1);
      if (!upload) throw notFound("Upload not found");
      if (upload.status === "RECEIVED") {
        throw conflict("This upload is already complete; no more parts are accepted", {
          uploadId,
          status: upload.status,
        });
      }
      if (upload.status !== "UPLOADING") {
        throw conflict("Upload session is not active; re-initialise the batchKey to restart", {
          status: upload.status,
        });
      }
      const checksum = sha256(body);
      let etag: string;
      try {
        if (upload.s3UploadId.startsWith("staged:")) {
          await putObject(`scan-parts/${upload.s3UploadId}/${partNumber}/${checksum}`, body);
          etag = checksum;
        } else {
          etag = await uploadPart(upload.s3Key, upload.s3UploadId, partNumber, body);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/NoSuchUpload|upload.*not.*exist/i.test(message)) {
          await db().update(uploads).set({ status: "FAILED" }).where(eq(uploads.id, upload.id));
          throw conflict("Multipart session expired; re-initialise the same batchKey to restart", {
            uploadId,
          });
        }
        throw err;
      }
      await db()
        .insert(uploadParts)
        .values({ uploadId, partNumber, etag, size: body.length, checksum })
        .onConflictDoUpdate({
          target: [uploadParts.uploadId, uploadParts.partNumber],
          set: { etag, size: body.length, checksum, createdAt: new Date() },
        });
      res.json({ uploadId, partNumber, etag, size: body.length, checksum });
    }),
  );

  router.post(
    "/api/assess/uploads/:id/complete",
    requireRole("SCANNING_OPERATOR", "EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const uploadId = String(req.params.id);
      const [upload] = await db().select().from(uploads).where(eq(uploads.id, uploadId)).limit(1);
      if (!upload) throw notFound("Upload not found");
      if (upload.status === "RECEIVED") {
        const [existingBatch] = await db().select().from(batches).where(eq(batches.uploadId, upload.id)).limit(1);
        res.json({ deduped: true, upload, batch: existingBatch || null });
        return;
      }
      if (upload.status !== "UPLOADING") {
        throw conflict("Upload is not active; re-initialise the batchKey to restart", {
          status: upload.status,
        });
      }
      const parts = await db()
        .select()
        .from(uploadParts)
        .where(eq(uploadParts.uploadId, upload.id))
        .orderBy(asc(uploadParts.partNumber));
      if (!parts.length) throw badRequest("No parts have been uploaded yet");
      for (let i = 0; i < parts.length; i++) {
        if (parts[i].partNumber !== i + 1) {
          throw badRequest(`Missing part ${i + 1}; uploaded parts must be contiguous from 1`, {
            missingPart: i + 1,
            uploadedParts: parts.map((p) => p.partNumber),
          });
        }
      }
      const sum = parts.reduce((acc, p) => acc + p.size, 0);
      if (sum !== upload.totalSize) {
        throw badRequest(
          `Uploaded ${sum} bytes but the batch was declared as ${upload.totalSize} bytes`,
          { received: sum, declared: upload.totalSize, parts: parts.length },
        );
      }

      try {
        if (upload.s3UploadId.startsWith("staged:")) {
          const chunks: Buffer[] = [];
          for (const part of parts) {
            const chunk = await getObjectBuffer(`scan-parts/${upload.s3UploadId}/${part.partNumber}/${part.checksum}`);
            if (sha256(chunk) !== part.checksum) throw new Error("Stored part checksum mismatch");
            chunks.push(chunk);
          }
          const assembled = Buffer.concat(chunks);
          if (sha256(assembled) !== upload.checksum.toLowerCase()) throw new Error("Batch checksum mismatch");
          await putObject(upload.s3Key, assembled);
        } else {
          await completeMultipart(
            upload.s3Key, upload.s3UploadId,
            parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag })),
          );
        }
      } catch (err) {
        // A concurrent complete may already have won the race.
        const [again] = await db().select().from(uploads).where(eq(uploads.id, upload.id)).limit(1);
        if (again?.status === "RECEIVED") {
          const [existingBatch] = await db().select().from(batches).where(eq(batches.uploadId, upload.id)).limit(1);
          res.json({ deduped: true, upload: again, batch: existingBatch || null });
          return;
        }
        await db().update(uploads).set({ status: "FAILED" }).where(eq(uploads.id, upload.id));
        throw new ApiError(409, "UPLOAD_COMPLETE_FAILED", `Could not finalise upload: ${(err as Error).message}`);
      }

      const buffer = await getObjectBuffer(upload.s3Key);
      const actual = sha256(buffer);
      if (actual !== upload.checksum.toLowerCase()) {
        await db().update(uploads).set({ status: "FAILED" }).where(eq(uploads.id, upload.id));
        throw new ApiError(422, "CHECKSUM_MISMATCH", "Assembled batch does not match the declared sha256 checksum", {
          expected: upload.checksum,
          actual,
        });
      }

      const result = await db().transaction(async (tx: any) => {
        const won = await tx
          .update(uploads)
          .set({ status: "RECEIVED", completedAt: new Date() })
          .where(and(eq(uploads.id, upload.id), eq(uploads.status, "UPLOADING")))
          .returning();
        if (!won.length) {
          const [again] = await tx.select().from(uploads).where(eq(uploads.id, upload.id)).limit(1);
          const [existingBatch] = await tx.select().from(batches).where(eq(batches.uploadId, upload.id)).limit(1);
          return { deduped: true, upload: again, batch: existingBatch };
        }
        const [batch] = await tx
          .insert(batches)
          .values({
            uploadId: upload.id,
            hubId: upload.hubId,
            centreId: upload.centreId,
            shiftId: upload.shiftId,
            checksum: upload.checksum,
            status: "RECEIVED",
            sheetCount: 0,
          })
          .returning();
        await addOutbox(
          tx,
          assessmentOutbox,
          assessmentEvent(
            "scan.batch.received",
            {
              batchId: batch.id,
              uploadId: upload.id,
              hubId: upload.hubId,
              centreId: upload.centreId,
              shiftId: upload.shiftId,
              fileName: upload.fileName,
              totalSize: upload.totalSize,
              checksum: upload.checksum,
              receivedAt: new Date().toISOString(),
            },
            req.correlationId,
          ),
        );
        return { deduped: false, upload: won[0], batch };
      });

      if (!result.deduped && result.batch) {
        await bus.publishJob(
          "q.scan.ingest",
          { batchId: result.batch.id },
          { correlationId: req.correlationId, messageId: `ingest:${result.batch.id}` },
        );
      }
      res.status(result.deduped ? 200 : 202).json(result);
    }),
  );

  router.get(
    "/api/assess/admin/uploads",
    requireRole(...STAFF),
    asyncHandler(async (req, res) => {
      const { limit, offset } = pageParams(req, 50, 200);
      const rows = await pg()`
        select u.id, u.hub_id, u.batch_key, u.centre_id, u.shift_id, u.file_name, u.total_size, u.checksum,
          u.status, u.created_at, u.completed_at,
          b.id as batch_id, b.status as batch_status, b.sheet_count as sheet_count,
          (select count(*)::int from assessment.upload_parts up where up.upload_id = u.id) as parts
        from assessment.uploads u
        left join assessment.batches b on b.upload_id = u.id
        order by u.created_at desc
        limit ${limit} offset ${offset}
      `;
      const [totalRow] = await pg()`select count(*)::int as n from assessment.uploads`;
      res.json({
        uploads: rows.map((r: any) => ({
          id: r.id,
          hubId: r.hub_id,
          batchKey: r.batch_key,
          centreId: r.centre_id,
          shiftId: r.shift_id,
          fileName: r.file_name,
          totalSize: r.total_size,
          checksum: r.checksum,
          status: r.status,
          parts: r.parts,
          batchId: r.batch_id,
          batchStatus: r.batch_status,
          sheetCount: r.sheet_count,
          createdAt: r.created_at,
          completedAt: r.completed_at,
        })),
        total: totalRow.n,
        limit,
        offset,
      });
    }),
  );

  // -------------------------------------------------------------------------
  // Admin overview
  // -------------------------------------------------------------------------

  router.get(
    "/api/assess/admin/overview",
    requireRole(...STAFF),
    asyncHandler(async (_req, res) => {
      const sheetRows: Array<{ status: string; n: number }> = await pg()`select status, count(*)::int as n from assessment.sheets group by status`;
      const sheetsByStatus = Object.fromEntries(sheetRows.map((r) => [r.status, r.n]));
      const totalSheets = sheetRows.reduce((a, r) => a + r.n, 0);

      const uploadRows: Array<{ status: string; n: number }> = await pg()`select status, count(*)::int as n from assessment.uploads group by status`;
      const batchRows: Array<{ status: string; n: number }> = await pg()`select status, count(*)::int as n from assessment.batches group by status`;
      const objectionRows: Array<{ status: string; n: number }> = await pg()`select status, count(*)::int as n from assessment.objections group by status`;

      const keys = await pg()`
        select k.id, k.shift_id, s.code as shift_code, k.version, k.status, k.notes, k.published_at, k.created_at,
          (select count(*)::int from assessment.answer_key_questions q where q.key_id = k.id) as question_count,
          (select count(*)::int from assessment.answer_key_questions q where q.key_id = k.id and q.dropped) as dropped_count,
          ss.total_sheets, ss.scored_sheets, ss.pending, ss.manual_review, ss.quarantined, ss.flagged, ss.completed_at
        from assessment.answer_keys k
        join examination.shifts s on s.id = k.shift_id
        left join assessment.scoring_status ss on ss.key_version_id = k.id
        order by s.code asc, k.version desc
      `;
      const latestByShift = new Map<string, any>();
      for (const k of keys) {
        if (!["PROVISIONAL", "FINAL"].includes(k.status) || latestByShift.has(k.shift_id)) continue;
        latestByShift.set(k.shift_id, {
          keyId: k.id,
          shiftId: k.shift_id,
          shiftCode: k.shift_code,
          version: k.version,
          status: k.status,
          questionCount: k.question_count,
          droppedCount: k.dropped_count,
          publishedAt: k.published_at,
          totalSheets: k.total_sheets ?? 0,
          scoredSheets: k.scored_sheets ?? 0,
          pending: k.pending ?? 0,
          manualReview: k.manual_review ?? 0,
          quarantined: k.quarantined ?? 0,
          flagged: k.flagged ?? 0,
          completedAt: k.completed_at,
          completed: k.completed_at !== null && k.completed_at !== undefined,
        });
      }
      const reviewQueue = await pg()`
        select sh.id, sh.candidate_id, sh.application_id, sh.shift_id, sh.centre_id, sh.status, sh.review_reason,
          sh.confidence, sh.created_at, p.candidate_name, p.application_no
        from assessment.sheets sh
        left join examination.application_projection p on p.application_id = sh.application_id
        where sh.status in ('MANUAL_REVIEW', 'QUARANTINED', 'FLAGGED')
        order by sh.created_at desc
        limit 12
      `;
      const [recentRun] = await pg()`
        select id, key_version_id, status, total_sheets, scored_sheets, started_at, finished_at
        from assessment.scoring_runs order by started_at desc nulls last limit 1
      `;
      const shifts = await pg()`select id, code, exam_date, start_time, end_time from examination.shifts order by code`;

      res.json({
        sheets: {
          total: totalSheets,
          byStatus: sheetsByStatus,
          extracted: sheetsByStatus.EXTRACTED || 0,
          scored: sheetsByStatus.SCORED || 0,
          manualReview: sheetsByStatus.MANUAL_REVIEW || 0,
          quarantined: sheetsByStatus.QUARANTINED || 0,
          flagged: sheetsByStatus.FLAGGED || 0,
        },
        uploads: {
          byStatus: Object.fromEntries(uploadRows.map((r) => [r.status, r.n])),
          total: uploadRows.reduce((a, r) => a + r.n, 0),
        },
        batches: {
          byStatus: Object.fromEntries(batchRows.map((r) => [r.status, r.n])),
          total: batchRows.reduce((a, r) => a + r.n, 0),
        },
        objections: {
          byStatus: Object.fromEntries(objectionRows.map((r) => [r.status, r.n])),
          total: objectionRows.reduce((a, r) => a + r.n, 0),
        },
        keys: keys.map((k: any) => ({
          id: k.id,
          shiftId: k.shift_id,
          shiftCode: k.shift_code,
          version: k.version,
          status: k.status,
          notes: k.notes,
          questionCount: k.question_count,
          droppedCount: k.dropped_count,
          publishedAt: k.published_at,
          createdAt: k.created_at,
        })),
        activeByShift: Array.from(latestByShift.values()),
        reviewQueue: reviewQueue.map((r: any) => ({
          id: r.id,
          candidateId: r.candidate_id,
          applicationId: r.application_id,
          shiftId: r.shift_id,
          centreId: r.centre_id,
          status: r.status,
          reviewReason: r.review_reason,
          confidence: r.confidence === null ? null : Number(r.confidence),
          candidateName: r.candidate_name,
          applicationNo: r.application_no,
          createdAt: r.created_at,
        })),
        recentRun: recentRun || null,
        shifts,
        scoringReady: Array.from(latestByShift.values()).every(
          (k) => k.status === "FINAL" && k.pending === 0 && (k.scoredSheets > 0 || totalSheets === 0),
        ),
      });
    }),
  );

  // -------------------------------------------------------------------------
  // Answer keys (versioned data)
  // -------------------------------------------------------------------------

  router.get(
    "/api/assess/admin/keys",
    requireRole(...STAFF),
    asyncHandler(async (req, res) => {
      const shiftId = req.query.shiftId ? String(req.query.shiftId) : null;
      const rows = shiftId
        ? await pg()`
            select k.*, s.code as shift_code,
              (select count(*)::int from assessment.answer_key_questions q where q.key_id = k.id) as question_count
            from assessment.answer_keys k join examination.shifts s on s.id = k.shift_id
            where k.shift_id = ${shiftId}::uuid order by k.version desc`
        : await pg()`
            select k.*, s.code as shift_code,
              (select count(*)::int from assessment.answer_key_questions q where q.key_id = k.id) as question_count
            from assessment.answer_keys k join examination.shifts s on s.id = k.shift_id
            order by s.code asc, k.version desc`;
      res.json({
        keys: rows.map((k: any) => ({
          id: k.id,
          shiftId: k.shift_id,
          shiftCode: k.shift_code,
          examId: k.exam_id,
          version: k.version,
          status: k.status,
          notes: k.notes,
          questionCount: k.question_count,
          publishedAt: k.published_at,
          createdBy: k.created_by,
          createdAt: k.created_at,
        })),
      });
    }),
  );

  router.post(
    "/api/assess/admin/keys",
    requireRole("EXAM_ADMIN", "SUBJECT_EXPERT"),
    asyncHandler(async (req, res) => {
      const body = keySchema.parse(req.body || {});
      const [shift] = await pg()`select id from examination.shifts where id = ${body.shiftId}::uuid`;
      if (!shift) throw badRequest("Unknown shiftId");
      const questions = body.questions ? cleanQuestions(body.questions) : undefined;
      if (questions) {
        const errors = validateKeyQuestions(questions);
        if (errors.length) throw badRequest("Answer key is invalid", errors);
      }
      const key = await db().transaction(async (tx: any) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"answer-key:" + body.shiftId}))`);
        const [{ maxVersion }] = await tx
          .select({ maxVersion: sql<number>`coalesce(max(${answerKeys.version}), 0)::int` })
          .from(answerKeys)
          .where(eq(answerKeys.shiftId, body.shiftId));
        const [row] = await tx
          .insert(answerKeys)
          .values({
            examId: DEFAULT_EXAM_ID,
            shiftId: body.shiftId,
            version: Number(maxVersion || 0) + 1,
            status: "DRAFT",
            notes: body.notes || null,
            createdBy: req.auth?.email || null,
          })
          .returning();
        if (questions) await insertKeyQuestions(tx, row.id, questions);
        return row;
      });
      res.status(201).json({ key });
    }),
  );

  router.get(
    "/api/assess/admin/keys/:id",
    requireRole(...STAFF),
    asyncHandler(async (req, res) => {
      const [key] = await db().select().from(answerKeys).where(eq(answerKeys.id, req.params.id)).limit(1);
      if (!key) throw notFound("Answer key not found");
      const questions = await db()
        .select({
          questionNo: answerKeyQuestions.questionNo,
          acceptedAnswers: answerKeyQuestions.acceptedAnswers,
          dropped: answerKeyQuestions.dropped,
        })
        .from(answerKeyQuestions)
        .where(eq(answerKeyQuestions.keyId, key.id))
        .orderBy(asc(answerKeyQuestions.questionNo));
      const [status] = await db()
        .select()
        .from(assessmentScoringStatus)
        .where(eq(assessmentScoringStatus.keyVersionId, key.id))
        .limit(1);
      res.json({ key, questions, scoring: status || null });
    }),
  );

  router.put(
    "/api/assess/admin/keys/:id",
    requireRole("EXAM_ADMIN", "SUBJECT_EXPERT"),
    asyncHandler(async (req, res) => {
      const body = keyUpdateSchema.parse(req.body || {});
      const questions = cleanQuestions(body.questions);
      const errors = validateKeyQuestions(questions);
      if (errors.length) throw badRequest("Answer key is invalid", errors);
      const updated = await db().transaction(async (tx: any) => {
        const [key] = await tx.select().from(answerKeys).where(eq(answerKeys.id, req.params.id)).limit(1).for("update");
        if (!key) throw notFound("Answer key not found");
        if (key.status !== "DRAFT") {
          throw conflict("Only DRAFT keys can be edited; create a new version instead", { status: key.status });
        }
        await tx.delete(answerKeyQuestions).where(eq(answerKeyQuestions.keyId, key.id));
        await insertKeyQuestions(tx, key.id, questions);
        const [row] = await tx
          .update(answerKeys)
          .set({ notes: body.notes ?? key.notes })
          .where(eq(answerKeys.id, key.id))
          .returning();
        return row;
      });
      res.json({ key: updated, questions: questions.length });
    }),
  );

  router.post(
    "/api/assess/admin/keys/:id/publish",
    requireRole("EXAM_ADMIN", "SUBJECT_EXPERT"),
    asyncHandler(async (req, res) => {
      const body = publishSchema.parse(req.body || {});
      const outcome = await db().transaction(async (tx: any) => {
        const [target] = await tx.select({shiftId: answerKeys.shiftId}).from(answerKeys).where(eq(answerKeys.id, req.params.id));
        if (!target) throw notFound("Answer key not found");
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"answer-key:" + target.shiftId}))`);
        const [key] = await tx.select().from(answerKeys).where(eq(answerKeys.id, req.params.id)).limit(1).for("update");
        if (!key) throw notFound("Answer key not found");
        if (key.status !== "DRAFT") throw conflict(`Key version ${key.version} is already ${key.status}`, { status: key.status });
        const rows = await tx
          .select({
            questionNo: answerKeyQuestions.questionNo,
            acceptedAnswers: answerKeyQuestions.acceptedAnswers,
            dropped: answerKeyQuestions.dropped,
          })
          .from(answerKeyQuestions)
          .where(eq(answerKeyQuestions.keyId, key.id));
        const errors = validateKeyQuestions(rows);
        if (errors.length) throw badRequest("Answer key is incomplete or invalid", errors);
        const previous = await tx
          .select()
          .from(answerKeys)
          .where(and(eq(answerKeys.shiftId, key.shiftId), inArray(answerKeys.status, ["PROVISIONAL", "FINAL"])));
        if (previous.some((p:any) => p.version >= key.version)) throw conflict("A newer answer key is already published");
        if (previous.length) {
          await tx
            .update(answerKeys)
            .set({ status: "SUPERSEDED" })
            .where(inArray(answerKeys.id, previous.map((p: any) => p.id)));
        }
        const now = new Date();
        const [updated] = await tx
          .update(answerKeys)
          .set({ status: body.status, publishedAt: now, notes: body.notes ?? key.notes })
          .where(eq(answerKeys.id, key.id))
          .returning();
        await addOutbox(
          tx,
          assessmentOutbox,
          assessmentEvent(
            "answer_key.published",
            {
              keyId: key.id,
              examId: key.examId,
              shiftId: key.shiftId,
              keyVersion: key.version,
              status: body.status,
              publishedAt: now.toISOString(),
              supersedesKeyIds: previous.map((p: any) => p.id),
              droppedQuestions: (rows as any[]).filter((r) => r.dropped).map((r) => r.questionNo),
            },
            req.correlationId,
          ),
        );
        return { key: updated, superseded: previous.map((p: any) => p.id) };
      });

      await bus.publishJob(
        "q.scoring",
        { kind: "key_published", keyId: outcome.key.id, correlationId: req.correlationId, crashAfterFirstPage: isDemo() && body.crashAfterFirstPage === true },
        { correlationId: req.correlationId, messageId: `score:key:${outcome.key.id}:v${outcome.key.version}` },
      );
      res.status(202).json(outcome);
    }),
  );

  router.post(
    "/api/assess/admin/scoring/run",
    requireRole("EXAM_ADMIN", "SUBJECT_EXPERT"),
    asyncHandler(async (req, res) => {
      const keyId = req.body?.keyId ? String(req.body.keyId) : null;
      let keyIds: string[];
      if (keyId) {
        const [key] = await db().select().from(answerKeys).where(eq(answerKeys.id, keyId)).limit(1);
        if (!key) throw notFound("Answer key not found");
        if (key.status === "DRAFT" || key.status === "SUPERSEDED") {
          throw conflict(`Key version is ${key.status} and cannot be scored`);
        }
        keyIds = [key.id];
      } else {
        const rows = await pg()`
          select distinct on (shift_id) id, shift_id from assessment.answer_keys
          where status in ('PROVISIONAL', 'FINAL') order by shift_id, version desc
        `;
        keyIds = rows.map((r: any) => r.id);
      }
      for (const id of keyIds) {
        await bus.publishJob(
          "q.scoring",
          { kind: "key_published", keyId: id, correlationId: req.correlationId },
          { correlationId: req.correlationId, messageId: `score:manual:${id}:${newId()}` },
        );
      }
      res.status(202).json({ queued: keyIds.length, keyIds });
    }),
  );

  // -------------------------------------------------------------------------
  // Sheets: list, detail, manual resolution, quarantine
  // -------------------------------------------------------------------------

  router.get(
    "/api/assess/admin/sheets",
    requireRole(...STAFF),
    asyncHandler(async (req, res) => {
      const { limit, offset } = pageParams(req, 50, 500);
      const where = ["true"];
      const params: any[] = [];
      if (req.query.status) {
        const statuses = String(req.query.status)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (statuses.length) {
          const placeholders = statuses.map((s) => {
            params.push(s);
            return `$${params.length}`;
          });
          where.push(`s.status in (${placeholders.join(", ")})`);
        }
      }
      if (req.query.shiftId) {
        params.push(String(req.query.shiftId));
        where.push(`s.shift_id = $${params.length}::uuid`);
      }
      if (req.query.batchId) {
        params.push(String(req.query.batchId));
        where.push(`s.batch_id = $${params.length}::uuid`);
      }
      if (req.query.candidateId) {
        params.push(String(req.query.candidateId));
        where.push(`s.candidate_id = $${params.length}::uuid`);
      }
      if (req.query.q) {
        params.push(`%${String(req.query.q)}%`);
        where.push(`(p.candidate_name ilike $${params.length} or p.application_no ilike $${params.length})`);
      }
      const whereSql = where.join(" and ");
      const rows = (await pg().unsafe(
        `select s.*, p.candidate_name, p.application_no
         from assessment.sheets s
         left join examination.application_projection p on p.application_id = s.application_id
         where ${whereSql}
         order by s.created_at desc, s.id asc
         limit ${limit} offset ${offset}`,
        params,
      )) as unknown as SheetRow[];
      const countRows = (await pg().unsafe(
        `select count(*)::int as n from assessment.sheets s
         left join examination.application_projection p on p.application_id = s.application_id
         where ${whereSql}`,
        params,
      )) as unknown as Array<{ n: number }>;
      res.json({ sheets: rows.map(mapSheet), total: countRows[0]?.n || 0, limit, offset });
    }),
  );

  router.get(
    "/api/assess/admin/sheets/:id",
    requireRole(...STAFF),
    asyncHandler(async (req, res) => {
      const rows = (await pg()`
        select s.*, p.candidate_name, p.application_no
        from assessment.sheets s
        left join examination.application_projection p on p.application_id = s.application_id
        where s.id = ${req.params.id}::uuid limit 1
      `) as unknown as SheetRow[];
      const row = rows[0];
      if (!row) throw notFound("Sheet not found");
      const scoreRows = await pg()`
        select sc.*, k.version as key_version, k.status as key_status
        from assessment.scores sc join assessment.answer_keys k on k.id = sc.key_version_id
        where sc.sheet_id = ${row.id}::uuid order by k.version desc
      `;
      res.json({
        sheet: mapSheet(row),
        scores: scoreRows.map((s: any) => ({
          id: s.id,
          sheetId: s.sheet_id,
          candidateId: s.candidate_id,
          keyVersionId: s.key_version_id,
          keyVersion: s.key_version,
          keyStatus: s.key_status,
          rawQuarters: s.raw_quarters,
          rawScore: Number(s.raw_score),
          correct: s.correct,
          wrong: s.wrong,
          blank: s.blank,
          dropped: s.dropped,
          computedAt: s.computed_at,
        })),
      });
    }),
  );

  router.post(
    "/api/assess/admin/sheets/:id/resolve",
    requireRole("REVIEWER", "EXAM_ADMIN", "SUBJECT_EXPERT"),
    asyncHandler(async (req, res) => {
      const body = resolveSchema.parse(req.body || {});
      const [sheet] = await db().select().from(sheets).where(eq(sheets.id, req.params.id)).limit(1);
      if (!sheet) throw notFound("Sheet not found");
      if (sheet.status === "SCORED") throw conflict("Sheet has already been scored");
      if (!["MANUAL_REVIEW", "QUARANTINED"].includes(sheet.status)) {
        throw conflict(`Sheet in status ${sheet.status} cannot be manually resolved`, { status: sheet.status });
      }
      const responses = normaliseResponses(body.responses);
      const key = await getActiveKeyForShift(sheet.shiftId);
      const result = await db().transaction(async (tx: any) => {
        const [updated] = await tx
          .update(sheets)
          .set({
            responses,
            status: "EXTRACTED",
            confidence: "1.0000",
            reviewReason: null,
            updatedAt: new Date(),
          })
          .where(eq(sheets.id, sheet.id))
          .returning();
        return updated;
      });
      let scored = false;
      if (key) {
        const outcome = await rescoreSheet(sheet.id, req.correlationId);
        scored = outcome.scored;
        if (scored) {
          await scoreKeyVersion(key.id, { source: "manual_resolution", correlationId: req.correlationId });
        }
      }
      const [fresh] = await db().select().from(sheets).where(eq(sheets.id, sheet.id)).limit(1);
      res.json({
        sheet: mapSheet({
          ...(result as any),
          candidate_name: null,
          application_no: null,
        } as SheetRow),
        fresh: fresh ? { id: fresh.id, status: fresh.status, scoredAt: fresh.scoredAt } : null,
        scored,
      });
    }),
  );

  router.post(
    "/api/assess/admin/sheets/:id/status",
    requireRole("REVIEWER", "EXAM_ADMIN", "SUBJECT_EXPERT"),
    asyncHandler(async (req, res) => {
      const body = sheetStatusSchema.parse(req.body || {});
      const [sheet] = await db().select().from(sheets).where(eq(sheets.id, req.params.id)).limit(1);
      if (!sheet) throw notFound("Sheet not found");
      if (sheet.status === "SCORED" && body.status !== "QUARANTINED") {
        throw conflict("A scored sheet cannot be moved to the review queue; only quarantine (duplicate disposition) is allowed");
      }
      // SCORED -> QUARANTINED is the duplicate-sheet disposition: the sheet
      // leaves the scored set (its score rows remain as history) so exactly
      // one scored sheet per candidate can stand. Reason is mandatory.
      const prefix =
        body.status === "QUARANTINED"
          ? "quarantined_manual"
          : body.status === "FLAGGED"
            ? "flagged_manual"
            : "manual_review";
      const updated = await db().transaction(async (tx: any) => {
        const [row] = await tx
          .update(sheets)
          .set({
            status: body.status,
            reviewReason: `${prefix}: ${body.reason}`,
            updatedAt: new Date(),
          })
          .where(eq(sheets.id, sheet.id))
          .returning();
        if (body.status === "QUARANTINED") {
          await addOutbox(
            tx,
            assessmentOutbox,
            assessmentEvent(
              "sheet.quarantined",
              {
                sheetId: sheet.id,
                candidateId: sheet.candidateId,
                applicationId: sheet.applicationId,
                shiftId: sheet.shiftId,
                centreId: sheet.centreId,
                reason: `${prefix}: ${body.reason}`,
                previousStatus: sheet.status,
              },
              req.correlationId,
            ),
          );
        }
        return row;
      });
      res.json({ sheet: mapSheet({ ...(updated as any), candidate_name: null, application_no: null } as SheetRow) });
    }),
  );

  // -------------------------------------------------------------------------
  // Objections (₹100 per question, refunded when upheld)
  // -------------------------------------------------------------------------

  router.get(
    "/api/assess/keys/me",
    asyncHandler(async (req, res) => {
      const auth = requireAuth(req);
      if (!auth.candidateId || auth.role !== "CANDIDATE") throw new ApiError(403, "FORBIDDEN", "Candidate sign-in required");
      const [sheet] = await pg()`select shift_id from assessment.sheets where candidate_id = ${auth.candidateId}::uuid order by created_at desc limit 1`;
      if (!sheet) {res.json({keys: [], message: "Answer keys will be available after your sheet is received."});return;}
      const keys = await db().select().from(answerKeys).where(and(eq(answerKeys.shiftId, sheet.shift_id), inArray(answerKeys.status, ["PROVISIONAL", "FINAL", "SUPERSEDED"]))).orderBy(desc(answerKeys.version));
      const versions = [];
      for (const key of keys) {
        const questions = await db().select({questionNo:answerKeyQuestions.questionNo,acceptedAnswers:answerKeyQuestions.acceptedAnswers,dropped:answerKeyQuestions.dropped}).from(answerKeyQuestions).where(eq(answerKeyQuestions.keyId,key.id)).orderBy(asc(answerKeyQuestions.questionNo));
        versions.push({id:key.id,version:key.version,status:key.status,notes:key.notes,publishedAt:key.publishedAt,questions});
      }
      res.json({keys:versions});
    }),
  );

  router.post(
    "/api/assess/objections",
    asyncHandler(async (req, res) => {
      const auth = requireAuth(req);
      if (auth.role !== "CANDIDATE" || !auth.candidateId) {
        throw new ApiError(403, "FORBIDDEN", "Only candidates can raise objections");
      }
      const body = objectionCreateSchema.parse(req.body || {});
      const [sheet] = await pg()`
        select application_id, shift_id from assessment.sheets
        where candidate_id = ${auth.candidateId}::uuid
        order by created_at desc limit 1
      `;
      if (!sheet) throw conflict("No scanned answer sheet is on file for this candidate");
      const [key] = await db().select().from(answerKeys).where(eq(answerKeys.id, body.keyId)).limit(1);
      if (!key || key.shiftId !== sheet.shift_id) {
        throw badRequest("That answer key does not belong to your shift");
      }
      if (key.status !== "PROVISIONAL") {
        throw conflict("Objections are only accepted while the answer key is provisional", {
          keyStatus: key.status,
        });
      }
      const [active] = await pg()`
        select id from assessment.answer_keys
        where shift_id = ${key.shiftId}::uuid and status in ('PROVISIONAL','FINAL')
        order by version desc limit 1
      `;
      if (active?.id !== key.id) throw conflict("A newer key version has been published; objections are closed on this version");
      const [question] = await db()
        .select()
        .from(answerKeyQuestions)
        .where(and(eq(answerKeyQuestions.keyId, key.id), eq(answerKeyQuestions.questionNo, body.questionNo)))
        .limit(1);
      if (!question) throw badRequest(`Question ${body.questionNo} is not in this key`);

      const [dupe] = await db()
        .select({ id: objections.id })
        .from(objections)
        .where(
          and(
            eq(objections.candidateId, auth.candidateId),
            eq(objections.keyId, key.id),
            eq(objections.questionNo, body.questionNo),
          ),
        )
        .limit(1);
      if (dupe) throw conflict("You have already raised an objection on this question");

      try {
        const objection = await db().transaction(async (tx: any) => {
          const [row] = await tx
            .insert(objections)
            .values({
              candidateId: auth.candidateId!,
              applicationId: sheet.application_id,
              keyId: key.id,
              shiftId: key.shiftId,
              questionNo: body.questionNo,
              reason: body.reason,
              status: "SUBMITTED",
            })
            .returning();
          await addOutbox(
            tx,
            assessmentOutbox,
            assessmentEvent(
              "objection.created",
              {
                objectionId: row.id,
                candidateId: row.candidateId,
                applicationId: row.applicationId,
                keyId: row.keyId,
                shiftId: row.shiftId,
                questionNo: row.questionNo,
                reason: row.reason,
                amountPaise: OBJECTION_FEE_PAISE,
              },
              req.correlationId,
            ),
          );
          return row;
        });
        res.status(201).json({
          objection: mapObjection(objection),
          feePaise: OBJECTION_FEE_PAISE,
          next: "Pay the ₹100 objection fee to send the objection for expert review.",
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict("You have already raised an objection on this question");
        throw err;
      }
    }),
  );

  router.get(
    "/api/assess/objections/me",
    asyncHandler(async (req, res) => {
      const auth = requireAuth(req);
      if (!auth.candidateId) throw notFound("No candidate profile is linked to this account");
      const rows = await pg()`
        select o.*, k.version as key_version, k.status as key_status, s.code as shift_code
        from assessment.objections o
        join assessment.answer_keys k on k.id = o.key_id
        join examination.shifts s on s.id = o.shift_id
        where o.candidate_id = ${auth.candidateId}::uuid
        order by o.created_at desc
      `;
      res.json({
        objections: rows.map((r: any) => ({
          ...mapObjection(r),
          keyVersion: r.key_version,
          keyStatus: r.key_status,
          shiftCode: r.shift_code,
        })),
      });
    }),
  );

  router.get(
    "/api/assess/admin/objections",
    requireRole(...STAFF),
    asyncHandler(async (req, res) => {
      const { limit, offset } = pageParams(req, 50, 500);
      const where = ["true"];
      const params: any[] = [];
      if (req.query.status) {
        params.push(String(req.query.status));
        where.push(`o.status = $${params.length}`);
      }
      if (req.query.keyId) {
        params.push(String(req.query.keyId));
        where.push(`o.key_id = $${params.length}::uuid`);
      }
      const whereSql = where.join(" and ");
      const rows = await pg().unsafe(
        `select o.*, p.candidate_name, p.application_no, k.version as key_version, k.status as key_status,
           s.code as shift_code,
           q.accepted_answers as original_answers, q.dropped as original_dropped
         from assessment.objections o
         left join examination.application_projection p on p.application_id = o.application_id
         join assessment.answer_keys k on k.id = o.key_id
         join examination.shifts s on s.id = o.shift_id
         left join assessment.answer_key_questions q on q.key_id = o.key_id and q.question_no = o.question_no
         where ${whereSql}
         order by o.created_at desc
         limit ${limit} offset ${offset}`,
        params,
      );
      const countRows = (await pg().unsafe(
        `select count(*)::int as n from assessment.objections o where ${whereSql}`,
        params,
      )) as unknown as Array<{ n: number }>;
      res.json({
        objections: rows.map((r: any) => ({
          ...mapObjection(r),
          candidateName: r.candidate_name,
          applicationNo: r.application_no,
          keyVersion: r.key_version,
          keyStatus: r.key_status,
          shiftCode: r.shift_code,
          originalAnswers: r.original_answers,
          originalDropped: r.original_dropped,
        })),
        total: countRows[0]?.n || 0,
        limit,
        offset,
      });
    }),
  );

  router.post(
    "/api/assess/admin/objections/:id/review",
    requireRole("SUBJECT_EXPERT", "EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const body = objectionReviewSchema.parse(req.body || {});
      const auth = requireAuth(req);
      const outcome = await db().transaction(async (tx: any) => {
        const [objection] = await tx
          .select()
          .from(objections)
          .where(eq(objections.id, req.params.id))
          .limit(1)
          .for("update");
        if (!objection) throw notFound("Objection not found");
        if (["UPHELD", "REJECTED", "REFUND_PENDING", "REFUNDED"].includes(objection.status)) {
          throw conflict(`Objection has already been ${objection.status.toLowerCase()}`, {
            status: objection.status,
          });
        }
        if (!["PAYMENT_CONFIRMED", "UNDER_REVIEW"].includes(objection.status)) {
          throw conflict("Objection fee has not been confirmed yet; review is locked until payment", {
            status: objection.status,
          });
        }
        const now = new Date();
        if (body.decision === "REJECTED") {
          const [updated] = await tx
            .update(objections)
            .set({
              status: "REJECTED",
              resolution: body.resolution,
              reviewedBy: auth.email,
              updatedAt: now,
            })
            .where(eq(objections.id, objection.id))
            .returning();
          await addOutbox(
            tx,
            assessmentOutbox,
            assessmentEvent(
              "objection.reviewed",
              {
                objectionId: objection.id,
                candidateId: objection.candidateId,
                applicationId: objection.applicationId,
                keyId: objection.keyId,
                shiftId: objection.shiftId,
                questionNo: objection.questionNo,
                decision: "REJECTED",
                resolution: body.resolution,
                reviewedBy: auth.email,
                reviewedAt: now.toISOString(),
              },
              req.correlationId,
            ),
          );
          return { objection: updated, newKey: null };
        }

        // UPHELD: version the key with the correction, supersede the old one, rescore.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"answer-key:" + objection.shiftId}))`);
        const [sourceKey] = await tx.select().from(answerKeys)
          .where(and(eq(answerKeys.shiftId, objection.shiftId), inArray(answerKeys.status, ["PROVISIONAL", "FINAL"])))
          .orderBy(desc(answerKeys.version)).limit(1);
        if (!sourceKey) throw notFound("Answer key for this objection no longer exists");
        const [{ maxVersion }] = await tx
          .select({ maxVersion: sql<number>`coalesce(max(${answerKeys.version}), 0)::int` })
          .from(answerKeys)
          .where(eq(answerKeys.shiftId, sourceKey.shiftId));
        const nextVersion = Number(maxVersion || 0) + 1;
        const currentQuestions = await tx
          .select({
            questionNo: answerKeyQuestions.questionNo,
            acceptedAnswers: answerKeyQuestions.acceptedAnswers,
            dropped: answerKeyQuestions.dropped,
          })
          .from(answerKeyQuestions)
          .where(eq(answerKeyQuestions.keyId, sourceKey.id))
          .orderBy(asc(answerKeyQuestions.questionNo));
        if (!currentQuestions.length) throw conflict("The answer key has no questions loaded");

        const accepted = body.correction?.acceptedAnswers?.map((a) => a.toUpperCase()) || [];
        const dropIt = body.correction?.dropped === true || accepted.length === 0;
        const corrected = cleanQuestions(
          currentQuestions.map((q: any) => {
            if (q.questionNo !== objection.questionNo) return q;
            return dropIt
              ? { questionNo: q.questionNo, acceptedAnswers: [], dropped: true }
              : { questionNo: q.questionNo, acceptedAnswers: accepted, dropped: false };
          }),
        );
        const errors = validateKeyQuestions(corrected);
        if (errors.length) throw badRequest("Corrected key is invalid", errors);

        await tx
          .update(answerKeys)
          .set({ status: "SUPERSEDED" })
          .where(
            and(eq(answerKeys.shiftId, sourceKey.shiftId), inArray(answerKeys.status, ["PROVISIONAL", "FINAL"])),
          );
        const [newKey] = await tx
          .insert(answerKeys)
          .values({
            examId: sourceKey.examId,
            shiftId: sourceKey.shiftId,
            version: nextVersion,
            status: sourceKey.status === "FINAL" ? "FINAL" : "PROVISIONAL",
            publishedAt: now,
            notes: `Correction for objection on Q${objection.questionNo}: ${
              dropIt ? "question dropped" : `accepted answers ${accepted.join(", ")}`
            }. ${body.resolution}`.slice(0, 1000),
            createdBy: auth.email,
          })
          .returning();
        await insertKeyQuestions(tx, newKey.id, corrected);

        const [updated] = await tx
          .update(objections)
          .set({
            status: "UPHELD",
            resolution: body.resolution,
            reviewedBy: auth.email,
            updatedAt: now,
          })
          .where(eq(objections.id, objection.id))
          .returning();

        await addOutbox(
          tx,
          assessmentOutbox,
          assessmentEvent(
            "answer_key.published",
            {
              keyId: newKey.id,
              examId: newKey.examId,
              shiftId: newKey.shiftId,
              keyVersion: newKey.version,
              status: newKey.status,
              publishedAt: now.toISOString(),
              supersedesKeyIds: [sourceKey.id],
              droppedQuestions: corrected.filter((q) => q.dropped).map((q) => q.questionNo),
              reason: `objection_upheld:${objection.id}`,
            },
            req.correlationId,
          ),
        );
        await addOutbox(
          tx,
          assessmentOutbox,
          assessmentEvent(
            "objection.reviewed",
            {
              objectionId: objection.id,
              candidateId: objection.candidateId,
              applicationId: objection.applicationId,
              keyId: sourceKey.id,
              newKeyId: newKey.id,
              newKeyVersion: newKey.version,
              shiftId: objection.shiftId,
              questionNo: objection.questionNo,
              decision: "UPHELD",
              resolution: body.resolution,
              correctedQuestion: {
                questionNo: objection.questionNo,
                dropped: dropIt,
                acceptedAnswers: dropIt ? [] : accepted,
              },
              reviewedBy: auth.email,
              reviewedAt: now.toISOString(),
            },
            req.correlationId,
          ),
        );
        await addOutbox(
          tx,
          assessmentOutbox,
          assessmentEvent(
            "objection.upheld",
            {
              objectionId: objection.id,
              candidateId: objection.candidateId,
              applicationId: objection.applicationId,
              keyId: sourceKey.id,
              newKeyId: newKey.id,
              questionNo: objection.questionNo,
              resolution: body.resolution,
            },
            req.correlationId,
          ),
        );
        return { objection: updated, newKey };
      });

      if (outcome.newKey) {
        await bus.publishJob(
          "q.scoring",
          { kind: "key_published", keyId: outcome.newKey.id, correlationId: req.correlationId },
          {
            correlationId: req.correlationId,
            messageId: `score:key:${outcome.newKey.id}:v${outcome.newKey.version}`,
          },
        );
      }
      res.json({
        objection: mapObjection(outcome.objection),
        newKeyVersion: outcome.newKey
          ? { id: outcome.newKey.id, version: outcome.newKey.version, status: outcome.newKey.status }
          : null,
        refund: outcome.objection.status === "UPHELD" ? "initiated" : null,
      });
    }),
  );

  return router;
}

function mapObjection(o: any) {
  return {
    id: o.id,
    candidateId: o.candidate_id,
    applicationId: o.application_id,
    keyId: o.key_id,
    shiftId: o.shift_id,
    questionNo: o.question_no,
    reason: o.reason,
    status: o.status,
    obligationId: o.obligation_id,
    reviewedBy: o.reviewed_by,
    resolution: o.resolution,
    createdAt: o.created_at,
    updatedAt: o.updated_at,
  };
}

async function getActiveKeyForShift(shiftId: string) {
  const rows = await pg()`
    select id, exam_id, shift_id, version, status from assessment.answer_keys
    where shift_id = ${shiftId}::uuid and status in ('PROVISIONAL', 'FINAL')
    order by version desc limit 1
  `;
  return rows[0] || null;
}

export { inArray };
