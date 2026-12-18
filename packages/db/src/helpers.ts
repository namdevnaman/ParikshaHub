import { sql } from "drizzle-orm";
import type { EventEnvelope } from "@ph/core";
import { pg } from "./client";

export async function addOutbox(
  tx: any,
  table: any,
  event: EventEnvelope,
): Promise<void> {
  await tx.insert(table).values({
    eventId: event.id,
    type: event.type,
    version: event.version,
    payload: event,
    correlationId: event.correlationId,
  });
}

/**
 * Inserts the consumer/event pair in the same transaction as the handler.
 * A duplicate event finds the row already there and the handler is skipped.
 */
export async function claimProcessed(
  tx: any,
  table: any,
  consumer: string,
  eventId: string,
): Promise<boolean> {
  const rows = await tx
    .insert(table)
    .values({ consumer, eventId })
    .onConflictDoNothing()
    .returning({ id: table.id });
  return rows.length > 0;
}

export async function recordTrace(entry: {
  correlationId: string;
  service: string;
  kind: "HTTP" | "EVENT" | "JOB";
  name: string;
  status: "OK" | "FAILED" | "STARTED";
  meta?: Record<string, unknown>;
}): Promise<void> {
  try {
    await pg()`insert into platform.trace_events
      (correlation_id, service, kind, name, status, meta)
      values (${entry.correlationId}, ${entry.service}, ${entry.kind},
        ${entry.name}, ${entry.status}, ${JSON.stringify(entry.meta || {})}::jsonb)`;
  } catch {
    // Observability must never take the business path down.
  }
}

export async function getTrace(correlationId: string) {
  return pg()`select id, correlation_id, service, kind, name, status, at, meta
    from platform.trace_events where correlation_id = ${correlationId}
    order by at asc limit 500`;
}

export { sql };
