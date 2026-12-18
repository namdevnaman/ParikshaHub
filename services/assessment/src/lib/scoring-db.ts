import { and, eq, sql as dsql } from "drizzle-orm";
import {
  addOutbox,
  answerKeyQuestions,
  answerKeys,
  assessmentOutbox,
  assessmentScoringStatus,
  attendanceProjection,
  scores,
  sheets,
} from "@ph/db";
import { makeEvent, type EventEnvelope } from "@ph/core";
import {
  scoreResponses,
  type KeyQuestion,
  type ScoreBreakdown,
  TOTAL_QUESTIONS,
} from "./scoring";

export interface SheetLike {
  id: string;
  candidateId: string;
  applicationId: string;
  shiftId: string;
  responses: string[] | null;
}

export async function loadKeyQuestions(client: any, keyId: string): Promise<KeyQuestion[]> {
  const rows = await client
    .select({
      questionNo: answerKeyQuestions.questionNo,
      acceptedAnswers: answerKeyQuestions.acceptedAnswers,
      dropped: answerKeyQuestions.dropped,
    })
    .from(answerKeyQuestions)
    .where(eq(answerKeyQuestions.keyId, keyId));
  return rows
    .map((r: any) => ({
      questionNo: r.questionNo,
      acceptedAnswers: r.acceptedAnswers || [],
      dropped: !!r.dropped,
    }))
    .sort((a: KeyQuestion, b: KeyQuestion) => a.questionNo - b.questionNo);
}

export async function getActiveKey(client: any, shiftId: string) {
  const rows = await client
    .select()
    .from(answerKeys)
    .where(eq(answerKeys.shiftId, shiftId))
    .orderBy(answerKeys.version);
  const active = rows.filter((k: any) => k.status === "PROVISIONAL" || k.status === "FINAL");
  active.sort((a: any, b: any) => b.version - a.version);
  return active[0] || null;
}

function assessmentEvent(
  tx: any,
  type: string,
  payload: unknown,
  correlationId: string,
): Promise<void> {
  const event: EventEnvelope = makeEvent(type, payload, {
    producer: "assessment",
    correlationId,
  });
  return addOutbox(tx, assessmentOutbox, event);
}

/**
 * Scores one sheet against one key version, records the score row, marks the
 * sheet SCORED and writes a score.computed event to the outbox. Idempotent:
 * re-scoring the same (sheet, key) overwrites the computed values in place.
 */
export async function scoreSheetForClient(
  tx: any,
  input: {
    sheet: SheetLike;
    key: { id: string; examId?: string | null; shiftId?: string | null };
    questions: KeyQuestion[];
    correlationId: string;
  },
): Promise<{ scoreId: string; breakdown: ScoreBreakdown; computedAt: Date } | null> {
  const { sheet, key, questions, correlationId } = input;
  // Serialize with attendance updates and re-check the sheet after acquiring the lock.
  await tx.execute(dsql`select pg_advisory_xact_lock(hashtext(${sheet.shiftId + ":" + sheet.candidateId}))`);
  const [current] = await tx.select().from(sheets).where(eq(sheets.id, sheet.id)).for("update");
  if (!current || !["EXTRACTED", "SCORED"].includes(current.status)) return null;
  const [mark] = await tx.select().from(attendanceProjection).where(and(eq(attendanceProjection.shiftId, sheet.shiftId),eq(attendanceProjection.candidateId, sheet.candidateId)));
  if (mark?.status === "ABSENT") {
    await tx.update(sheets).set({status:"FLAGGED",reviewReason:"absent: candidate was marked absent for this shift"}).where(eq(sheets.id,sheet.id));
    return null;
  }
  const [existing] = await tx.select({id:scores.id}).from(scores).where(and(eq(scores.sheetId,sheet.id),eq(scores.keyVersionId,key.id)));
  if (existing && current.status === "SCORED") return null;
  const breakdown = scoreResponses(current.responses, questions, TOTAL_QUESTIONS);
  const now = new Date();
  const values = {
    sheetId: sheet.id,
    candidateId: sheet.candidateId,
    shiftId: sheet.shiftId,
    keyVersionId: key.id,
    rawQuarters: breakdown.rawQuarters,
    rawScore: breakdown.rawScore.toFixed(2),
    correct: breakdown.correct,
    wrong: breakdown.wrong,
    blank: breakdown.blank,
    dropped: breakdown.dropped,
    computedAt: now,
  };
  const [row] = await tx
    .insert(scores)
    .values(values)
    .onConflictDoUpdate({
      target: [scores.sheetId, scores.keyVersionId],
      set: {
        rawQuarters: values.rawQuarters,
        rawScore: values.rawScore,
        correct: values.correct,
        wrong: values.wrong,
        blank: values.blank,
        dropped: values.dropped,
        computedAt: now,
      },
    })
    .returning({ id: scores.id });

  await tx
    .update(sheets)
    .set({ status: "SCORED", scoredAt: now, updatedAt: now })
    .where(eq(sheets.id, sheet.id));

  await assessmentEvent(
    tx,
    "score.computed",
    {
      scoreId: row.id,
      sheetId: sheet.id,
      applicationId: sheet.applicationId,
      candidateId: sheet.candidateId,
      shiftId: sheet.shiftId,
      keyVersionId: key.id,
      rawQuarters: breakdown.rawQuarters,
      rawScore: Number(breakdown.rawScore.toFixed(2)),
      correct: breakdown.correct,
      wrong: breakdown.wrong,
      blank: breakdown.blank,
      dropped: breakdown.dropped,
      computedAt: now.toISOString(),
    },
    correlationId,
  );

  return { scoreId: row.id, breakdown, computedAt: now };
}

export interface ScoringStatusSnapshot {
  totalSheets: number;
  scoredSheets: number;
  pending: number;
  manualReview: number;
  quarantined: number;
  flagged: number;
  completed: boolean;
}

/**
 * Recomputes the per-key scoring progress row and emits scoring.completed when
 * every scoreable sheet of the shift has a score for this key version.
 */
export async function recomputeScoringStatus(
  client: any,
  input: {
    key: { id: string; examId: string; shiftId: string; version: number; status: string };
    correlationId: string;
    newlyScored: number;
    forceComplete?: boolean;
    source: string;
  },
): Promise<ScoringStatusSnapshot> {
  const { key, correlationId, newlyScored, forceComplete, source } = input;
  const keyId = key.id;
  const shiftId = key.shiftId;
  const rows: Array<{
    total: number;
    scored: number;
    scoreable: number;
    manual: number;
    quarantined: number;
    flagged: number;
  }> = await client.execute(dsql`
    select
      (select count(*)::int from assessment.sheets where shift_id = ${shiftId}::uuid and status in ('EXTRACTED','SCORED','MANUAL_REVIEW','QUARANTINED','FLAGGED')) as total,
      (select count(*)::int from assessment.scores where key_version_id = ${keyId}::uuid) as scored,
      (select count(*)::int from assessment.sheets where shift_id = ${shiftId}::uuid and status in ('EXTRACTED','SCORED')) as scoreable,
      (select count(*)::int from assessment.sheets where shift_id = ${shiftId}::uuid and status = 'MANUAL_REVIEW') as manual,
      (select count(*)::int from assessment.sheets where shift_id = ${shiftId}::uuid and status = 'QUARANTINED') as quarantined,
      (select count(*)::int from assessment.sheets where shift_id = ${shiftId}::uuid and status = 'FLAGGED') as flagged
  `);
  const r = rows[0];
  const totalSheets = Number(r.total);
  const scoredSheets = Number(r.scored);
  const scoreable = Number(r.scoreable);
  const manualReview = Number(r.manual);
  const quarantined = Number(r.quarantined);
  const flagged = Number(r.flagged);
  const pending = Math.max(scoreable - scoredSheets, 0);
  const completed = pending === 0;

  const now = new Date();
  const [existing] = await client
    .select()
    .from(assessmentScoringStatus)
    .where(eq(assessmentScoringStatus.keyVersionId, keyId))
    .limit(1);
  const completedAt = completed ? existing?.completedAt || now : null;
  await client
    .insert(assessmentScoringStatus)
    .values({
      keyVersionId: keyId,
      examId: key.examId,
      totalSheets,
      scoredSheets,
      pending,
      manualReview,
      quarantined,
      flagged,
      completedAt,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: assessmentScoringStatus.keyVersionId,
      set: {
        totalSheets,
        scoredSheets,
        pending,
        manualReview,
        quarantined,
        flagged,
        completedAt,
        updatedAt: now,
      },
    });

  if (completed && scoredSheets > 0 && (newlyScored > 0 || forceComplete)) {
    await assessmentEvent(
      client,
      "scoring.completed",
      {
        keyVersionId: key.id,
        examId: key.examId,
        shiftId: key.shiftId,
        keyVersion: key.version,
        keyStatus: key.status,
        scoredSheets,
        totalSheets,
        pending,
        manualReview,
        quarantined,
        flagged,
        newlyScored,
        source,
      },
      correlationId,
    );
  }

  return { totalSheets, scoredSheets, pending, manualReview, quarantined, flagged, completed };
}
