import Redis from "ioredis";
import { env } from "./env";

let client: Redis | null = null;

export function redis(): Redis {
  if (!client) {
    client = new Redis(env().REDIS_URL, {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
      lazyConnect: false,
    });
  }
  return client;
}

/** Fixed-window counter. Cheap, shared across workers, good enough for vendor pacing. */
export async function allowRate(
  key: string,
  limit: number,
  windowMs = 1000,
): Promise<{ allowed: boolean; retryAfterMs: number }> {
  const r = redis();
  const bucket = `${key}:${Math.floor(Date.now() / windowMs)}`;
  const count = await r.incr(bucket);
  if (count === 1) await r.pexpire(bucket, windowMs * 2);
  if (count <= limit) return { allowed: true, retryAfterMs: 0 };
  return { allowed: false, retryAfterMs: windowMs };
}

export const CLOCK_OFFSET_KEY = "platform:clock:offset_ms";

export async function getClockOffset(): Promise<number> {
  const value = await redis().get(CLOCK_OFFSET_KEY);
  return value ? Number(value) : 0;
}

export async function setClockOffset(ms: number): Promise<void> {
  await redis().set(CLOCK_OFFSET_KEY, String(ms));
}
