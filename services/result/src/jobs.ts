import { eq, inArray } from "drizzle-orm";
import { DEFAULT_EXAM_ID, getLogger, hashCanonical } from "@ph/core";
import { pg } from "@ph/db";
import {
  activeFinalKeyVersions,
  computeAndStoreNormalisation,
  createRevision,
  publishDueRevisions,
  publishRevision,
} from "./lib/store";
import { ApiError } from "@ph/core";

export interface ResultPublishJobPayload {
  revisionId?: string;
  examId?: string;
  correlationId?: string;
}

export async function handleResultPublishJob(payload: ResultPublishJobPayload): Promise<void> {
  const logger = getLogger("result:publish-worker");
  if (payload.revisionId) {
    try {
      const outcome = await publishRevision(payload.revisionId, {
        requireDue: true,
        correlationId: payload.correlationId,
      });
      logger.info(
        {
          revisionId: payload.revisionId,
          revisionNo: outcome.revision?.revisionNo,
          alreadyPublished: outcome.alreadyPublished,
        },
        "scheduled revision publish job handled",
      );
    } catch (err) {
      if (err instanceof ApiError && err.code === "BEFORE_ANNOUNCED_MINUTE") {
        logger.info({ revisionId: payload.revisionId }, "revision not due yet; waiting for the announced minute");
        return;
      }
      throw err;
    }
    return;
  }
  const count = await publishDueRevisions(payload.examId || DEFAULT_EXAM_ID, payload.correlationId);
  if (count > 0) logger.info({ count }, "due revisions published");
}

/**
 * Called after every FINAL key scoring pass. Only when all shifts have a FINAL
 * key and every scoring pass is complete does the exam normalise and (if a
 * revision is already published) automatically produce the next numbered
 * revision with a reason.
 */
export async function reconcileFinalScoring(input: {
  examId?: string;
  shiftId?: string;
  keyVersion?: number;
  keyStatus?: string;
  source?: string;
  correlationId?: string;
}): Promise<{ normalised: boolean; revisionId?: string; published?: boolean; reason?: string }> {
  const logger = getLogger("result:reconcile");
  const examId = input.examId || DEFAULT_EXAM_ID;
  const keyVersions = await activeFinalKeyVersions(examId);
  if (!keyVersions) return { normalised: false };

  const statuses = await pg()`
    select key_version_id, pending from result.scoring_status
    where key_version_id = any(${Object.values(keyVersions)}::uuid[])
  `;
  for (const keyVersionId of Object.values(keyVersions)) {
    const status = statuses.find((s: any) => s.key_version_id === keyVersionId);
    if (!status || Number(status.pending) > 0) return { normalised: false };
  }

  const [shift] = input.shiftId
    ? await pg()`select code from examination.shifts where id = ${input.shiftId}::uuid`
    : [];
  const reason = `Re-scored against ${shift?.code || "answer key"} version ${input.keyVersion ?? "final"}${
    input.source ? ` (${input.source})` : ""
  }`;

  const computed = await computeAndStoreNormalisation({
    examId,
    reason,
    activate: true,
    requireFinal: true,
    keyVersions,
    correlationId: input.correlationId,
  });
  const norm = computed.normalisation;
  const [published] = await pg()`
    select * from result.result_revisions
    where exam_id = ${examId}::uuid and status = 'PUBLISHED'
    order by revision_no desc limit 1
  `;
  if (published) {
    if (published.checksum === computed.checksum) {
      logger.info({ examId, normalisationId: norm.id }, "re-scoring produced no visible change");
      return { normalised: true, reason };
    }
    const { revision } = await createRevision({
      examId,
      normalisationId: norm.id,
      reason,
      publishAt: new Date(),
      createdBy: "system",
      correlationId: input.correlationId,
    });
    await publishRevision(revision.id, { requireDue: false, correlationId: input.correlationId });
    logger.info(
      { examId, revisionId: revision.id, revisionNo: revision.revisionNo, reason },
      "automatic revision published after re-scoring",
    );
    return { normalised: true, revisionId: revision.id, published: true, reason };
  }

  const [draft] = await pg()`
    select * from result.result_revisions
    where exam_id = ${examId}::uuid and status = 'DRAFT'
    order by revision_no desc limit 1
  `;
  if (draft && draft.normalisation_id === norm.id) {
    return { normalised: true, revisionId: draft.id, published: false, reason };
  }
  const { revision } = await createRevision({
    examId,
    normalisationId: norm.id,
    reason,
    draft: true,
    createdBy: "system",
    correlationId: input.correlationId,
  });
  logger.info({ examId, revisionId: revision.id, reason }, "draft revision prepared for scheduling");
  return { normalised: true, revisionId: revision.id, published: false, reason };
}

export function jobFingerprint(payload: unknown): string {
  return hashCanonical(payload ?? {});
}

export { eq, inArray };
