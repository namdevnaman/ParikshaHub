import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  candidateProfiles,
  claimProcessed,
  db,
  pg,
  rawScores,
  resultProcessedEvents,
} from "@ph/db";
import { getLogger } from "@ph/core";
import type { Bus } from "@ph/bus";
import { cacheKeyMeta, markScoringStatusFromEvent } from "./lib/store";
import { reconcileFinalScoring } from "./jobs";

const logger = getLogger("result:consumers");

const confirmedSchema = z.object({
  candidateId: z.string().uuid(),
  applicationId: z.string().uuid(),
  candidateName: z.string(),
  dob: z.iso.date(),
  phone: z.string().nullish(),
  examId: z.string().uuid().optional(),
  applicationNo: z.string().optional(),
});

const scoreComputedSchema = z.object({
  scoreId: z.string().uuid().optional(),
  sheetId: z.string().uuid(),
  applicationId: z.string().uuid(),
  candidateId: z.string().uuid(),
  shiftId: z.string().uuid(),
  keyVersionId: z.string().uuid(),
  rawQuarters: z.number().int(),
  rawScore: z.number(),
  correct: z.number().int().optional().default(0),
  wrong: z.number().int().optional().default(0),
  blank: z.number().int().optional().default(0),
  dropped: z.number().int().optional().default(0),
  computedAt: z.string().optional(),
});

const scoringCompletedSchema = z.object({
  keyVersionId: z.string().uuid(),
  examId: z.string().uuid(),
  shiftId: z.string().uuid(),
  keyVersion: z.number().int(),
  keyStatus: z.string(),
  scoredSheets: z.number().int().optional().default(0),
  totalSheets: z.number().int().optional().default(0),
  pending: z.number().int().optional().default(0),
  manualReview: z.number().int().optional().default(0),
  quarantined: z.number().int().optional().default(0),
  flagged: z.number().int().optional().default(0),
  newlyScored: z.number().int().optional().default(0),
  source: z.string().optional(),
});

const keyPublishedSchema = z.object({
  keyId: z.string().uuid(),
  examId: z.string().uuid().optional(),
  shiftId: z.string().uuid(),
  keyVersion: z.number().int(),
  status: z.string(),
  publishedAt: z.string().optional(),
  droppedQuestions: z.array(z.number().int()).optional().default([]),
  changedQuestions: z.array(z.number().int()).optional().default([]),
  reason: z.string().optional(),
  supersedesKeyIds: z.array(z.string().uuid()).optional().default([]),
});

export async function registerConsumers(bus: Bus): Promise<void> {
  await bus.consumeEvents(
    "events.result",
    ["application.confirmed", "score.computed", "scoring.completed", "answer_key.published"],
    async ({ envelope }) => {
      if (envelope.type === "application.confirmed") {
        const p = confirmedSchema.parse(envelope.payload);
        await db().transaction(async (tx: any) => {
          if (!(await claimProcessed(tx, resultProcessedEvents, "application-confirmed", envelope.id))) return;
          await tx
            .insert(candidateProfiles)
            .values({
              candidateId: p.candidateId,
              applicationId: p.applicationId,
              name: p.candidateName,
              dob: p.dob,
              phone: p.phone || null,
              updatedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: candidateProfiles.candidateId,
              set: {
                applicationId: p.applicationId,
                name: p.candidateName,
                dob: p.dob,
                phone: p.phone || null,
                updatedAt: new Date(),
              },
            });
        });
        return;
      }

      if (envelope.type === "score.computed") {
        const p = scoreComputedSchema.parse(envelope.payload);
        await db().transaction(async (tx: any) => {
          if (!(await claimProcessed(tx, resultProcessedEvents, "score-computed", envelope.id))) return;
          await tx
            .insert(rawScores)
            .values({
              sheetId: p.sheetId,
              candidateId: p.candidateId,
              shiftId: p.shiftId,
              keyVersionId: p.keyVersionId,
              rawScore: p.rawScore.toFixed(2),
              rawQuarters: p.rawQuarters,
              correct: p.correct,
              wrong: p.wrong,
              dropped: p.dropped,
              computedAt: p.computedAt ? new Date(p.computedAt) : new Date(),
            })
            .onConflictDoUpdate({
              target: [rawScores.sheetId, rawScores.keyVersionId],
              set: {
                rawScore: p.rawScore.toFixed(2),
                rawQuarters: p.rawQuarters,
                correct: p.correct,
                wrong: p.wrong,
                dropped: p.dropped,
                computedAt: p.computedAt ? new Date(p.computedAt) : new Date(),
              },
            });
          // Scores can arrive before the confirmation event. Use the recorded
          // candidate identity instead of inserting a fabricated name or DOB.
          await tx.execute(sql`
            insert into result.candidate_profiles (candidate_id, application_id, name, dob, phone, shift_id, updated_at)
            select c.id, a.id, c.full_name, c.dob, c.phone, ${p.shiftId}::uuid, now()
            from application.candidates c join application.applications a on a.candidate_id = c.id
            where c.id = ${p.candidateId}::uuid and a.id = ${p.applicationId}::uuid
            on conflict (candidate_id) do update set
              shift_id = excluded.shift_id, updated_at = now()
          `);
        });
        return;
      }

      if (envelope.type === "answer_key.published") {
        const p = keyPublishedSchema.parse(envelope.payload);
        const [shift] = await pg()`select code from examination.shifts where id = ${p.shiftId}::uuid`;
        await cacheKeyMeta(p.keyId, {
          keyId: p.keyId,
          examId: p.examId,
          shiftId: p.shiftId,
          shiftCode: shift?.code || null,
          keyVersion: p.keyVersion,
          status: p.status,
          publishedAt: p.publishedAt || envelope.occurredAt,
          droppedQuestions: p.droppedQuestions,
          changedQuestions: p.changedQuestions,
          reason: p.reason || null,
        });
        await db().transaction(async (tx: any) => {
          await claimProcessed(tx, resultProcessedEvents, "answer-key-published", envelope.id);
        });
        return;
      }

      if (envelope.type === "scoring.completed") {
        const p = scoringCompletedSchema.parse(envelope.payload);
        let firstTime = false;
        await db().transaction(async (tx: any) => {
          firstTime = await claimProcessed(tx, resultProcessedEvents, "scoring-completed", envelope.id);
          if (!firstTime) return;
          await markScoringStatusFromEvent(
            {
              keyVersionId: p.keyVersionId,
              examId: p.examId,
              totalSheets: p.totalSheets,
              scoredSheets: p.scoredSheets,
              pending: p.pending,
              manualReview: p.manualReview,
              quarantined: p.quarantined,
              flagged: p.flagged,
              raw: p,
            },
            tx,
          );
        });
        if (!firstTime) return;
        if (p.keyStatus !== "FINAL") {
          logger.info(
            { keyVersionId: p.keyVersionId, keyStatus: p.keyStatus },
            "scoring completed for a non-final key; waiting for the final key",
          );
          return;
        }
        const outcome = await reconcileFinalScoring({
          examId: p.examId,
          shiftId: p.shiftId,
          keyVersion: p.keyVersion,
          keyStatus: p.keyStatus,
          source: p.source,
          correlationId: envelope.correlationId,
        });
        logger.info({ ...outcome, keyVersionId: p.keyVersionId }, "final scoring reconciliation finished");
      }
    },
    10,
  );
}

export { eq };
