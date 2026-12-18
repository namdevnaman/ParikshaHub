import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  assessmentProcessedEvents,
  attendanceProjection,
  claimProcessed,
  db,
  objections,
  sheets,
} from "@ph/db";
import { getLogger } from "@ph/core";
import type { Bus } from "@ph/bus";
import { getActiveKey } from "./lib/scoring-db";

const logger = getLogger("assessment:consumers");

const attendanceSchema = z.object({
  centreId: z.string().uuid().optional(),
  shiftId: z.string().uuid(),
  candidateId: z.string().uuid(),
  applicationId: z.string().uuid().optional(),
  status: z.enum(["PRESENT", "ABSENT"]),
  markedAt: z.string(),
});

const paymentSchema = z.object({
  objectionId: z.string().uuid().nullable().optional(),
  purpose: z.string(),
});

const refundSchema = z.object({
  objectionId: z.string().uuid().nullable().optional(),
});

export async function registerConsumers(bus: Bus): Promise<void> {
  await bus.consumeEvents(
    "events.assessment",
    ["attendance.recorded", "payment.succeeded", "refund.succeeded"],
    async ({ envelope }) => {
      if (envelope.type === "attendance.recorded") {
        const p = attendanceSchema.parse(envelope.payload);
        const markedAt = new Date(p.markedAt);
        if (Number.isNaN(markedAt.getTime())) return;
        let restored = false;

        await db().transaction(async (tx: any) => {
          if (
            !(await claimProcessed(tx, assessmentProcessedEvents, "attendance-recorded", envelope.id))
          ) {
            return;
          }
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${p.shiftId + ":" + p.candidateId}))`);
          const [existing] = await tx
            .select()
            .from(attendanceProjection)
            .where(
              and(
                eq(attendanceProjection.shiftId, p.shiftId),
                eq(attendanceProjection.candidateId, p.candidateId),
              ),
            )
            .limit(1)
            .for("update");
          // Late, out-of-order updates: the latest mark wins, older ones are ignored.
          if (existing && markedAt.getTime() <= new Date(existing.markedAt).getTime()) {
            logger.info(
              { candidateId: p.candidateId, shiftId: p.shiftId, status: p.status },
              "stale attendance mark ignored",
            );
            return;
          }
          const now = new Date();
          await tx
            .insert(attendanceProjection)
            .values({
              shiftId: p.shiftId,
              candidateId: p.candidateId,
              status: p.status,
              markedAt,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: [attendanceProjection.shiftId, attendanceProjection.candidateId],
              set: { status: p.status, markedAt, updatedAt: now },
            });

          if (p.status === "ABSENT") {
            const flagged = await tx
              .update(sheets)
              .set({
                status: "FLAGGED",
                reviewReason: "absent: candidate was marked absent for this shift",
                updatedAt: now,
              })
              .where(
                and(
                  eq(sheets.shiftId, p.shiftId),
                  eq(sheets.candidateId, p.candidateId),
                  inArray(sheets.status, ["EXTRACTED", "SCORED"]),
                ),
              )
              .returning({ id: sheets.id });
            if (flagged.length) {
              logger.info(
                { sheetIds: flagged.map((f: any) => f.id), candidateId: p.candidateId },
                "sheets flagged because candidate is absent",
              );
            }
          } else {
            const unflagged = await tx
              .update(sheets)
              .set({ status: "EXTRACTED", reviewReason: null, updatedAt: now })
              .where(
                and(
                  eq(sheets.shiftId, p.shiftId),
                  eq(sheets.candidateId, p.candidateId),
                  eq(sheets.status, "FLAGGED"),
                  sql`${sheets.reviewReason} like 'absent:%'`,
                ),
              )
              .returning({ id: sheets.id });
            if (unflagged.length) {
              await tx.execute(sql`
                update assessment.sheets sh set status = 'SCORED'
                where sh.id = any(${unflagged.map((f:any)=>f.id)}::uuid[])
                  and exists (select 1 from assessment.scores sc join assessment.answer_keys k on k.id = sc.key_version_id
                    where sc.sheet_id = sh.id and k.status in ('PROVISIONAL', 'FINAL'))
              `);
              restored = true;
              logger.info(
                { sheetIds: unflagged.map((f: any) => f.id), candidateId: p.candidateId },
                "absent flag cleared after late present mark",
              );
            }
          }
        });

        if (restored) {
          const key = await getActiveKey(db(), p.shiftId);
          if (key) {
            await bus
              .publishJob(
                "q.scoring",
                {
                  kind: "score_pending",
                  keyId: key.id,
                  shiftId: p.shiftId,
                  correlationId: envelope.correlationId,
                },
                {
                  correlationId: envelope.correlationId,
                  messageId: `score:${key.id}:attendance:${envelope.id}`,
                },
              )
              .catch((err) =>
                logger.warn({ err }, "could not enqueue scoring after attendance correction"),
              );
          }
        }
        return;
      }

      if (envelope.type === "refund.succeeded") {
        const p = refundSchema.parse(envelope.payload);
        if (!p.objectionId) return;
        const objectionId = p.objectionId;
        await db().transaction(async (tx: any) => {
          if (!(await claimProcessed(tx, assessmentProcessedEvents, "objection-refund", envelope.id))) {
            return;
          }
          await tx
            .update(objections)
            .set({ status: "REFUNDED", updatedAt: new Date() })
            .where(and(eq(objections.id, objectionId), eq(objections.status, "UPHELD")));
        });
        return;
      }

      if (envelope.type === "payment.succeeded") {
        const p = paymentSchema.parse(envelope.payload);
        if (p.purpose !== "OBJECTION_FEE" || !p.objectionId) return;
        const objectionId = p.objectionId;
        await db().transaction(async (tx: any) => {
          if (
            !(await claimProcessed(tx, assessmentProcessedEvents, "objection-payment", envelope.id))
          ) {
            return;
          }
          await tx
            .update(objections)
            .set({ status: "PAYMENT_CONFIRMED", updatedAt: new Date() })
            .where(and(eq(objections.id, objectionId), eq(objections.status, "SUBMITTED")));
        });
      }
    },
    10,
  );
}
