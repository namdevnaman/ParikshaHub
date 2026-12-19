import { env } from "@ph/core";
import { performance } from "node:perf_hooks";
const base = env().PUBLIC_ORIGIN;
async function run() {
  const candidateCount = Number(process.env.LOAD_CANDIDATES || 1);
  if (!Number.isSafeInteger(candidateCount) || candidateCount < 1) {
    throw new Error("LOAD_CANDIDATES must be a positive integer");
  }
  const emails = process.env.LOAD_EMAIL
    ? [process.env.LOAD_EMAIL]
    : Array.from(
        { length: candidateCount },
        (_, i) => `cand${String(i + 1).padStart(3, "0")}@pariksha.local`,
      );
  const candidates: Array<{ token: string; candidateId: string }> = [];
  for (let start = 0; start < emails.length; start += 8) {
    const batch = await Promise.all(
      emails.slice(start, start + 8).map(async (email) => {
        const login = await fetch(base + "/api/app/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, password: "Pariksha@2026" }),
        });
        if (!login.ok)
          throw new Error(
            `Seed ${email} before load testing (${login.status})`,
          );
        const { token, user } = (await login.json()) as {
          token: string;
          user: { candidateId: string };
        };
        if (!user.candidateId)
          throw new Error(`${email} is not a candidate account`);
        return { token, candidateId: user.candidateId };
      }),
    );
    candidates.push(...batch);
  }
  const requirePublished = process.env.LOAD_REQUIRE_PUBLISHED === "true";
  for (const concurrency of (process.env.LOAD_CONCURRENCY || "5,20,50")
    .split(",")
    .map(Number)) {
    const latencies: number[] = [];
    let errors = 0,
      published = 0,
      nextCandidate = 0;
    const checkedCandidates = new Set<string>();
    const start = performance.now(),
      end = start + Number(process.env.LOAD_DURATION_MS || 5000);
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (performance.now() < end) {
          const then = performance.now();
          try {
            const candidate = candidates[nextCandidate++ % candidates.length];
            const response = await fetch(base + "/api/result/me", {
              headers: { authorization: "Bearer " + candidate.token },
            });
            const body = (await response.json()) as {
              published?: boolean;
              candidate?: { candidateId: string };
              result?: unknown;
            };
            if (
              !response.ok ||
              (requirePublished && (!body.published || !body.result)) ||
              (body.candidate &&
                body.candidate.candidateId !== candidate.candidateId)
            )
              errors++;
            else {
              checkedCandidates.add(candidate.candidateId);
              if (body.published) published++;
            }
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
        distinctCandidates: checkedCandidates.size,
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
