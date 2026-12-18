import { Router, type NextFunction, type Request, type Response } from "express";
import { and, desc, eq, inArray, sql as dsql } from "drizzle-orm";
import { z } from "zod";
import {
  db,
  departmentDeliveries,
  departmentEndpoints,
  notificationOutbox,
  notifications,
  pg,
  receipts,
} from "@ph/db";
import {
  ApiError,
  QUEUES,
  STAFF_ROLES,
  asyncHandler,
  badRequest,
  conflict,
  env,
  getClockOffset,
  notFound,
  pageParams,
  requireRole,
  requireService,
  webhookSecretFor,
} from "@ph/core";
import type { Bus } from "@ph/bus";
import {
  departmentBackoffs,
  enqueueDirectFromOutbox,
  enqueueDirectNotification,
  recordReceipt,
  sweepDepartmentDeliveries,
  sweepUnconfirmed,
} from "./lib/delivery";
import { makeEvent, newId } from "@ph/core";
import { addOutbox } from "@ph/db";

const notifySchema = z.object({
  candidateId: z.string().uuid(),
  eventKey: z.string().min(1).max(200),
  template: z.string().max(80).optional().default("custom"),
  data: z.record(z.string(), z.unknown()).optional().default({}),
  correlationId: z.string().optional(),
});

const endpointSchema = z.object({
  code: z.string().min(1).max(40),
  name: z.string().min(1).max(200),
  url: z.string().url(),
  secret: z.string().min(8).max(200).optional(),
  active: z.boolean().optional().default(true),
});

const receiptSchema = z.object({
  provider: z.string(),
  providerRef: z.string(),
  status: z.string(),
  channel: z.string().optional(),
  error: z.string().optional(),
});

function requireVendorOrService(req: Request, res: Response, next: NextFunction): void {
  const vendor = req.headers["x-vendor-sim-secret"];
  const service = req.headers["x-service-token"];
  if (vendor === env().VENDOR_SIM_SECRET || service === env().SERVICE_TOKEN) {
    next();
    return;
  }
  res.status(401).json({ error: "UNAUTHENTICATED", message: "Vendor or service credentials required" });
}

function mapNotification(n: any) {
  const payload = (n.payload || {}) as Record<string, any>;
  const data = (payload.data || {}) as Record<string, any>;
  return {
    id: n.id,
    candidateId: n.candidateId ?? n.candidate_id,
    candidateName: data.name || null,
    eventKey: n.eventKey ?? n.event_key,
    channel: n.channel,
    status: n.status,
    attempts: Number(n.attempts),
    providerRef: n.providerRef ?? n.provider_ref ?? null,
    template: payload.template || null,
    title: payload.title || null,
    message: payload.message || null,
    fallbackFor: payload.fallbackFor || null,
    to: payload.to || null,
    lastError: n.lastError ?? n.last_error ?? null,
    createdAt: n.createdAt ?? n.created_at,
    sentAt: n.sentAt ?? n.sent_at,
    deliveredAt: n.deliveredAt ?? n.delivered_at,
  };
}

function mapDelivery(d: any) {
  const payload = (d.payload || {}) as Record<string, any>;
  return {
    id: d.id,
    departmentId: d.department_id,
    departmentName: payload.departmentName || payload.departmentCode || null,
    departmentCode: payload.departmentCode || null,
    eventKey: d.event_key,
    revisionId: d.revision_id,
    revisionNo: payload.revisionNo ?? null,
    type: payload.type || null,
    reason: payload.reason || null,
    status: d.status,
    attempts: Number(d.attempts),
    nextAttemptAt: d.next_attempt_at,
    lastError: d.last_error,
    selectedCount: payload.selectedCount ?? null,
    endpointUrl: d.endpoint_url ?? null,
    endpointName: d.endpoint_name ?? null,
    createdAt: d.created_at,
    deliveredAt: d.delivered_at,
  };
}

export function createRouter(bus: Bus): Router {
  const router: Router = Router();

  // -------------------------------------------------------------------------
  // Vendor receipts
  // -------------------------------------------------------------------------

  router.post(
    "/api/notify/receipts",
    requireVendorOrService,
    asyncHandler(async (req, res) => {
      const body = receiptSchema.parse(req.body || {});
      const result = await recordReceipt(body);
      res.json({ ok: true, ...result });
    }),
  );

  // -------------------------------------------------------------------------
  // Candidate
  // -------------------------------------------------------------------------

  router.get(
    "/api/notify/me",
    asyncHandler(async (req, res) => {
      const auth = req.auth;
      if (!auth || auth.role !== "CANDIDATE" || !auth.candidateId) {
        throw new ApiError(403, "FORBIDDEN", "Candidate sign-in required");
      }
      const { limit, offset } = pageParams(req, 20, 100);
      const rows = await db()
        .select()
        .from(notifications)
        .where(eq(notifications.candidateId, auth.candidateId))
        .orderBy(desc(notifications.createdAt))
        .limit(limit)
        .offset(offset);
      const [{ n }] = (await pg()`
        select count(*)::int as n from notification.notifications
        where candidate_id = ${auth.candidateId}::uuid
      `) as unknown as Array<{ n: number }>;
      res.json({
        notifications: rows.map((r: any) => {
          const payload = (r.payload || {}) as Record<string, any>;
          return {
            id: r.id,
            eventKey: r.eventKey,
            channel: r.channel,
            status: r.status,
            title: payload.title || "Update",
            message: payload.message || "",
            createdAt: r.createdAt,
            sentAt: r.sentAt,
            deliveredAt: r.deliveredAt,
          };
        }),
        total: n,
        limit,
        offset,
      });
    }),
  );

  // -------------------------------------------------------------------------
  // Internal (service-to-service)
  // -------------------------------------------------------------------------

  router.post(
    "/api/notify/internal/notify",
    requireService,
    asyncHandler(async (req, res) => {
      const body = notifySchema.parse(req.body || {});
      const correlationId = body.correlationId || req.correlationId || newId();
      await db().transaction(async (tx: any) => {
        await enqueueDirectFromOutbox(tx, {
          candidateId: body.candidateId,
          eventKey: body.eventKey,
          template: body.template,
          data: body.data,
          correlationId,
        });
      });
      res.status(202).json({ accepted: true, candidateId: body.candidateId, eventKey: body.eventKey });
    }),
  );

  router.get(
    "/api/notify/internal/stats",
    requireService,
    asyncHandler(async (req, res) => {
      const eventKey = String(req.query.eventKey || "");
      if (!eventKey) throw badRequest("eventKey is required");
      const rows = (await pg()`
        select channel, status, count(*)::int as n
        from notification.notifications
        where event_key = ${eventKey}
        group by channel, status
      `) as unknown as Array<{ channel: string; status: string; n: number }>;
      const [coverage] = (await pg()`
        select count(distinct candidate_id)::int as candidates,
          count(distinct candidate_id) filter (where status in ('SENT', 'DELIVERED'))::int as reached,
          count(distinct candidate_id) filter (where status = 'DELIVERED')::int as confirmed
        from notification.notifications where event_key = ${eventKey}
      `) as unknown as Array<{ candidates: number; reached: number; confirmed: number }>;
      const counts: Record<string, number> = {};
      for (const r of rows) counts[`${r.channel}:${r.status}`] = r.n;
      res.json({
        eventKey,
        counts,
        candidates: coverage?.candidates ?? 0,
        reached: coverage?.reached ?? 0,
        confirmed: coverage?.confirmed ?? 0,
      });
    }),
  );

  router.post(
    "/api/notify/internal/deliveries",
    requireService,
    asyncHandler(async (req, res) => {
      // Lets seed/tests register a department delivery directly through the outbox.
      const payload = req.body as Record<string, any>;
      if (!payload?.departmentId || !payload?.eventKey) {
        throw badRequest("departmentId and eventKey are required");
      }
      const correlationId = payload.correlationId || req.correlationId || newId();
      await db().transaction(async (tx: any) => {
        await addOutbox(
          tx,
          notificationOutbox,
          makeEvent("department.notification.requested", payload, {
            producer: "result",
            correlationId,
          }),
        );
      });
      res.status(202).json({ accepted: true, eventKey: payload.eventKey });
    }),
  );

  // -------------------------------------------------------------------------
  // Admin / operations
  // -------------------------------------------------------------------------

  router.post(
    "/api/notify/admin/notify",
    requireRole("EXAM_ADMIN", "RESULT_ADMIN", "HELPDESK"),
    asyncHandler(async (req, res) => {
      const body = notifySchema.parse(req.body || {});
      const result = await enqueueDirectNotification({
        candidateId: body.candidateId,
        eventKey: body.eventKey,
        template: body.template,
        data: body.data,
        correlationId: body.correlationId || req.correlationId,
      });
      res.status(result.queued ? 202 : 200).json(result);
    }),
  );

  router.get(
    "/api/notify/admin/overview",
    requireRole(...STAFF_ROLES),
    asyncHandler(async (_req, res) => {
      const byChannelStatus = (await pg()`
        select channel, status, count(*)::int as n
        from notification.notifications group by channel, status
        order by channel, status
      `) as unknown as Array<{ channel: string; status: string; n: number }>;
      const byEventKey = (await pg()`
        select event_key, count(*)::int as n,
          count(*) filter (where channel = 'SMS')::int as sms,
          count(*) filter (where channel = 'WHATSAPP')::int as whatsapp,
          count(*) filter (where status = 'DELIVERED')::int as delivered
        from notification.notifications group by event_key
        order by n desc limit 12
      `) as unknown as Array<any>;
      const [coverage] = (await pg()`
        select count(distinct candidate_id)::int as candidates,
          count(distinct candidate_id) filter (where status = 'DELIVERED')::int as reached,
          count(distinct candidate_id) filter (where channel = 'WHATSAPP' and status = 'DELIVERED')::int as via_whatsapp
        from notification.notifications
      `) as unknown as Array<{ candidates: number; reached: number; via_whatsapp: number }>;
      const [receiptCounts] = (await pg()`
        select count(*)::int as total,
          count(*) filter (where status = 'DELIVERED')::int as delivered,
          count(*) filter (where status = 'FAILED')::int as failed
        from notification.receipts
      `) as unknown as Array<{ total: number; delivered: number; failed: number }>;
      const deliveryStatus = (await pg()`
        select status, count(*)::int as n
        from notification.department_deliveries group by status order by status
      `) as unknown as Array<{ status: string; n: number }>;
      const recentNotifications = (await pg()`
        select * from notification.notifications order by created_at desc limit 15
      `) as unknown as Array<any>;
      const recentDeliveries = (await pg()`
        select d.*, e.url as endpoint_url, e.name as endpoint_name
        from notification.department_deliveries d
        left join notification.department_endpoints e on e.department_id = d.department_id
        order by d.created_at desc limit 12
      `) as unknown as Array<any>;
      const [endpointCount] = (await pg()`
        select count(*)::int as n from notification.department_endpoints where active
      `) as unknown as Array<{ n: number }>;

      const counts: Record<string, number> = {};
      let total = 0;
      for (const r of byChannelStatus) {
        counts[`${r.channel}:${r.status}`] = r.n;
        total += r.n;
      }
      const offsetMs = await getClockOffset();
      res.json({
        config: {
          smsRateLimit: env().SMS_RATE_LIMIT,
          whatsappRateLimit: env().WHATSAPP_RATE_LIMIT,
          smsDropRate: env().SMS_DROP_RATE,
          whatsappDropRate: env().WHATSAPP_DROP_RATE,
          smsConfirmMs: env().NOTIFICATION_SMS_CONFIRM_MS,
          webhookBackoffsMs: departmentBackoffs(),
        },
        clock: { offsetMs, effectiveNow: new Date(Date.now() + offsetMs).toISOString() },
        notifications: {
          total,
          counts,
          byChannelStatus,
          byEventKey: byEventKey.map((r: any) => ({
            eventKey: r.event_key,
            total: r.n,
            sms: r.sms,
            whatsapp: r.whatsapp,
            delivered: r.delivered,
          })),
          candidates: coverage?.candidates ?? 0,
          reachedCandidates: coverage?.reached ?? 0,
          reachedViaWhatsApp: coverage?.via_whatsapp ?? 0,
        },
        receipts: {
          total: receiptCounts?.total ?? 0,
          delivered: receiptCounts?.delivered ?? 0,
          failed: receiptCounts?.failed ?? 0,
        },
        deliveries: {
          byStatus: deliveryStatus.map((r: any) => ({ status: r.status, count: r.n })),
          total: deliveryStatus.reduce((acc: number, r: any) => acc + r.n, 0),
          activeEndpoints: endpointCount?.n ?? 0,
        },
        recentNotifications: recentNotifications.map(mapNotification),
        recentDeliveries: recentDeliveries.map(mapDelivery),
      });
    }),
  );

  router.get(
    "/api/notify/admin/notifications",
    requireRole(...STAFF_ROLES),
    asyncHandler(async (req, res) => {
      const { limit, offset } = pageParams(req, 50, 500);
      const conditions: any[] = [];
      if (req.query.status) conditions.push(eq(notifications.status, String(req.query.status) as any));
      if (req.query.channel) conditions.push(eq(notifications.channel, String(req.query.channel) as any));
      if (req.query.eventKey) conditions.push(eq(notifications.eventKey, String(req.query.eventKey)));
      if (req.query.candidateId) conditions.push(eq(notifications.candidateId, String(req.query.candidateId)));
      if (req.query.channel === "WHATSAPP" && req.query.fallback === "true") {
        conditions.push(dsql`${notifications.payload}->>'fallbackFor' = 'SMS'`);
      }
      const where = conditions.length ? and(...conditions) : undefined;
      const rows = await db()
        .select()
        .from(notifications)
        .where(where)
        .orderBy(desc(notifications.createdAt))
        .limit(limit)
        .offset(offset);
      const [count] = await db()
        .select({ n: dsql<number>`count(*)::int` })
        .from(notifications)
        .where(where);
      res.json({
        notifications: rows.map(mapNotification),
        total: count?.n ?? 0,
        limit,
        offset,
      });
    }),
  );

  router.get(
    "/api/notify/admin/deliveries",
    requireRole(...STAFF_ROLES),
    asyncHandler(async (req, res) => {
      const { limit, offset } = pageParams(req, 50, 500);
      const status = req.query.status ? String(req.query.status) : null;
      const rows = (await pg()`
        select d.*, e.url as endpoint_url, e.name as endpoint_name
        from notification.department_deliveries d
        left join notification.department_endpoints e on e.department_id = d.department_id
        where (${status}::text is null or d.status::text = ${status}::text)
        order by d.created_at desc
        limit ${limit} offset ${offset}
      `) as unknown as Array<any>;
      const [count] = (await pg()`
        select count(*)::int as n from notification.department_deliveries d
        where (${status}::text is null or d.status::text = ${status}::text)
      `) as unknown as Array<{ n: number }>;
      res.json({ deliveries: rows.map(mapDelivery), total: count?.n ?? 0, limit, offset });
    }),
  );

  router.post(
    "/api/notify/admin/deliveries/:id/retry",
    requireRole("RESULT_ADMIN", "EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const offset = await getClockOffset();
      const now = new Date(Date.now() + offset);
      const [updated] = (await pg()`
        update notification.department_deliveries
        set status = 'PENDING', next_attempt_at = ${now.toISOString()}::timestamptz, last_error = null
        where id = ${req.params.id}::uuid and status in ('FAILED', 'DEAD')
        returning id, department_id, event_key, attempts, next_attempt_at, last_error, revision_id, payload, status, created_at, delivered_at
      `) as unknown as Array<any>;
      if (!updated) {
        const [existing] = (await pg()`
          select status from notification.department_deliveries where id = ${req.params.id}::uuid
        `) as unknown as Array<{ status: string }>;
        if (!existing) throw notFound("Delivery not found");
        throw conflict(`Delivery is ${existing.status}; only FAILED or DEAD deliveries can be retried`);
      }
      await bus.publishJob(
        QUEUES.departmentWebhook,
        { kind: "deliver", deliveryId: updated.id },
        { correlationId: req.correlationId, messageId: `dept-webhook:${updated.id}:manual` },
      );
      res.json({ delivery: mapDelivery(updated) });
    }),
  );

  router.post(
    "/api/notify/admin/sweep",
    requireRole("RESULT_ADMIN", "EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const unconfirmed = await sweepUnconfirmed();
      const webhooks = await sweepDepartmentDeliveries(bus);
      res.json({ unconfirmed, webhooks, correlationId: req.correlationId });
    }),
  );

  router.get(
    "/api/notify/admin/endpoints",
    requireRole(...STAFF_ROLES),
    asyncHandler(async (_req, res) => {
      const rows = await db()
        .select()
        .from(departmentEndpoints)
        .orderBy(desc(departmentEndpoints.createdAt));
      res.json({
        endpoints: rows.map((e: any) => ({
          id: e.id,
          departmentId: e.departmentId,
          name: e.name,
          url: e.url,
          active: e.active,
          createdAt: e.createdAt,
        })),
      });
    }),
  );

  router.put(
    "/api/notify/admin/endpoints/:departmentId",
    requireRole("RESULT_ADMIN", "EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const departmentId = z.string().uuid().parse(req.params.departmentId);
      const body = endpointSchema.parse(req.body || {});
      const secret = body.secret || webhookSecretFor(body.code);
      const [row] = await db()
        .insert(departmentEndpoints)
        .values({
          departmentId,
          name: body.name,
          url: body.url,
          secret,
          active: body.active,
        })
        .onConflictDoUpdate({
          target: departmentEndpoints.departmentId,
          set: { name: body.name, url: body.url, secret, active: body.active },
        })
        .returning();
      res.json({
        endpoint: {
          id: row.id,
          departmentId: row.departmentId,
          name: row.name,
          url: row.url,
          active: row.active,
          createdAt: row.createdAt,
        },
      });
    }),
  );

  return router;
}

export { inArray };
