import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { createApp, env, getLogger, newId } from "@ph/core";

/**
 * SMS / WhatsApp vendor simulator.
 *
 * - Accepts a send idempotently by idempotencyKey (a retry never sends twice).
 * - Silently drops a deterministic share of traffic (SMS_DROP_RATE /
 *   WHATSAPP_DROP_RATE): the caller still gets 202 with a providerRef, but no
 *   delivery receipt is ever sent. That is how "silent" drops work in reality.
 * - Every other accepted message gets a DELIVERED receipt callback shortly
 *   after acceptance.
 */
const logger = getLogger("vendor-sim");
const port = Number(process.env.PORT || 4101);

type Channel = "SMS" | "WHATSAPP";

interface Message {
  providerRef: string;
  channel: Channel;
  to: string;
  idempotencyKey: string;
  dropped: boolean;
  delivered: boolean;
  acceptedAt: string;
  deliveredAt: string | null;
}

const messages = new Map<string, Message>();
const byIdem = new Map<string, string>();

function emptyStats() {
  return {
    received: 0,
    unique: 0,
    duplicates: 0,
    dropped: 0,
    delivered: 0,
  };
}
let stats: Record<Channel, ReturnType<typeof emptyStats>> = {
  SMS: emptyStats(),
  WHATSAPP: emptyStats(),
};

const sendSchema = z.object({
  to: z.string().min(4).max(32),
  message: z.string().min(1).max(2000),
  idempotencyKey: z.string().min(1).max(200),
});

let smsDropRate = env().SMS_DROP_RATE;
let whatsappDropRate = env().WHATSAPP_DROP_RATE;
function dropRateFor(channel: Channel): number {
  return channel === "SMS" ? smsDropRate : whatsappDropRate;
}

function shouldDrop(channel: Channel, idempotencyKey: string, to: string): boolean {
  const rate = dropRateFor(channel);
  if (!(rate > 0)) return false;
  const digest = createHash("sha256").update(`${channel}:${idempotencyKey}:${to}`).digest();
  const bucket = digest.readUInt32BE(0) / 0x1_0000_0000;
  return bucket < rate;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function deliverReceipt(providerRef: string, channel: Channel, to: string): Promise<void> {
  const payload = JSON.stringify({
    provider: channel === "SMS" ? "sms" : "whatsapp",
    providerRef,
    status: "DELIVERED",
    channel,
    to,
  });
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const res = await fetch(`${env().NOTIFICATION_URL}/api/notify/receipts`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vendor-sim-secret": env().VENDOR_SIM_SECRET,
        },
        body: payload,
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const msg = messages.get(providerRef);
        if (msg && !msg.delivered) {
          msg.delivered = true;
          msg.deliveredAt = new Date().toISOString();
          stats[channel].delivered += 1;
        }
        return;
      }
      logger.warn({ status: res.status, attempt, providerRef }, "receipt callback rejected");
    } catch (err) {
      logger.warn({ err, attempt, providerRef }, "receipt callback failed");
    }
    await sleep(150 * attempt);
  }
}

const app = createApp("vendor-sim");

function registerSend(channel: Channel) {
  app.post(`/sim/${channel === "SMS" ? "sms" : "whatsapp"}`, (req, res) => {
    const parsed = sendSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "BAD_REQUEST", issues: parsed.error.issues });
      return;
    }
    const body = parsed.data;
    const key = `${channel}:${body.idempotencyKey}`;
    stats[channel].received += 1;
    const existingRef = byIdem.get(key);
    if (existingRef) {
      const existing = messages.get(existingRef)!;
      stats[channel].duplicates += 1;
      res.status(202).json({
        providerRef: existing.providerRef,
        status: "ACCEPTED",
        duplicate: true,
      });
      return;
    }
    const providerRef = `${channel === "SMS" ? "sms" : "wa"}_${randomBytes(8).toString("hex")}`;
    const dropped = shouldDrop(channel, body.idempotencyKey, body.to);
    const message: Message = {
      providerRef,
      channel,
      to: body.to,
      idempotencyKey: body.idempotencyKey,
      dropped,
      delivered: false,
      acceptedAt: new Date().toISOString(),
      deliveredAt: null,
    };
    messages.set(providerRef, message);
    byIdem.set(key, providerRef);
    stats[channel].unique += 1;
    if (dropped) {
      stats[channel].dropped += 1;
      // Silent drop: caller sees a normal acceptance, no receipt follows.
      logger.debug({ providerRef, channel, key: body.idempotencyKey }, "simulated silent drop");
    } else {
      const delay = Math.max(0, env().VENDOR_RECEIPT_DELAY_MS);
      setTimeout(() => {
        void deliverReceipt(providerRef, channel, body.to);
      }, delay);
    }
    res.status(202).json({ providerRef, status: "ACCEPTED" });
  });
}

registerSend("SMS");
registerSend("WHATSAPP");

app.get("/sim/state", (_req, res) => {
  res.json({
    counts: stats,
    dropRates: { sms: smsDropRate, whatsapp: whatsappDropRate },
    messages: Array.from(messages.values()).slice(-100),
  });
});

app.post("/sim/config", (req,res)=>{
  if (env().DEMO_MODE !== "true") {res.status(403).json({error:"DEMO_ONLY"});return;}
  const parsed=z.object({smsDropRate:z.number().min(0).max(1).optional(),whatsappDropRate:z.number().min(0).max(1).optional()}).safeParse(req.body);
  if(!parsed.success){res.status(400).json({error:"BAD_REQUEST"});return;}
  smsDropRate=parsed.data.smsDropRate ?? smsDropRate;
  whatsappDropRate=parsed.data.whatsappDropRate ?? whatsappDropRate;
  res.json({smsDropRate,whatsappDropRate});
});
app.post("/sim/reset", (_req, res) => {
  messages.clear();
  byIdem.clear();
  stats = { SMS: emptyStats(), WHATSAPP: emptyStats() };
  res.json({ ok: true, resetId: newId() });
});

app.get("/sim/health", (_req, res) => res.json({ ok: true }));
app.get("/health", (_req, res) => res.json({ ok: true, service: "vendor-sim" }));

app.listen(port, () => {
  logger.info({ port }, "vendor simulator listening");
});
