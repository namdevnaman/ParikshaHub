import { afterAll, describe, expect, it } from "vitest";
import { PNG } from "pngjs";
import { closeDb, pg } from "@ph/db";
import { scenarios, scenarioOrder } from "../scenarios/run";
afterAll(() => closeDb());
describe("live examination scenarios", () => {
  for (const id of scenarioOrder) it("scenario " + id, scenarios[id], 180000);
});

describe("portal access regressions", () => {
  const base = process.env.PUBLIC_ORIGIN || "http://localhost:8080";
  async function call(path: string, token?: string, body?: unknown) {
    return fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function login(account: string) {
    const response = await call("/api/app/auth/login", undefined, {
      email: `${account}@pariksha.local`,
      password: "Pariksha@2026",
    });
    expect(response.status).toBe(200);
    return (await response.json()).token as string;
  }
  it("requires authentication and keeps application information scoped", async () => {
    expect((await call("/api/app/auth/me")).status).toBe(401);
    expect((await call("/api/app/applications/me")).status).toBe(401);
    const staff = await login("helpdesk");
    expect((await call("/api/app/applications/me", staff)).status).toBe(403);
    const scanner = await login("scan");
    expect((await call("/api/exam/admin/attendance", scanner, {})).status).toBe(
      403,
    );
    const candidate = await login("candidate");
    expect((await call("/api/exam/admin/centres", candidate)).status).toBe(403);
    expect((await call("/api/result/departments/me", candidate)).status).toBe(
      403,
    );
  });
  it("keeps candidate payments private from unrelated users and departments", async () => {
    const owner = await login("cand001");
    const other = await login("cand002");
    const department = await login("dept");
    const finance = await login("finance");
    const obligations = await (
      await call("/api/pay/obligations/mine", owner)
    ).json();
    const id = obligations.obligations[0].obligation.id;
    const path = `/api/pay/obligations/${id}`;
    expect((await call(path, owner)).status).toBe(200);
    expect((await call(path, finance)).status).toBe(200);
    for (const token of [other, department]) {
      expect((await call(path, token)).status).toBe(403);
      expect((await call(`${path}/pay`, token, {})).status).toBe(403);
    }
    expect((await call("/api/pay/obligations/mine", department)).status).toBe(
      403,
    );
  });
  it("registers a candidate when the optional phone is absent or empty", async () => {
    for (const phone of [undefined, ""]) {
      const response = await call("/api/app/auth/register", undefined, {
        email: `portal-audit-${crypto.randomUUID()}@example.test`,
        password: "AuditPassword2026",
        name: "Portal audit candidate",
        dob: "2000-01-01",
        phone,
      });
      expect(response.status).toBe(201);
      const { token } = await response.json();
      const application = await call("/api/app/applications/me", token);
      expect(application.status).toBe(200);
      expect((await application.json()).application.status).toBe("DRAFT");
    }
  });
  it("accepts a valid compressed PNG smaller than 200 bytes", async () => {
    const registered = await call("/api/app/auth/register", undefined, {
      email: `photo-audit-${crypto.randomUUID()}@example.test`,
      password: "AuditPassword2026",
      name: "Photograph audit candidate",
      dob: "2000-01-01",
    });
    expect(registered.status).toBe(201);
    const { token, application } = await registered.json();
    const image = new PNG({ width: 64, height: 64 });
    for (let offset = 0; offset < image.data.length; offset += 4) {
      image.data[offset] = 80;
      image.data[offset + 1] = 140;
      image.data[offset + 2] = 210;
      image.data[offset + 3] = 255;
    }
    const photo = PNG.sync.write(image);
    expect(photo.length).toBeLessThan(200);
    const path = `/api/app/applications/${application.id}/photo`;
    const upload = (body: Uint8Array) =>
      fetch(base + path, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/png" },
        body: new Uint8Array(body),
      });
    expect((await upload(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).status).toBe(400);
    const saved = await upload(photo);
    expect(saved.status).toBe(200);
    const { photoKey } = await saved.json();
    expect(photoKey).toMatch(/\.png$/);
    const current = await (await call("/api/app/applications/me", token)).json();
    expect(current.application.photoKey).toBe(photoKey);
  });
  it("loads every role's dashboard resources", async () => {
    const candidatePaths = [
      "/api/app/applications/me",
      "/api/pay/obligations/mine",
      "/api/exam/cards/me",
      "/api/assess/objections/me",
      "/api/assess/keys/me",
      "/api/result/me",
      "/api/result/me/history",
      "/api/notify/me",
    ];
    const rolePaths: Record<string, string[]> = {
      candidate: candidatePaths,
      cand001: candidatePaths,
      admin: [
        "/health",
        "/api/app/admin/stats",
        "/api/app/admin/applications",
        "/api/exam/admin/centres",
        "/api/exam/admin/overview",
        "/api/exam/admin/runs",
        "/api/exam/admin/cards",
        "/api/exam/admin/attendance",
        "/api/assess/admin/overview",
        "/api/assess/admin/uploads",
        "/api/assess/admin/keys",
        "/api/exam/public/setup",
        "/api/result/admin/overview",
        "/api/result/admin/revisions",
        "/api/notify/admin/overview",
        "/api/notify/admin/deliveries",
      ],
      result: [
        "/api/result/admin/overview",
        "/api/result/admin/revisions",
        "/api/result/admin/normalisations",
      ],
      finance: [
        "/health",
        "/api/pay/admin/overview",
        "/api/pay/admin/obligations",
        "/api/pay/admin/reconciliation-runs",
      ],
      scan: [
        "/api/assess/admin/overview",
        "/api/assess/admin/uploads",
        "/api/exam/admin/cards?status=READY",
        "/api/exam/admin/attendance",
      ],
      reviewer: ["/api/assess/admin/sheets"],
      expert: [
        "/api/assess/admin/keys",
        "/api/exam/public/setup",
        "/api/assess/admin/objections",
        "/api/assess/admin/overview",
      ],
      helpdesk: [
        "/api/app/admin/stats",
        "/api/app/admin/applications",
        "/api/exam/admin/attendance",
        "/api/exam/admin/cards?status=READY",
      ],
      dept: ["/api/result/departments/me"],
      "dept-finance": ["/api/result/departments/me"],
    };
    for (const [role, paths] of Object.entries(rolePaths)) {
      const token = await login(role);
      for (const path of ["/api/app/auth/me", ...paths]) {
        const response = await call(path, token);
        expect(response.status, `${role} ${path}`).toBe(200);
        await response.json();
      }
    }
  });
  it("checks published identity, fee, card verification and results across the seeded cohort", async () => {
    const accounts =
      await pg()`select u.email, c.full_name, c.dob::text as dob, a.id as application_id from application.users u join application.candidates c on c.user_id=u.id join application.applications a on a.candidate_id=c.id where u.email like 'cand%@pariksha.local' and u.email <> 'candidate@pariksha.local' and a.status in ('CONFIRMED','ALLOCATED') order by u.email`;
    expect(accounts.length).toBeGreaterThan(0);
    const revisionIds = new Set<string>();
    const ranks = new Set<number>();
    for (let start = 0; start < accounts.length; start += 8) {
      await Promise.all(
        accounts.slice(start, start + 8).map(async (account) => {
          const auth = await call("/api/app/auth/demo-login", undefined, {
            email: account.email,
          });
          expect(auth.status, account.email).toBe(200);
          const { token } = await auth.json();
          const [fee, cards, result] = await Promise.all([
            call("/api/pay/obligations/mine", token).then((r) => r.json()),
            call("/api/exam/cards/me", token).then((r) => r.json()),
            call("/api/result/me", token).then((r) => r.json()),
          ]);
          const examFee = fee.obligations.find(
            (row: any) => row.obligation.purpose === "EXAM_FEE",
          );
          expect(["PAID", "WAIVED"], account.email).toContain(
            examFee?.obligation.status,
          );
          expect(cards.active?.status, account.email).toBe("READY");
          expect(cards.active.applicationId, account.email).toBe(
            account.application_id,
          );
          const verified = await (
            await call(`/api/exam/verify/${cards.active.qrToken}`)
          ).json();
          expect(verified.valid, account.email).toBe(true);
          expect(verified.examDate, account.email).toBe(cards.active.examDate);
          expect(result.published, account.email).toBe(true);
          expect(result.candidate.name, account.email).toBe(account.full_name);
          expect(result.candidate.dob, account.email).toBe(account.dob);
          expect(result.result?.rank, account.email).toBeGreaterThan(0);
          expect(ranks.has(result.result.rank), account.email).toBe(false);
          ranks.add(result.result.rank);
          revisionIds.add(result.revision.id);
        }),
      );
    }
    expect(revisionIds.size).toBe(1);
    expect(ranks.size).toBe(accounts.length);
  }, 120000);
});
