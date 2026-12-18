import { z } from "zod";
import {
  createApp,
  getLogger,
  verifyWebhook,
  webhookSecretFor,
} from "@ph/core";

/**
 * Stand-in for the ~40 recruiting department webhook endpoints.
 *
 * Deliveries arrive signed (HMAC-SHA256 over "<timestamp>.<raw body>").
 * The simulator verifies the signature, deduplicates by delivery id (webhooks
 * are at-least-once), and can be told to answer 503 for selected departments
 * so retry/backoff can be exercised.
 */
const logger = getLogger("department-sim");
const port = Number(process.env.PORT || 4103);

interface InboxEntry {
  deliveryId: string;
  eventKey: string | null;
  revisionId: string | null;
  type: string | null;
  receivedAt: string;
  payload: any;
}

const inbox = new Map<string, InboxEntry[]>();
const seenDeliveries = new Set<string>();
const down = new Set<string>();
const stats = {
  received: 0,
  accepted: 0,
  duplicates: 0,
  rejected: 0,
  failedWhileDown: 0,
};

function isDown(code: string): boolean {
  return down.has(code) || down.has("*");
}

const app = createApp("department-sim");

app.post("/sim/hook/:code", (req, res) => {
  const code = String(req.params.code);
  stats.received += 1;
  if (isDown(code)) {
    stats.failedWhileDown += 1;
    res.status(503).json({ error: "DEPARTMENT_OFFLINE", code });
    return;
  }
  const timestamp = String(req.headers["x-pariksha-timestamp"] || "");
  const signatureHeader = String(req.headers["x-pariksha-signature"] || "");
  const signature = signatureHeader.replace(/^sha256=/, "");
  const bodyString = JSON.stringify(req.body ?? {});
  const valid =
    !!timestamp &&
    !!signature &&
    verifyWebhook(webhookSecretFor(code), bodyString, timestamp, signature);
  if (!valid) {
    stats.rejected += 1;
    res.status(401).json({ error: "INVALID_SIGNATURE", code });
    return;
  }
  const body = (req.body || {}) as any;
  const deliveryId = String(req.headers["x-pariksha-delivery-id"] || body.deliveryId || "");
  if (deliveryId && seenDeliveries.has(deliveryId)) {
    stats.duplicates += 1;
    res.status(200).json({ ok: true, duplicate: true, deliveryId });
    return;
  }
  if (deliveryId) seenDeliveries.add(deliveryId);
  const entry: InboxEntry = {
    deliveryId,
    eventKey: body.eventKey || null,
    revisionId: body.revisionId || null,
    type: body.type || body.data?.type || null,
    receivedAt: new Date().toISOString(),
    payload: body,
  };
  const list = inbox.get(code) || [];
  list.push(entry);
  inbox.set(code, list);
  stats.accepted += 1;
  res.status(200).json({ ok: true, deliveryId, received: list.length });
});

const downSchema = z.object({
  code: z.string().min(1).optional(),
  down: z.boolean(),
});

app.post("/sim/down", (req, res) => {
  const body = downSchema.parse(req.body || {});
  const code = body.code || "*";
  if (body.down) down.add(code);
  else down.delete(code);
  res.json({ ok: true, down: Array.from(down) });
});

app.get("/sim/state", (req, res) => {
  const code = req.query.code ? String(req.query.code) : null;
  const inboxCounts: Record<string, number> = {};
  for (const [key, list] of inbox) inboxCounts[key] = list.length;
  let selected: InboxEntry[] = [];
  if (code) selected = inbox.get(code) || [];
  res.json({
    stats,
    down: Array.from(down),
    inboxCounts,
    inbox: code
      ? selected
      : Object.fromEntries(Array.from(inbox.entries()).map(([key, list]) => [key, list.slice(-3)])),
  });
});

app.post("/sim/reset", (_req, res) => {
  inbox.clear();
  seenDeliveries.clear();
  down.clear();
  stats.received = 0;
  stats.accepted = 0;
  stats.duplicates = 0;
  stats.rejected = 0;
  stats.failedWhileDown = 0;
  res.json({ ok: true });
});

app.listen(port, () => {
  logger.info({ port }, "department webhook simulator listening");
});
