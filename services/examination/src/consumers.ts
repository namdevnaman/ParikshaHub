import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import {
  addOutbox,
  applicationProjection,
  claimProcessed,
  db,
  examinationOutbox,
  examinationProcessedEvents,
} from "@ph/db";
import { getLogger, makeEvent, newToken } from "@ph/core";
import type { Bus } from "@ph/bus";

const logger = getLogger("examination:consumers");

const confirmedSchema = z.object({
  applicationId: z.string().uuid(),
  candidateId: z.string().uuid(),
  candidateName: z.string(),
  applicationNo: z.string(),
  dob: z.string(),
  photoKey: z.string().nullable().optional(),
  submittedAt: z.string(),
  preferences: z
    .array(
      z.object({
        districtId: z.string().uuid(),
        districtName: z.string().optional().default(""),
        priority: z.number().int(),
      }),
    )
    .default([]),
  accessibility: z.boolean().optional().default(false),
  needsScribe: z.boolean().optional().default(false),
  confirmedAt: z.string().optional(),
});

const photoSchema = z.object({
  candidateId: z.string().uuid(),
  photoKey: z.string(),
});

export async function registerConsumers(bus: Bus): Promise<void> {
  await bus.consumeEvents(
    "events.examination",
    ["application.confirmed", "candidate.photo.updated"],
    async ({ envelope }) => {
      if (envelope.type === "application.confirmed") {
        const payload = confirmedSchema.parse(envelope.payload);
        await db().transaction(async (tx: any) => {
          if (
            !(await claimProcessed(
              tx,
              examinationProcessedEvents,
              "application-confirmed",
              envelope.id,
            ))
          ) {
            return;
          }
          const confirmedAt = payload.confirmedAt ? new Date(payload.confirmedAt) : new Date(envelope.occurredAt);
          const values = {
            applicationId: payload.applicationId,
            candidateId: payload.candidateId,
            candidateName: payload.candidateName,
            applicationNo: payload.applicationNo,
            dob: payload.dob,
            photoKey: payload.photoKey || null,
            submittedAt: new Date(payload.submittedAt),
            preferences: payload.preferences.map((p) => ({
              districtId: p.districtId,
              districtName: p.districtName || "",
              priority: p.priority,
            })),
            accessibility: payload.accessibility,
            needsScribe: payload.needsScribe,
            confirmedAt,
            updatedAt: new Date(),
          };
          await tx
            .insert(applicationProjection)
            .values(values)
            .onConflictDoUpdate({
              target: applicationProjection.applicationId,
              set: {
                candidateName: values.candidateName,
                applicationNo: values.applicationNo,
                dob: values.dob,
                submittedAt: values.submittedAt,
                preferences: values.preferences,
                accessibility: values.accessibility,
                needsScribe: values.needsScribe,
                confirmedAt: values.confirmedAt,
                updatedAt: values.updatedAt,
              },
            });
          logger.info(
            { applicationId: payload.applicationId, candidateId: payload.candidateId },
            "confirmed application projected for allocation",
          );
        });
      } else if (envelope.type === "candidate.photo.updated") {
        const payload = photoSchema.parse(envelope.payload);
        const highPriorityJobs: Array<{ jobId: string; correlationId: string }> = [];
        await db().transaction(async (tx: any) => {
          if (
            !(await claimProcessed(
              tx,
              examinationProcessedEvents,
              "candidate-photo-updated",
              envelope.id,
            ))
          ) {
            return;
          }
          await tx
            .update(applicationProjection)
            .set({ photoKey: payload.photoKey, updatedAt: new Date() })
            .where(eq(applicationProjection.candidateId, payload.candidateId));

          // Only this candidate's active card is regenerated, as a high-priority
          // replacement that jumps ahead of the bulk queue.
          const activeRows = (await tx.execute(sql`
            select id, application_id, allocation_id, centre_id, shift_id, exam_date::text as exam_date,
              reporting_time, version, status
            from examination.admit_cards
            where candidate_id = ${payload.candidateId}::uuid
              and status in ('PENDING', 'PROCESSING', 'READY')
            order by version desc limit 1
            for update
          `)) as unknown as Array<any>;
          const active = activeRows[0];
          if (active) {
            const now = new Date();
            const [{ maxVersion }] = (await tx.execute(sql`
              select coalesce(max(version), 0)::int as "maxVersion"
              from examination.admit_cards where candidate_id = ${payload.candidateId}::uuid
            `)) as unknown as Array<{ maxVersion: number }>;
            const nextVersion = Number(maxVersion || 0) + 1;
            await tx.execute(sql`
              update examination.admit_card_jobs set status = 'CANCELLED', updated_at = now()
              where card_id = ${active.id}::uuid and status in ('PENDING', 'PROCESSING')
            `);
            await tx.execute(sql`
              update examination.admit_cards set status = 'SUPERSEDED', superseded_at = ${now.toISOString()}::timestamptz, updated_at = ${now.toISOString()}::timestamptz
              where id = ${active.id}::uuid
            `);
            const qrToken = newToken(18);
            const [newCard] = (await tx.execute(sql`
              insert into examination.admit_cards
                (candidate_id, application_id, allocation_id, version, status, qr_token, centre_id, shift_id,
                 exam_date, reporting_time, priority)
              values (${payload.candidateId}::uuid, ${active.application_id}::uuid, ${active.allocation_id}::uuid,
                ${nextVersion}, 'PENDING', ${qrToken}, ${active.centre_id}::uuid, ${active.shift_id}::uuid,
                ${active.exam_date}::date, ${active.reporting_time}, 'HIGH')
              returning id
            `)) as unknown as Array<{ id: string }>;
            const jobCorrelation = envelope.correlationId || envelope.id;
            const [job] = (await tx.execute(sql`
              insert into examination.admit_card_jobs (card_id, priority, payload)
              values (${newCard.id}::uuid, 'HIGH', ${JSON.stringify({ correlationId: jobCorrelation })}::jsonb)
              returning id
            `)) as unknown as Array<{ id: string }>;
            await addOutbox(
              tx,
              examinationOutbox,
              makeEvent(
                "admit_card.superseded",
                {
                  candidateId: payload.candidateId,
                  applicationId: active.application_id,
                  oldCardId: active.id,
                  newCardId: newCard.id,
                  version: nextVersion,
                  reason: "photo_updated",
                },
                { producer: "examination", correlationId: jobCorrelation },
              ),
            );
            highPriorityJobs.push({
              jobId: job.id,
              correlationId: jobCorrelation,
            });
          }
        });
        for (const job of highPriorityJobs) {
          await bus.publishJob(
            "q.admit_card.high",
            { jobId: job.jobId },
            { correlationId: job.correlationId, messageId: job.jobId, priority: "HIGH" },
          );
        }
      }
    },
    10,
  );
}
