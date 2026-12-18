import { z } from "zod";
import { addOutbox, claimProcessed, db, notificationOutbox, notificationProcessedEvents } from "@ph/db";
import { QUEUES, getLogger, makeEvent, newId } from "@ph/core";
import type { Bus } from "@ph/bus";
import { createDepartmentDelivery, type DepartmentRequestedPayload } from "./lib/delivery";

const logger = getLogger("notification:consumers");

const resultEventSchema = z.object({
  revisionId: z.string().uuid(),
  revisionNo: z.coerce.number().int(),
  reason: z.string().nullable().optional(),
  examId: z.string().uuid().optional(),
});

const cardGeneratedSchema = z.object({
  cardId: z.string().uuid(),
  candidateId: z.string().uuid(),
  version: z.coerce.number().int().optional(),
  rollNumber: z.union([z.string(), z.number()]).optional(),
  examDate: z.string().optional(),
  reportingTime: z.string().optional(),
});

const cardRevokedSchema = z.object({
  cardId: z.string().uuid(),
  candidateId: z.string().uuid(),
  reason: z.string().optional(),
  cancelledCentreId: z.string().uuid().optional(),
});

const requestedSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("result"),
    eventKey: z.string(),
    revisionId: z.string().uuid(),
    revisionNo: z.coerce.number().int(),
    template: z.enum(["result_published", "result_revised"]),
    reason: z.string().nullable().optional(),
    examId: z.string().uuid().optional(),
  }),
  z.object({
    kind: z.literal("direct"),
    candidateId: z.string().uuid(),
    eventKey: z.string(),
    template: z.string().optional().default("custom"),
    data: z.record(z.string(), z.unknown()).optional().default({}),
  }),
]);

const deliverRequestedSchema = z.object({
  channel: z.enum(["SMS", "WHATSAPP"]),
  ids: z.array(z.string().uuid()).min(1),
});

export async function registerConsumers(bus: Bus): Promise<void> {
  await bus.consumeEvents(
    "events.notification",
    [
      "result.published",
      "result.revised",
      "admit_card.generated",
      "admit_card.revoked",
      "department.notification.requested",
      "notification.requested",
      "notification.deliver.requested",
    ],
    async ({ envelope }) => {
      switch (envelope.type) {
        case "result.published":
        case "result.revised": {
          const p = resultEventSchema.parse(envelope.payload);
          await db().transaction(async (tx: any) => {
            if (!(await claimProcessed(tx, notificationProcessedEvents, "result-notify", envelope.id))) {
              return;
            }
            await addOutbox(
              tx,
              notificationOutbox,
              makeEvent(
                "notification.requested",
                {
                  kind: "result",
                  eventKey: `result:${p.revisionId}`,
                  revisionId: p.revisionId,
                  revisionNo: p.revisionNo,
                  template: envelope.type === "result.revised" ? "result_revised" : "result_published",
                  reason: p.reason ?? null,
                  examId: p.examId,
                },
                { producer: "notification", correlationId: envelope.correlationId },
              ),
            );
          });
          return;
        }

        case "admit_card.generated": {
          const p = cardGeneratedSchema.parse(envelope.payload);
          await db().transaction(async (tx: any) => {
            if (!(await claimProcessed(tx, notificationProcessedEvents, "card-generated-notify", envelope.id))) {
              return;
            }
            await addOutbox(
              tx,
              notificationOutbox,
              makeEvent(
                "notification.requested",
                {
                  kind: "direct",
                  candidateId: p.candidateId,
                  eventKey: `admit_card:${p.cardId}`,
                  template: "admit_card",
                  data: {
                    cardId: p.cardId,
                    version: p.version ?? 1,
                    rollNumber: p.rollNumber ?? null,
                    examDate: p.examDate ?? null,
                    reportingTime: p.reportingTime ?? null,
                  },
                },
                { producer: "notification", correlationId: envelope.correlationId },
              ),
            );
          });
          return;
        }

        case "admit_card.revoked": {
          const p = cardRevokedSchema.parse(envelope.payload);
          await db().transaction(async (tx: any) => {
            if (!(await claimProcessed(tx, notificationProcessedEvents, "card-revoked-notify", envelope.id))) {
              return;
            }
            await addOutbox(
              tx,
              notificationOutbox,
              makeEvent(
                "notification.requested",
                {
                  kind: "direct",
                  candidateId: p.candidateId,
                  eventKey: `admit_card:revoked:${p.cardId}`,
                  template: "admit_card_revoked",
                  data: { cardId: p.cardId, reason: p.reason || "withdrawn" },
                },
                { producer: "notification", correlationId: envelope.correlationId },
              ),
            );
          });
          return;
        }

        case "department.notification.requested": {
          const payload = envelope.payload as Record<string, any>;
          if (!payload?.departmentId || !payload?.eventKey) {
            logger.warn({ eventId: envelope.id }, "department notification without departmentId/eventKey ignored");
            return;
          }
          let delivery: { id: string; inserted: boolean } | null = null;
          await db().transaction(async (tx: any) => {
            if (!(await claimProcessed(tx, notificationProcessedEvents, "department-notify", envelope.id))) {
              return;
            }
            delivery = await createDepartmentDelivery(tx, payload as unknown as DepartmentRequestedPayload);
          });
          const d = delivery as { id: string; inserted: boolean } | null;
          if (d?.inserted) {
            await bus
              .publishJob(
                QUEUES.departmentWebhook,
                { kind: "deliver", deliveryId: d.id },
                { correlationId: envelope.correlationId, messageId: `dept-webhook:${d.id}:1` },
              )
              .catch((err) =>
                logger.warn(
                  { err, deliveryId: d.id },
                  "department webhook not enqueued immediately; sweeper will pick it up",
                ),
              );
          }
          return;
        }

        case "notification.requested": {
          const p = requestedSchema.parse(envelope.payload);
          const correlationId = envelope.correlationId || newId();
          if (p.kind === "result") {
            await bus.publishJob(
              QUEUES.notification,
              {
                kind: "result.fanout",
                eventKey: p.eventKey,
                revisionId: p.revisionId,
                revisionNo: p.revisionNo,
                template: p.template,
                reason: p.reason ?? undefined,
                examId: p.examId,
                correlationId,
              },
              { correlationId, messageId: `notify:fanout:${p.eventKey}` },
            );
          } else {
            await bus.publishJob(
              QUEUES.notification,
              {
                kind: "direct",
                candidateId: p.candidateId,
                eventKey: p.eventKey,
                template: p.template,
                data: p.data,
                correlationId,
              },
              { correlationId, messageId: `notify:direct:${p.eventKey}` },
            );
          }
          return;
        }

        case "notification.deliver.requested": {
          const p = deliverRequestedSchema.parse(envelope.payload);
          await bus.publishJob(
            QUEUES.notification,
            {
              kind: "send",
              channel: p.channel,
              ids: p.ids,
              correlationId: envelope.correlationId,
            },
            { correlationId: envelope.correlationId, messageId: `notify:send:${p.ids[0]}` },
          );
          return;
        }

        default:
          return;
      }
    },
    30,
  );
}
