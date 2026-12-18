import { createServer } from "node:http";
import { Bus } from "@ph/bus";
import {
  DEFAULT_EXAM_ID,
  QUEUES,
  env,
  getLogger,
  type EventEnvelope,
} from "@ph/core";
import { closeDb, pg } from "@ph/db";
import {
  handleAdmitCardJob,
  handleAllocationJob,
  type AllocationJobPayload,
  type CardJobPayload,
} from "@ph/examination-service/jobs";
import {
  handleIngestJob,
  handleScoringJob,
  type IngestJobPayload,
  type ScoringJobPayload,
} from "@ph/assessment-service/jobs";
import { handleResultPublishJob } from "@ph/result-service/jobs";
import {
  handleDepartmentWebhookJob,
  handleNotificationJob,
  sweepDepartmentDeliveries,
  sweepUnconfirmed,
} from "@ph/notification-service/jobs";

const logger = getLogger("workers");
const port = Number(process.env.WORKER_PORT || 4110);

function optionalMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------------------
// Outbox relay: one pump per service outbox, at-least-once publish
// ---------------------------------------------------------------------------

const OUTBOX_TABLES = [
  "application.outbox",
  "payment.outbox",
  "examination.outbox",
  "assessment.outbox",
  "result.outbox",
  "notification.outbox",
] as const;

const RELAY_BATCH = 500;
const RELAY_IDLE_MS = 150;

interface OutboxRow {
  id: string;
  payload: EventEnvelope;
}

interface RelayStat {
  published: number;
  failures: number;
  lastPublishedAt: string | null;
  lastError: string | null;
}

const relayStats: Record<string, RelayStat> = {};
for (const table of OUTBOX_TABLES) {
  relayStats[table] = { published: 0, failures: 0, lastPublishedAt: null, lastError: null };
}

let stopping = false;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function relayPump(bus: Bus, table: string): Promise<void> {
  const stat = relayStats[table];
  while (!stopping) {
    try {
      const rows = await pg().unsafe<OutboxRow[]>(
        `select id, payload from ${table} where published_at is null order by created_at asc limit ${RELAY_BATCH}`,
      );
      if (!rows.length) {
        await sleep(RELAY_IDLE_MS);
        continue;
      }
      for (const row of rows) {
        const envelope = row.payload;
        if (!envelope || !envelope.type || !envelope.id) {
          throw new Error(`Outbox row ${row.id} in ${table} has an invalid envelope`);
        }
        await bus.publishEvent(envelope);
      }
      const ids = rows.map((row) => row.id);
      await pg().unsafe(
        `update ${table} set published_at = now() where id = any($1::uuid[]) and published_at is null`,
        [ids],
      );
      stat.published += rows.length;
      stat.lastPublishedAt = new Date().toISOString();
      stat.lastError = null;
      if (rows.length < RELAY_BATCH) await sleep(20);
    } catch (err) {
      stat.failures += 1;
      stat.lastError = err instanceof Error ? err.message : String(err);
      logger.warn({ err, table }, "outbox relay batch failed; retrying");
      await sleep(1_000);
    }
  }
}

// ---------------------------------------------------------------------------
// Sweepers
// ---------------------------------------------------------------------------

const ADMIT_CARD_STALE_MS = 20_000;
const ADMIT_CARD_REPUBLISH_MS = 2 * 60_000;

const sweepState = {
  admitCards: { lastRunAt: null as string | null, published: 0, lastError: null as string | null },
  notifications: {
    lastRunAt: null as string | null,
    lastResult: null as { unconfirmed: number; fallbacks: number; webhooks: number } | null,
    lastError: null as string | null,
  },
  resultDue: { lastRunAt: null as string | null, lastError: null as string | null },
};

export async function sweepAdmitCardJobs(bus: Bus): Promise<number> {
  const rows = (await pg()`
    with due as (
      select id from examination.admit_card_jobs
      where (status = 'PENDING' and (enqueued_at is null or enqueued_at < now() - (${ADMIT_CARD_REPUBLISH_MS}::int * interval '1 millisecond')))
         or (status = 'PROCESSING' and (claimed_at is null or claimed_at < now() - (${ADMIT_CARD_STALE_MS}::int * interval '1 millisecond')))
      order by (priority = 'HIGH') desc, created_at asc
      limit 500
      for update skip locked
    )
    update examination.admit_card_jobs j
    set enqueued_at = now()
    from due where j.id = due.id
    returning j.id, j.priority
  `) as unknown as Array<{ id: string; priority: string }>;
  let published = 0;
  for (let i = 0; i < rows.length; i++) {
    const job = rows[i];
    try {
      const high = job.priority === "HIGH";
      await bus.publishJob(
        high ? QUEUES.admitCardHigh : QUEUES.admitCardBulk,
        { jobId: job.id },
        { messageId: job.id, priority: high ? "HIGH" : "BULK" },
      );
      published += 1;
    } catch (err) {
      // Release the lease on what we could not publish so the next tick retries.
      const remaining = rows.slice(i).map((r) => r.id);
      await pg()`
        update examination.admit_card_jobs set enqueued_at = null
        where id = any(${remaining}::uuid[]) and status = 'PENDING'
      `.catch(() => undefined);
      throw err;
    }
  }
  return published;
}

async function runLoop(label: string, everyMs: number, fn: () => Promise<void>): Promise<void> {
  let running = false;
  while (!stopping) {
    if (!running) {
      running = true;
      try {
        await fn();
      } catch (err) {
        logger.warn({ err, label }, "sweeper iteration failed");
      } finally {
        running = false;
      }
    }
    await sleep(everyMs);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function waitForDb(): Promise<void> {
  for (let attempt = 1; attempt <= 60; attempt++) {
    try {
      await pg()`select 1`;
      return;
    } catch (err) {
      logger.warn({ attempt, err: optionalMessage(err) }, "database not ready");
      await sleep(1_000);
    }
  }
  throw new Error("database unavailable");
}

async function main(): Promise<void> {
  await waitForDb();
  const bus = new Bus("workers");
  await bus.connect();

  const publishJob = (
    queue: string,
    payload: Record<string, unknown>,
    options?: { correlationId?: string; messageId?: string; priority?: "HIGH" | "BULK" },
  ) => bus.publishJob(queue, payload, options);

  // A dedicated worker can subscribe to one or more queue names. Unset selects
  // every job queue for the small local development stack.
  const selection = process.env.WORKER_QUEUES?.split(",").map((name) => name.trim()).filter(Boolean);
  const enabled = (queue: string) => !selection?.length || selection.includes(queue);
  const consume: Bus["consumeJobs"] = async (queue, handler, prefetch) => {
    if (enabled(queue)) await bus.consumeJobs(queue, handler, prefetch);
  };
  const maintenance = process.env.WORKER_MAINTENANCE !== "false";

  // --- Job consumers -------------------------------------------------------
  await consume(
    QUEUES.allocation,
    async ({ payload }) => {
      await handleAllocationJob(payload as unknown as AllocationJobPayload, async (jobId, priority) => {
        const high = priority === "HIGH";
        await bus.publishJob(
          high ? QUEUES.admitCardHigh : QUEUES.admitCardBulk,
          { jobId },
          { messageId: jobId, priority: high ? "HIGH" : "BULK" },
        );
      });
    },
    2,
  );

  await consume(
    QUEUES.admitCardHigh,
    async ({ payload }) => {
      await handleAdmitCardJob(payload as unknown as CardJobPayload);
    },
    5,
  );

  await consume(
    QUEUES.admitCardBulk,
    async ({ payload }) => {
      await handleAdmitCardJob(payload as unknown as CardJobPayload);
    },
    10,
  );

  await consume(
    QUEUES.scanIngest,
    async ({ payload }) => {
      await handleIngestJob(payload as unknown as IngestJobPayload, publishJob);
    },
    2,
  );

  await consume(
    QUEUES.scoring,
    async ({ payload }) => {
      await handleScoringJob(payload as unknown as ScoringJobPayload, publishJob);
    },
    2,
  );

  await consume(
    QUEUES.resultPublish,
    async ({ payload }) => {
      await handleResultPublishJob({
        revisionId: payload.revisionId as string | undefined,
        examId: (payload.examId as string | undefined) || DEFAULT_EXAM_ID,
        correlationId: payload.correlationId as string | undefined,
      });
    },
    5,
  );

  await consume(
    QUEUES.notification,
    async ({ payload }) => {
      await handleNotificationJob(payload as any);
    },
    10,
  );

  await consume(
    QUEUES.departmentWebhook,
    async ({ payload }) => {
      await handleDepartmentWebhookJob(payload as { deliveryId?: string });
    },
    5,
  );

  logger.info("job consumers registered");

  // --- Outbox relays -------------------------------------------------------
  if (maintenance) for (const table of OUTBOX_TABLES) {
    void relayPump(bus, table);
  }

  // --- Background sweepers -------------------------------------------------
  if (maintenance) void runLoop("admit-cards", 2_000, async () => {
    try {
      const published = await sweepAdmitCardJobs(bus);
      sweepState.admitCards.lastRunAt = new Date().toISOString();
      sweepState.admitCards.published += published;
      sweepState.admitCards.lastError = null;
    } catch (err) {
      sweepState.admitCards.lastRunAt = new Date().toISOString();
      sweepState.admitCards.lastError = optionalMessage(err);
      throw err;
    }
  });

  if (maintenance) void runLoop("notifications", 2_000, async () => {
    try {
      const unconfirmed = await sweepUnconfirmed();
      const webhooks = await sweepDepartmentDeliveries(bus);
      sweepState.notifications.lastRunAt = new Date().toISOString();
      sweepState.notifications.lastResult = {
        unconfirmed: unconfirmed.unconfirmed,
        fallbacks: unconfirmed.fallbacks,
        webhooks: webhooks.published,
      };
      sweepState.notifications.lastError = null;
    } catch (err) {
      sweepState.notifications.lastRunAt = new Date().toISOString();
      sweepState.notifications.lastError = optionalMessage(err);
      throw err;
    }
  });

  if (maintenance) void runLoop("result-due", 2_000, async () => {
    try {
      await handleResultPublishJob({ examId: env().EXAM_ID || DEFAULT_EXAM_ID });
      sweepState.resultDue.lastRunAt = new Date().toISOString();
      sweepState.resultDue.lastError = null;
    } catch (err) {
      sweepState.resultDue.lastRunAt = new Date().toISOString();
      sweepState.resultDue.lastError = optionalMessage(err);
      throw err;
    }
  });

  // --- Health endpoint -----------------------------------------------------
  const server = createServer((req, res) => {
    if (req.url === "/health" || req.url === "/") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          service: "workers",
          pid: process.pid,
          queues: selection || Object.values(QUEUES),
          maintenance,
          uptimeSec: Math.round(process.uptime()),
          outboxes: relayStats,
          sweepers: sweepState,
        }),
      );
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "NOT_FOUND" }));
  });
  server.listen(port, () => logger.info({ port }, "worker health server listening"));

  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    logger.info("workers shutting down");
    server.close();
    await bus.close().catch(() => undefined);
    await closeDb().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  logger.error({ err }, "workers failed to start");
  process.exit(1);
});
