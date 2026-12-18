import { and, asc, eq, inArray, sql as dsql } from "drizzle-orm";
import {
  addOutbox,
  db,
  departmentDeliveries,
  departmentEndpoints,
  notificationOutbox,
  notifications,
  pg,
  receipts,
} from "@ph/db";
import {
  QUEUES,
  allowRate,
  env,
  getClockOffset,
  getLogger,
  makeEvent,
  newId,
  redis,
  serviceFetch,
  signWebhook,
} from "@ph/core";
import type { Bus } from "@ph/bus";
import { buildMessage, type TemplateData } from "./templates";

const logger = getLogger("notification:delivery");

export const SEND_BATCH = 25;
const DELIVERY_LEASE_MS = 60_000;

export interface NotificationJob {
  kind: "send" | "result.fanout" | "direct";
  correlationId?: string;
  // send
  channel?: "SMS" | "WHATSAPP";
  ids?: string[];
  // result.fanout
  eventKey?: string;
  revisionId?: string;
  revisionNo?: number;
  template?: string;
  reason?: string;
  examId?: string;
  // direct
  candidateId?: string;
  data?: TemplateData;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Message text & payload helpers
// ---------------------------------------------------------------------------

function smsPayload(input: {
  to: string;
  title: string;
  message: string;
  template: string;
  data: TemplateData;
  fallbackFor?: string;
}) {
  return { ...input };
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505";
}

/** Adds outbox rows that ask the relay to enqueue send jobs (one per batch). */
export async function queueSendRequested(
  tx: any,
  ids: string[],
  channel: "SMS" | "WHATSAPP",
  correlationId: string,
): Promise<void> {
  for (let i = 0; i < ids.length; i += SEND_BATCH) {
    const chunk = ids.slice(i, i + SEND_BATCH);
    if (!chunk.length) continue;
    await addOutbox(
      tx,
      notificationOutbox,
      makeEvent(
        "notification.deliver.requested",
        { channel, ids: chunk },
        { producer: "notification", correlationId },
      ),
    );
  }
}

/**
 * Creates the single WhatsApp fallback for an event that SMS could not
 * confirm. The unique (candidate, eventKey, channel) index makes it
 * impossible for the candidate to receive two WhatsApp copies.
 */
async function enqueueChannelFallback(
  tx: any,
  source: { candidateId: string; eventKey: string; payload: any; channel?: "SMS" | "WHATSAPP" },
  correlationId: string,
): Promise<string | null> {
  const payload = (source.payload || {}) as Record<string, any>;
  const channel = source.channel === "WHATSAPP" ? "SMS" : "WHATSAPP";
  if (!payload.to || !payload.message) return null;
  const [row] = await tx
    .insert(notifications)
    .values({
      candidateId: source.candidateId,
      eventKey: source.eventKey,
      channel,
      status: "PENDING",
      payload: smsPayload({
        to: payload.to,
        title: payload.title || "Update",
        message: payload.message,
        template: payload.template || "custom",
        data: payload.data || {},
        fallbackFor: source.channel || "SMS",
      }),
    })
    .onConflictDoNothing()
    .returning({ id: notifications.id });
  if (!row) return null;
  await queueSendRequested(tx, [row.id], channel, correlationId);
  return row.id as string;
}

// ---------------------------------------------------------------------------
// Vendor pacing + send
// ---------------------------------------------------------------------------

async function waitForVendorSlot(channel: "SMS" | "WHATSAPP"): Promise<void> {
  const limit = channel === "SMS" ? env().SMS_RATE_LIMIT : env().WHATSAPP_RATE_LIMIT;
  if (!Number.isFinite(limit) || limit <= 0) return;
  for (;;) {
    const { allowed } = await allowRate(`vendor:${channel.toLowerCase()}:rate`, limit, 1000);
    if (allowed) return;
    await sleep(1000 - (Date.now() % 1000) + 5);
  }
}

async function callVendor(
  channel: "SMS" | "WHATSAPP",
  notificationId: string,
  to: string,
  message: string,
): Promise<{ providerRef: string }> {
  const res = await fetch(`${env().VENDOR_SIM_URL}/sim/${channel === "SMS" ? "sms" : "whatsapp"}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-vendor-sim-secret": env().VENDOR_SIM_SECRET,
    },
    body: JSON.stringify({ to, message, idempotencyKey: notificationId }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`vendor ${channel} responded ${res.status}`);
  const body = (await res.json()) as { providerRef?: string };
  if (!body.providerRef) throw new Error(`vendor ${channel} returned no providerRef`);
  return { providerRef: body.providerRef };
}

async function sendOne(id: string): Promise<boolean> {
  const [n] = await db().select().from(notifications).where(eq(notifications.id, id)).limit(1);
  if (!n || n.status !== "PENDING") return false;
  const payload = (n.payload || {}) as { to?: string; message?: string };
  if (!payload.to || !payload.message) {
    await db()
      .update(notifications)
      .set({ status: "FAILED", lastError: "Notification has no destination or message" })
      .where(and(eq(notifications.id, id), eq(notifications.status, "PENDING")));
    return false;
  }
  // Wait for a slot in the vendor's per-second budget. The row stays PENDING
  // while we wait, so a crash before the send is simply retried by the broker.
  await waitForVendorSlot(n.channel);
  const { providerRef } = await callVendor(n.channel, n.id, payload.to, payload.message);
  await db()
    .update(notifications)
    .set({
      status: "SENT",
      attempts: dsql`${notifications.attempts} + 1`,
      providerRef,
      sentAt: new Date(),
      lastError: null,
    })
    .where(and(eq(notifications.id, id), eq(notifications.status, "PENDING")));
  await pg()`
    update notification.notifications n set status = 'DELIVERED', delivered_at = r.received_at, last_error = null
    from notification.receipts r where n.id = ${id}::uuid and n.provider_ref = r.provider_ref
      and r.status = 'DELIVERED' and n.status in ('SENT','UNCONFIRMED')
  `;
  return true;
}

export async function handleSendJob(job: NotificationJob): Promise<void> {
  const ids = job.ids || [];
  for (const id of ids) {
    await sendOne(id);
  }
}

// ---------------------------------------------------------------------------
// Fan-out: result publication / revision -> every candidate once per event
// ---------------------------------------------------------------------------

interface RecipientRow {
  candidateId: string;
  applicationId: string;
  name: string;
  phone: string | null;
  rank: number;
  normalisedScore: string;
  selected: boolean;
  shiftCode?: string | null;
}

export async function handleResultFanoutJob(job: NotificationJob): Promise<void> {
  if (!job.revisionId || !job.eventKey || !job.template) {
    throw new Error("result.fanout job is missing revisionId, eventKey or template");
  }
  const pageSize = 1000;
  const offsetKey = `notify:fanout:${job.eventKey}:offset`;
  let offset = Number(await redis().get(offsetKey).catch(() => null)) || 0;
  const correlationId = job.correlationId || newId();
  let insertedTotal = 0;
  let skippedNoPhone = 0;

  for (;;) {
    const res = await serviceFetch(
      env().RESULT_URL,
      `/api/result/internal/revisions/${job.revisionId}/recipients?limit=${pageSize}&offset=${offset}`,
      { correlationId },
    );
    if (!res.ok) {
      throw new Error(`result recipients request failed with ${res.status}`);
    }
    const body = (await res.json()) as { recipients?: RecipientRow[]; total?: number };
    const recipients = body.recipients || [];
    if (!recipients.length) break;

    const rows: Array<{
      candidateId: string;
      eventKey: string;
      channel: "SMS" | "WHATSAPP";
      status: "PENDING";
      payload: Record<string, unknown>;
    }> = [];
    for (const [idx, r] of recipients.entries()) {
      if (!r.phone) {
        skippedNoPhone += 1;
        continue;
      }
      const data: TemplateData = {
        name: r.name,
        rank: r.rank,
        normalisedScore: r.normalisedScore,
        selected: r.selected,
        revisionNo: job.revisionNo,
        reason: job.reason,
        shiftCode: r.shiftCode || null,
      };
      const { title, message } = buildMessage(job.template, data);
      rows.push({
        candidateId: r.candidateId,
        eventKey: job.eventKey,
        channel: (offset + idx) % 5 === 0 ? "SMS" : "WHATSAPP",
        status: "PENDING",
        payload: smsPayload({
          to: r.phone,
          title,
          message,
          template: job.template,
          data: { ...data, phone: undefined },
        }),
      });
    }

    if (rows.length) {
      await db().transaction(async (tx: any) => {
        const inserted = await tx
          .insert(notifications)
          .values(rows)
          .onConflictDoNothing()
          .returning({ id: notifications.id, channel: notifications.channel });
        insertedTotal += inserted.length;
        for (const channel of ["SMS", "WHATSAPP"] as const) {
          const ids = inserted.filter((row:any)=>row.channel === channel).map((row:any)=>row.id);
          if (ids.length) await queueSendRequested(tx, ids, channel, correlationId);
        }
      });
    }

    offset += recipients.length;
    await redis().set(offsetKey, String(offset), "EX", 7 * 24 * 3600).catch(() => undefined);
    logger.info(
      { eventKey: job.eventKey, offset, insertedTotal, page: recipients.length },
      "result notification page fanned out",
    );
    if (recipients.length < pageSize) break;
    if (typeof body.total === "number" && offset >= body.total) break;
  }

  if (skippedNoPhone > 0) {
    logger.warn({ eventKey: job.eventKey, skippedNoPhone }, "recipients without a phone number were skipped");
  }
}

// ---------------------------------------------------------------------------
// Direct notification (admit card events, ops messages)
// ---------------------------------------------------------------------------

interface CandidateLookup {
  candidateId: string;
  name?: string;
  phone?: string | null;
}

async function resolveCandidate(candidateId: string): Promise<CandidateLookup | null> {
  const cacheKey = `notify:candidate:${candidateId}`;
  try {
    const cached = await redis().get(cacheKey);
    if (cached) return JSON.parse(cached) as CandidateLookup;
  } catch {
    // cache is best effort
  }
  try {
    const res = await serviceFetch(
      env().APPLICATION_URL,
      `/api/app/internal/candidates/${candidateId}`,
    );
    if (!res.ok) return null;
    const body = (await res.json()) as CandidateLookup;
    await redis().set(cacheKey, JSON.stringify(body), "EX", 3600).catch(() => undefined);
    return body;
  } catch (err) {
    logger.warn({ err, candidateId }, "candidate lookup failed");
    return null;
  }
}

export async function enqueueDirectNotification(input: {
  candidateId: string;
  eventKey: string;
  template?: string;
  data?: TemplateData;
  correlationId?: string;
}): Promise<{ queued: boolean; notificationId: string | null; reason?: string }> {
  const correlationId = input.correlationId || newId();
  const lookup = await resolveCandidate(input.candidateId);
  const data: TemplateData = { ...(input.data || {}) };
  if (lookup?.name && !data.name) data.name = lookup.name;
  const phone = (input.data?.phone as string | undefined) || lookup?.phone || null;
  if (!phone) {
    logger.warn({ candidateId: input.candidateId, eventKey: input.eventKey }, "candidate has no phone number");
    return { queued: false, notificationId: null, reason: "NO_PHONE" };
  }
  const template = input.template || "custom";
  const { title, message } = buildMessage(template, data);
  const notificationId = await db().transaction(async (tx: any) => {
    const [row] = await tx
      .insert(notifications)
      .values({
        candidateId: input.candidateId,
        eventKey: input.eventKey,
        channel: "SMS",
        status: "PENDING",
        payload: smsPayload({
          to: phone,
          title,
          message,
          template,
          data: { ...data, phone: undefined },
        }),
      })
      .onConflictDoNothing()
      .returning({ id: notifications.id });
    if (!row) return null;
    await queueSendRequested(tx, [row.id], "SMS", correlationId);
    return row.id as string;
  });
  return {
    queued: !!notificationId,
    notificationId,
    reason: notificationId ? undefined : "ALREADY_NOTIFIED",
  };
}

export async function handleDirectJob(job: NotificationJob): Promise<void> {
  if (!job.candidateId || !job.eventKey) {
    throw new Error("direct notification job is missing candidateId or eventKey");
  }
  await enqueueDirectNotification({
    candidateId: job.candidateId,
    eventKey: job.eventKey,
    template: job.template,
    data: job.data,
    correlationId: job.correlationId,
  });
}

// ---------------------------------------------------------------------------
// Delivery receipts from the vendor simulator
// ---------------------------------------------------------------------------

export interface ReceiptInput {
  provider: string;
  providerRef: string;
  status: string;
  channel?: string;
  error?: string;
}

export async function recordReceipt(input: ReceiptInput): Promise<{
  duplicate: boolean;
  updated: number;
  fallbacks: number;
}> {
  const provider = String(input.provider || "").toLowerCase();
  const status = String(input.status || "").toUpperCase();
  if (!provider || !input.providerRef || !["DELIVERED", "FAILED"].includes(status)) {
    throw new Error("Receipt needs provider, providerRef and status DELIVERED or FAILED");
  }
  const inserted = await db()
    .insert(receipts)
    .values({
      provider,
      providerRef: input.providerRef,
      status,
      payload: { ...input },
    })
    .onConflictDoNothing()
    .returning({ id: receipts.id });
  if (!inserted.length) return { duplicate: true, updated: 0, fallbacks: 0 };

  const now = new Date();
  if (status === "DELIVERED") {
    const updated = await db()
      .update(notifications)
      .set({ status: "DELIVERED", deliveredAt: now, lastError: null })
      .where(
        and(
          eq(notifications.providerRef, input.providerRef),
          inArray(notifications.status, ["SENT", "UNCONFIRMED"]),
        ),
      )
      .returning({ id: notifications.id });
    return { duplicate: false, updated: updated.length, fallbacks: 0 };
  }

  const failed = await db()
    .update(notifications)
    .set({ status: "FAILED", lastError: input.error || "Vendor reported a delivery failure" })
    .where(
      and(eq(notifications.providerRef, input.providerRef), eq(notifications.status, "SENT")),
    )
    .returning();
  let fallbacks = 0;
  if (failed.length) {
    await db().transaction(async (tx: any) => {
      for (const n of failed) {
        const id = await enqueueChannelFallback(tx, n as any, newId());
        if (id) fallbacks += 1;
      }
    });
  }
  return { duplicate: false, updated: failed.length, fallbacks };
}

// ---------------------------------------------------------------------------
// Sweeper: SMS that never got a receipt within the confirmation window
// ---------------------------------------------------------------------------

export async function sweepUnconfirmed(): Promise<{ unconfirmed: number; fallbacks: number }> {
  const timeoutMs = env().NOTIFICATION_SMS_CONFIRM_MS;
  const stale = await pg()`
    update notification.notifications n set status = 'UNCONFIRMED',
        last_error = 'no delivery receipt within confirmation window'
    where status = 'SENT' and sent_at is not null
      and sent_at < now() - ((case when channel = 'SMS' then ${timeoutMs}::int else greatest(${timeoutMs}::int * 4, 30000) end) * interval '1 millisecond')
      and not exists (select 1 from notification.receipts r where r.provider_ref=n.provider_ref and r.status='DELIVERED')
    returning id
  `;
  await pg()`
    update notification.notifications n set status='DELIVERED', delivered_at=r.received_at, last_error=null
    from notification.receipts r where r.provider_ref=n.provider_ref and r.status='DELIVERED' and n.status in ('SENT','UNCONFIRMED')
  `;
  const missing = await pg()`
    select n.candidate_id,n.event_key,n.payload,n.channel from notification.notifications n
    where n.status in ('FAILED','UNCONFIRMED') and not exists (
      select 1 from notification.notifications f where f.candidate_id=n.candidate_id and f.event_key=n.event_key and f.channel<>n.channel
    )
    order by n.created_at limit 1000
  `;
  let fallbacks=0;
  await db().transaction(async(tx:any)=>{
    for(const n of missing){
      const id=await enqueueChannelFallback(tx,{candidateId:n.candidate_id,eventKey:n.event_key,payload:n.payload,channel:n.channel},newId());
      if(id)fallbacks++;
    }
  });
  return { unconfirmed: stale.length, fallbacks };
}

// ---------------------------------------------------------------------------
// Department webhooks: signed, persisted, retried with exponential backoff
// ---------------------------------------------------------------------------

async function effectiveNowMs(): Promise<number> {
  return Date.now() + (await getClockOffset());
}

export function departmentBackoffs(): number[] {
  const parsed = env()
    .WEBHOOK_BACKOFF_MS.split(",")
    .map((part) => Number(part.trim()))
    .filter((n) => Number.isFinite(n) && n >= 0);
  return parsed.length
    ? parsed
    : [2_000, 10_000, 60_000, 600_000, 3_600_000, 21_600_000, 86_400_000];
}

export async function handleDepartmentDeliveryJob(payload: {
  deliveryId?: string;
}): Promise<void> {
  const deliveryId = payload?.deliveryId;
  if (!deliveryId) return;
  const nowMs = await effectiveNowMs();

  // Atomic lease: only one worker can hold a delivery at a time. If the worker
  // dies, the lease expires and the sweeper hands the delivery to another one.
  const claimed = (await pg()`
    update notification.department_deliveries
    set status = 'SENT',
        attempts = attempts + 1,
        next_attempt_at = ${new Date(nowMs + DELIVERY_LEASE_MS).toISOString()}::timestamptz
    where id = ${deliveryId}::uuid
      and status in ('PENDING', 'FAILED', 'SENT')
      and next_attempt_at <= ${new Date(nowMs).toISOString()}::timestamptz
    returning *
  `) as unknown as Array<any>;
  const delivery = claimed[0];
  if (!delivery) return;

  const attempts = Number(delivery.attempts);
  const backoffs = departmentBackoffs();
  const markFailed = async (error: string): Promise<void> => {
    const dead = attempts > backoffs.length;
    const delay = backoffs[Math.min(attempts - 1, backoffs.length - 1)] ?? 2_000;
    await db()
      .update(departmentDeliveries)
      .set({
        status: dead ? "DEAD" : "FAILED",
        lastError: error.slice(0, 500),
        nextAttemptAt: new Date(nowMs + delay),
      })
      .where(eq(departmentDeliveries.id, delivery.id));
    logger.warn(
      { deliveryId, attempts, dead, nextDelayMs: delay, error },
      dead ? "department webhook exhausted retries" : "department webhook failed; will retry",
    );
  };

  const endpointRows = (await pg()`
    select id, name, url, secret, active from notification.department_endpoints
    where department_id = ${delivery.department_id}::uuid limit 1
  `) as unknown as Array<any>;
  const endpoint = endpointRows[0];
  if (!endpoint || !endpoint.active) {
    await markFailed("No active webhook endpoint is configured for this department");
    return;
  }

  const body = JSON.stringify({
    deliveryId: delivery.id,
    eventKey: delivery.event_key,
    revisionId: delivery.revision_id,
    departmentId: delivery.department_id,
    type: delivery.payload?.type || null,
    data: delivery.payload,
  });
  const timestamp = String(nowMs);
  const signature = signWebhook(endpoint.secret, body, timestamp);
  try {
    const res = await fetch(endpoint.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-pariksha-delivery-id": delivery.id,
        "x-pariksha-event": "department.result",
        "x-pariksha-timestamp": timestamp,
        "x-pariksha-signature": `sha256=${signature}`,
      },
      body,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      await markFailed(`Department endpoint responded ${res.status}`);
      return;
    }
    await db()
      .update(departmentDeliveries)
      .set({ status: "DELIVERED", deliveredAt: new Date(nowMs), lastError: null })
      .where(eq(departmentDeliveries.id, delivery.id));
    logger.info({ deliveryId, departmentId: delivery.department_id, attempts }, "department webhook delivered");
  } catch (err) {
    await markFailed(err instanceof Error ? err.message : String(err));
  }
}

export async function sweepDepartmentDeliveries(
  publisher: Pick<Bus, "publishJob">,
): Promise<{ due: number; published: number }> {
  const nowMs = await effectiveNowMs();
  const due = (await pg()`
    select id, attempts from notification.department_deliveries
    where status in ('PENDING', 'FAILED', 'SENT')
      and next_attempt_at <= ${new Date(nowMs).toISOString()}::timestamptz
    order by next_attempt_at asc
    limit 100
  `) as unknown as Array<{ id: string; attempts: number }>;
  let published = 0;
  for (const d of due) {
    try {
      await publisher.publishJob(
        QUEUES.departmentWebhook,
        { kind: "deliver", deliveryId: d.id },
        { messageId: `dept-webhook:${d.id}:${d.attempts}` },
      );
      published += 1;
    } catch (err) {
      logger.warn({ err, deliveryId: d.id }, "could not enqueue department webhook delivery");
      break;
    }
  }
  return { due: due.length, published };
}

export interface DepartmentRequestedPayload {
  departmentId: string;
  eventKey: string;
  revisionId?: string | null;
  [key: string]: unknown;
}

/** Persists a department webhook delivery exactly once per (department, eventKey). */
export async function createDepartmentDelivery(
  tx: any,
  payload: DepartmentRequestedPayload,
): Promise<{ id: string; inserted: boolean } | null> {
  if (!payload.departmentId || !payload.eventKey) return null;
  const inserted = await tx
    .insert(departmentDeliveries)
    .values({
      departmentId: payload.departmentId,
      eventKey: payload.eventKey,
      revisionId: payload.revisionId || null,
      status: "PENDING",
      nextAttemptAt: new Date(),
      payload,
    })
    .onConflictDoNothing()
    .returning({ id: departmentDeliveries.id });
  if (inserted[0]) return { id: inserted[0].id as string, inserted: true };
  // Duplicate event: reuse the existing delivery; the sweeper will retry it if due.
  const existing = await pg()`
    select id from notification.department_deliveries
    where department_id = ${payload.departmentId}::uuid and event_key = ${payload.eventKey}
  `;
  return existing[0] ? { id: existing[0].id as string, inserted: false } : null;
}

export async function enqueueDirectFromOutbox(
  tx: any,
  input: { candidateId: string; eventKey: string; template?: string; data?: TemplateData; correlationId: string },
): Promise<void> {
  await addOutbox(
    tx,
    notificationOutbox,
    makeEvent(
      "notification.requested",
      {
        kind: "direct",
        candidateId: input.candidateId,
        eventKey: input.eventKey,
        template: input.template || "custom",
        data: input.data || {},
      },
      { producer: "notification", correlationId: input.correlationId },
    ),
  );
}

export { departmentEndpoints, eq, asc, isUniqueViolation };
