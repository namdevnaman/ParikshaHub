import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

/**
 * Loads the nearest .env (cwd, then parent directories) when present. Real
 * environment variables always win, so containers can override any value.
 */
export function loadDotEnv(file?: string): void {
  let candidate = file ? resolve(file) : resolve(process.cwd(), ".env");
  if (!file && !existsSync(candidate)) {
    let dir = resolve(process.cwd(), "..");
    for (let depth = 0; depth < 5 && !existsSync(candidate); depth++) {
      candidate = resolve(dir, ".env");
      dir = resolve(dir, "..");
    }
  }
  if (existsSync(candidate)) process.loadEnvFile(candidate);
}

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  DEMO_MODE: z.string().default("true"),
  PUBLIC_ORIGIN: z.string().default("http://localhost:8080"),
  DATABASE_URL: z
    .string()
    .default("postgres://pariksha:pariksha@localhost:5432/pariksha"),
  RABBITMQ_URL: z.string().default("amqp://pariksha:pariksha@localhost:5672"),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  S3_ENDPOINT: z.string().default("http://localhost:9000"),
  S3_REGION: z.string().default("us-east-1"),
  S3_BUCKET: z.string().default("parikshahub"),
  S3_ACCESS_KEY: z.string().default("pariksha"),
  S3_SECRET_KEY: z.string().default("pariksha123"),
  AUTH_SECRET: z
    .string()
    .default("dev-only-change-me-please-32-characters-min"),
  SERVICE_TOKEN: z.string().default("dev-internal-service-token"),
  APPLICATION_URL: z.string().default("http://localhost:4001"),
  PAYMENT_URL: z.string().default("http://localhost:4002"),
  EXAMINATION_URL: z.string().default("http://localhost:4003"),
  ASSESSMENT_URL: z.string().default("http://localhost:4004"),
  RESULT_URL: z.string().default("http://localhost:4005"),
  NOTIFICATION_URL: z.string().default("http://localhost:4006"),
  PAYMENT_SIM_URL: z.string().default("http://localhost:4100"),
  VENDOR_SIM_URL: z.string().default("http://localhost:4101"),
  HUB_SIM_URL: z.string().default("http://localhost:4102"),
  DEPARTMENT_SIM_URL: z.string().default("http://localhost:4103"),
  WORKERS_URL: z.string().default("http://localhost:4110"),
  PAYMENT_SIM_SECRET: z.string().default("dev-payment-sim-secret"),
  VENDOR_SIM_SECRET: z.string().default("dev-vendor-sim-secret"),
  SMS_RATE_LIMIT: z.coerce.number().default(100),
  WHATSAPP_RATE_LIMIT: z.coerce.number().default(500),
  SMS_DROP_RATE: z.coerce.number().default(0.02),
  WHATSAPP_DROP_RATE: z.coerce.number().default(0),
  VENDOR_RECEIPT_DELAY_MS: z.coerce.number().default(25),
  NOTIFICATION_SMS_CONFIRM_MS: z.coerce.number().default(6000),
  WEBHOOK_BACKOFF_MS: z
    .string()
    .default("2000,10000,60000,600000,3600000,21600000,86400000"),
  WEBHOOK_BASE_SECRET: z.string().default("dev-webhook-base-secret"),
  SEED_CANDIDATES: z.coerce.number().default(120),
  EXAM_ID: z.string().default("11111111-1111-4111-8111-111111111111"),
});

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;

loadDotEnv();

export function env(): Env {
  if (!cached) {
    const parsed = schema.safeParse(process.env);
    if (!parsed.success) {
      throw new Error(`Invalid environment: ${parsed.error.message}`);
    }
    cached = parsed.data;
    if (cached.NODE_ENV === "production" && cached.AUTH_SECRET.includes("dev-only")) {
      // Fail closed rather than ship the demo secret.
      throw new Error("AUTH_SECRET must be set in production");
    }
  }
  return cached;
}

export function isDemo(): boolean {
  return env().DEMO_MODE === "true";
}
