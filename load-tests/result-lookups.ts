import { env } from "@ph/core";
import { performance } from "node:perf_hooks";
const base = env().PUBLIC_ORIGIN;
async function run() {
  const login = await fetch(base + "/api/app/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: process.env.LOAD_EMAIL || "cand001@pariksha.local",
      password: "Pariksha@2026",
    }),
  });
  if (!login.ok) throw new Error("Seed a candidate before load testing");
  const { token } = (await login.json()) as { token: string };
  const headers = { authorization: "Bearer " + token };
  for (const concurrency of (process.env.LOAD_CONCURRENCY || "5,20,50")
    .split(",")
    .map(Number)) {
    const latencies: number[] = [];
    let errors = 0,
      published = 0;
    const start = performance.now(),
      end = start + Number(process.env.LOAD_DURATION_MS || 5000);
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (performance.now() < end) {
          const then = performance.now();
          try {
            const response = await fetch(base + "/api/result/me", { headers });
            const body = (await response.json()) as { published?: boolean };
            if (!response.ok) errors++;
            else if (body.published) published++;
          } catch {
            errors++;
          }
          latencies.push(performance.now() - then);
        }
      }),
    );
    latencies.sort((a, b) => a - b);
    const quantile = (p: number) =>
      Math.round(
        latencies[
          Math.min(latencies.length - 1, Math.floor(p * latencies.length))
        ] || 0,
      );
    console.log(
      JSON.stringify({
        concurrency,
        requests: latencies.length,
        errors,
        publishedResponses: published,
        rps: Math.round(
          latencies.length / ((performance.now() - start) / 1000),
        ),
        p50ms: quantile(0.5),
        p95ms: quantile(0.95),
        p99ms: quantile(0.99),
      }),
    );
    if (errors) process.exitCode = 1;
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
