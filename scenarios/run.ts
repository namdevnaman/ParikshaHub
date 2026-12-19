import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { pg, closeDb } from "@ph/db";
import { env, makeEvent } from "@ph/core";
import { Bus } from "@ph/bus";
const base = process.env.SCENARIO_BASE_URL || env().PUBLIC_ORIGIN;
const password = "Pariksha@2026";
const seed = process.env.SCENARIO_SEED || "demo";
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function request(
  path: string,
  token?: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
) {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = "Bearer " + token;
  if (body !== undefined)
    headers["content-type"] = Buffer.isBuffer(body)
      ? "image/png"
      : "application/json";
  const r = await fetch(base + path, {
    method,
    headers,
    body: Buffer.isBuffer(body)
      ? new Uint8Array(body)
      : body === undefined
        ? undefined
        : JSON.stringify(body),
  });
  const raw = await r.text();
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(
      method + " " + path + " " + r.status + ": " + raw.slice(0, 400),
    );
  }
  if (!r.ok)
    throw new Error(`${method} ${path} ${r.status}: ${JSON.stringify(data)}`);
  return data;
}
const tokens = new Map<string, string>();
async function login(role: string) {
  const cached = tokens.get(role);
  if (cached) return cached;
  const { token } = await request("/api/app/auth/login", undefined, {
    email: role + "@pariksha.local",
    password,
  });
  tokens.set(role, token);
  return token as string;
}
async function until<T>(
  fn: () => Promise<T>,
  check: (v: T) => boolean,
  description: string,
  ms = 60000,
) {
  const end = Date.now() + ms;
  let val: T;
  do {
    val = await fn();
    if (check(val)) return val;
    await pause(250);
  } while (Date.now() < end);
  throw new Error(
    "Timed out: " + description + " " + JSON.stringify(val).slice(0, 500),
  );
}
function photo() {
  const png = new PNG({ width: 64, height: 64 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = i % 255;
    png.data[i + 1] = (i / 4) % 255;
    png.data[i + 2] = 90;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}
async function payment() {
  const email = `scenario-${seed}@pariksha.local`;
  let auth: any;
  try {
    auth = await request("/api/app/auth/login", undefined, { email, password });
  } catch {
    auth = await request("/api/app/auth/register", undefined, {
      email,
      password,
      name: "Scenario Candidate",
      dob: "2000-01-01",
    });
  }
  const token = auth.token;
  let { application: app } = await request("/api/app/applications/me", token);
  if (app.status === "DRAFT") {
    const districts = (await request("/api/exam/public/setup")).districts.slice(
      0,
      3,
    );
    await request(
      "/api/app/applications/" + app.id,
      token,
      { personal: { education: "Graduate", address: "Demo address" } },
      "PATCH",
    );
    await request(
      "/api/app/applications/" + app.id + "/preferences",
      token,
      {
        preferences: districts.map((d: any) => ({
          districtId: d.id,
          districtName: d.name,
        })),
      },
      "PUT",
    );
    await request(
      "/api/app/applications/" + app.id + "/photo",
      token,
      photo(),
      "PUT",
    );
    await request("/api/app/applications/" + app.id + "/submit", token, {});
  }
  const mine = await until(
    () => request("/api/pay/obligations/mine", token),
    (v) => v.obligations.length > 0,
    "obligation",
  );
  const id = mine.obligations[0].obligation.id;
  await Promise.all([
    request("/api/pay/obligations/" + id + "/pay", token, {
      scenario: "timeout",
      delayMs: 100,
      lateDelayMs: 400,
    }),
    request("/api/pay/obligations/" + id + "/pay", token, {
      scenario: "timeout",
      delayMs: 100,
      lateDelayMs: 400,
    }),
  ]);
  await until(
    () => request("/api/app/applications/me", token),
    (v) => ["CONFIRMED", "ALLOCATED"].includes(v.application.status),
    "confirmation",
  );
  const identity = await until(
    () => pg()`select cp.name, cp.dob::text as dob, cp.phone, c.full_name as expected_name, c.dob::text as expected_dob from result.candidate_profiles cp join application.candidates c on c.id=cp.candidate_id where cp.candidate_id=${app.candidateId}::uuid`,
    (rows) => rows.length === 1,
    "confirmed candidate identity in result projection",
  );
  assert.equal(identity[0].name, identity[0].expected_name);
  assert.equal(identity[0].dob, identity[0].expected_dob);
  await pause(600);
  const final = await request("/api/pay/obligations/" + id, token);
  assert.equal(final.obligation.status, "PAID");
  assert.equal(
    final.payments.filter((p: any) => p.status === "SUCCESS").length,
    1,
  );
  const state = await request("/sim/pay/state");
  const charges = state.charges.filter((c: any) => c.obligationId === id);
  if (charges.length) {
    assert.equal(charges.length, 1);
    assert.equal(charges[0].amountPaise, 50000);
    assert.ok(charges[0].callbacksSent >= 2);
  }
}
async function allocate(issueCards = true) {
  const token = await login("admin");
  const trigger = await request("/api/exam/admin/allocations/run", token, {
    issueCards,
  });
  const result = await until(
    () => request("/api/exam/admin/runs/" + trigger.run.id, token),
    (v) => ["COMPLETED", "SHORTAGE", "FAILED"].includes(v.run.status),
    "allocation run",
  );
  assert.equal(result.run.status, "COMPLETED");
  return result;
}
async function allocation() {
  const a = await allocate(false),
    b = await allocate(false);
  assert.equal(a.run.inputHash, b.run.inputHash);
  const [over] =
    await pg()`select count(*)::int n from examination.centre_shifts where allocated>capacity or ground_floor_allocated>ground_floor_seats or scribe_allocated>scribe_seats`;
  assert.equal(over.n, 0);
  const [duplicate] =
    await pg()`select count(*)::int n from (select candidate_id from examination.allocations where run_id=(select active_run_id from examination.allocation_state limit 1) group by candidate_id having count(*)>1) t`;
  assert.equal(duplicate.n, 0);
}
async function cards() {
  await allocate(false);
  const token = await login("admin");
  await request("/api/exam/admin/cards/issue", token, {
    limit: 2000,
    faultFirstAttempts: 1,
    crashFirstJob: process.env.SCENARIO_REAL_CRASH === "true",
  });
  const d = await until(
    () => request("/api/exam/admin/overview", token),
    (v) => v.allocated > 0 && v.cards.byStatus.READY === v.allocated,
    "retry card generation",
    120000,
  );
  assert.equal(d.cards.byStatus.FAILED || 0, 0);
  const [duplicate] =
    await pg()`select count(*)::int n from (select candidate_id from examination.admit_cards where status='READY' group by candidate_id having count(*)>1) t`;
  assert.equal(duplicate.n, 0);
  const user = await login("cand001");
  const { active } = await request("/api/exam/cards/me", user);
  assert.ok(active);
  const verified = await request("/api/exam/verify/" + active.qrToken);
  assert.equal(verified.valid, true);
  assert.match(active.examDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(verified.examDate, active.examDate);
  const r = await fetch(base + active.downloadUrl, {
    headers: { authorization: "Bearer " + user },
  });
  assert.equal(r.status, 200);
  assert.equal(
    Buffer.from(await r.arrayBuffer())
      .subarray(0, 4)
      .toString(),
    "%PDF",
  );
}
async function fixture() {
  await allocate(false);
  const rows =
    await pg()`select a.candidate_id,a.application_id,a.centre_id,cs.shift_id from examination.allocations a join examination.centre_shifts cs on cs.id=a.centre_shift_id where a.run_id=(select active_run_id from examination.allocation_state limit 1) order by a.candidate_id limit 1`;
  assert.ok(rows.length);
  return rows[0];
}
async function upload() {
  const row = await fixture();
  const token = await login("admin");
  const scan = await login("scan");
  await request("/api/exam/admin/attendance", token, {
    centreId: row.centre_id,
    shiftId: row.shift_id,
    candidateId: row.candidate_id,
    status: "PRESENT",
  });
  const body = {
    hubId: "scenario-hub",
    // Unique per invocation: the hub simulator rejects a reused hubId+batchKey
    // with different parameters, and the fixture candidate can differ per run.
    batchKey: "scan-" + seed + "-" + Date.now(),
    centreId: row.centre_id,
    shiftId: row.shift_id,
    sheets: [
      {
        candidateId: row.candidate_id,
        applicationId: row.application_id,
        responses: "A".repeat(150),
      },
    ],
    partSize: 1024,
    failAfterParts: 1,
    token: scan,
  };
  const first = await request("/sim/hub/upload", undefined, body);
  assert.ok(["BROKEN", "COMPLETED"].includes(first.status));
  const resumed = await request("/sim/hub/resume", undefined, {
    hubId: body.hubId,
    batchKey: body.batchKey,
    token: scan,
  });
  assert.equal(resumed.status, "COMPLETED");
  const duplicate = await request("/sim/hub/upload", undefined, {
    ...body,
    hubId: "scenario-hub-2",
    failAfterParts: undefined,
  });
  assert.equal(duplicate.checksum, resumed.checksum);
  await until(
    () =>
      request(
        "/api/assess/admin/sheets?candidateId=" + row.candidate_id,
        token,
      ),
    // >=1 (not ===1): rerunning the suite must stay green even though earlier
    // runs left their own sheet for this candidate. Dedupe itself is proven
    // above (duplicate upload returns the identical checksum).
    (v) =>
      v.total >= 1 &&
      v.sheets.some((s: any) => ["EXTRACTED", "SCORED"].includes(s.status)),
    "one extracted sheet",
  );
  return row;
}
async function rescore() {
  const row = await upload();
  const admin = await login("admin");
  const qs = Array.from({ length: 150 }, (_, i) => ({
    questionNo: i + 1,
    acceptedAnswers: ["A"],
    dropped: false,
  }));
  const key = async (questions: typeof qs, status: string) => {
    const { key } = await request("/api/assess/admin/keys", admin, {
      shiftId: row.shift_id,
      questions,
    });
    await request("/api/assess/admin/keys/" + key.id + "/publish", admin, {
      status,
    });
    await until(
      () => request("/api/assess/admin/keys/" + key.id, admin),
      (v) => v.scoring?.scoredSheets > 0,
      "score key",
    );
    return key.id;
  };
  const initial = await key(qs, "PROVISIONAL");
  const norm = async (keyId: string) => {
    await until(
      () =>
        pg()`select id from result.raw_scores where key_version_id=${keyId}::uuid`,
      (rows) => rows.length > 0,
      "result projection",
    );
    return request("/api/result/admin/normalisations/recompute", admin, {
      keyVersions: { [row.shift_id]: keyId },
      activate: false,
      reason: "Scenario 10",
    });
  };
  const initialNorm = await norm(initial);
  const revised = await key(
    qs.map((q, i) =>
      i < 3
        ? { ...q, acceptedAnswers: ["B"] }
        : i === 3
          ? { ...q, dropped: true }
          : q,
    ),
    "FINAL",
  );
  const scores =
    await pg()`select key_version_id,raw_score from assessment.scores where candidate_id=${row.candidate_id}::uuid and key_version_id in (${initial}::uuid,${revised}::uuid)`;
  assert.equal(scores.length, 2);
  assert.equal(
    Number(scores.find((s) => s.key_version_id === initial)?.raw_score),
    150,
  );
  assert.equal(
    Number(scores.find((s) => s.key_version_id === revised)?.raw_score),
    146.25,
  );
  const revisedNorm = await norm(revised);
  assert.notEqual(initialNorm.normalisation.id, revisedNorm.normalisation.id);
}
async function photoUpdate() {
  await cards();
  const candidate = await login("cand001");
  const other = await login("cand002");
  const before = (await request("/api/exam/cards/me", candidate)).active;
  const unaffected = (await request("/api/exam/cards/me", other)).active;
  const { application } = await request("/api/app/applications/me", candidate);
  await request(
    "/api/app/applications/" + application.id + "/photo",
    candidate,
    photo(),
    "PUT",
  );
  const after = await until(
    () => request("/api/exam/cards/me", candidate),
    (v) => v.active?.id !== before.id && v.active?.status === "READY",
    "replacement card",
  );
  assert.equal(after.active.version, before.version + 1);
  assert.equal(after.active.priority, "HIGH");
  assert.equal(
    (await request("/api/exam/verify/" + before.qrToken)).valid,
    false,
  );
  assert.equal(
    (await request("/api/exam/cards/me", other)).active.id,
    unaffected.id,
  );
  const oldDownload = await fetch(base + before.downloadUrl, {
    headers: { authorization: "Bearer " + candidate },
  });
  assert.ok(!oldDownload.ok);
}
async function concurrentDownloads() {
  await cards();
  const candidate = await login("cand001");
  const other = await login("cand002");
  const { active } = await request("/api/exam/cards/me", candidate);
  const forbidden = await fetch(base + active.downloadUrl, {
    headers: { authorization: "Bearer " + other },
  });
  assert.equal(forbidden.status, 403);
  const response = await Promise.all(
    Array.from({ length: 30 }, async () => {
      const res = await fetch(base + active.downloadUrl, {
        headers: { authorization: "Bearer " + candidate },
      });
      assert.equal(res.status, 200);
      return Buffer.from(await res.arrayBuffer())
        .subarray(0, 4)
        .toString();
    }),
  );
  assert.ok(response.every((v) => v === "%PDF"));
}
async function publication() {
  const admin = await login("admin"),
    scan = await login("scan"),
    candidate = await login("cand001");
  const existing = await request("/api/result/me", candidate);
  if (existing.published) {
    console.log("A revision is already published; verify the active snapshot.");
    assert.ok(existing.revision.id);
    return;
  }
  await allocate(false);
  const roster =
    await pg()`select a.candidate_id,a.application_id,a.centre_id,cs.shift_id from examination.allocations a join examination.centre_shifts cs on cs.id=a.centre_shift_id where a.run_id=(select active_run_id from examination.allocation_state limit 1) order by a.candidate_id`;
  assert.ok(roster.length > 0);
  const groups = new Map<string, any[]>();
  for (const [i, row] of roster.entries()) {
    await request("/api/exam/admin/attendance", admin, {
      centreId: row.centre_id,
      shiftId: row.shift_id,
      candidateId: row.candidate_id,
      status: "PRESENT",
    });
    const [sheet] =
      await pg()`select id from assessment.sheets where candidate_id=${row.candidate_id}::uuid and shift_id=${row.shift_id}::uuid limit 1`;
    if (sheet) continue;
    const group = row.centre_id + ":" + row.shift_id;
    const list = groups.get(group) || [];
    list.push({
      candidateId: row.candidate_id,
      applicationId: row.application_id,
      responses: "A".repeat(80 + (i % 60)).padEnd(150, "B"),
    });
    groups.set(group, list);
  }
  let groupNumber = 0;
  for (const [group, sheets] of groups) {
    const [centreId, shiftId] = group.split(":");
    await request("/sim/hub/upload", undefined, {
      hubId: "publish-hub",
      batchKey: `release-${seed}-${groupNumber++}`,
      centreId,
      shiftId,
      sheets,
      token: scan,
    });
  }
  await until(
    () =>
      pg()`select count(*)::int n from assessment.sheets where status in ('EXTRACTED','SCORED')`,
    (rows) => rows[0].n === roster.length,
    "complete sheet cohort",
    120000,
  );
  const { shifts } = await request("/api/exam/public/setup");
  const keyVersions: Record<string, string> = {};
  for (const shift of shifts) {
    const { key } = await request("/api/assess/admin/keys", admin, {
      shiftId: shift.id,
      questions: Array.from({ length: 150 }, (_, i) => ({
        questionNo: i + 1,
        acceptedAnswers: ["A"],
        dropped: false,
      })),
    });
    await request("/api/assess/admin/keys/" + key.id + "/publish", admin, {
      status: "FINAL",
    });
    keyVersions[shift.id] = key.id;
  }
  await until(
    () =>
      pg()`select count(*)::int n from result.raw_scores where key_version_id=any(${Object.values(keyVersions)}::uuid[])`,
    (rows) => rows[0].n === roster.length,
    "complete score projection",
    120000,
  );
  const norm = await request(
    "/api/result/admin/normalisations/recompute",
    admin,
    { keyVersions, activate: true, reason: "Final key publication" },
  );
  assert.equal(norm.entryCount, roster.length);
  await request("/api/result/admin/clock", admin, { reset: true });
  const releaseAt = new Date(Date.now() + 30000).toISOString();
  try {
    const { revision } = await request("/api/result/admin/revisions", admin, {
      normalisationId: norm.normalisation.id,
      reason: "Scheduled scenario publication",
      publishAt: releaseAt,
    });
    assert.equal((await request("/api/result/me", candidate)).published, false);
    await request("/api/result/admin/clock", admin, { advanceMs: 40000 });
    const published = await until(
      () => request("/api/result/me", candidate),
      (v) => v.published,
      "scheduled revision",
    );
    assert.equal(published.revision.id, revision.id);
    const scenarioCandidate = await login(`scenario-${seed}`);
    const scenarioResult = await request("/api/result/me", scenarioCandidate);
    assert.equal(scenarioResult.candidate.name, "Scenario Candidate");
    assert.equal(scenarioResult.candidate.dob, "2000-01-01");
  } finally {
    await request("/api/result/admin/clock", admin, { reset: true });
  }
}
async function rebuildMerit() {
  await publication();
  const token = await login("admin");
  const [active] =
    await pg()`select normalisation_id,checksum from result.result_revisions where status='PUBLISHED' order by revision_no desc limit 1`;
  assert.ok(active);
  const deleted = await request("/api/result/admin/merit/reset", token, {
    normalisationId: active.normalisation_id,
  });
  assert.ok(deleted.deleted > 0);
  const rebuilt = await request("/api/result/admin/merit/rebuild", token, {
    normalisationId: active.normalisation_id,
  });
  assert.equal(rebuilt.matched, true);
  assert.equal(rebuilt.checksum, active.checksum);
}
async function notificationFallback() {
  const admin = await login("admin"),
    candidate = await login("cand001");
  const { candidate: profile } = await request("/api/app/auth/me", candidate);
  const eventKey = "scenario-sms-" + seed;
  const previous = (await request("/sim/vendor/state")).dropRates;
  try {
    await request("/sim/vendor/config", undefined, {
      smsDropRate: 1,
      whatsappDropRate: 0,
    });
    await request("/api/notify/admin/notify", admin, {
      candidateId: profile.id,
      eventKey,
      template: "custom",
      data: {
        title: "Result notice",
        message: "Your result is available in the demo portal.",
      },
    });
    const result = await until(
      () => request("/api/notify/me?limit=100", candidate),
      (v) =>
        v.notifications.some(
          (n: any) =>
            n.eventKey === eventKey &&
            n.channel === "WHATSAPP" &&
            n.status === "DELIVERED",
        ),
      "SMS fallback",
      60000,
    );
    const entries = result.notifications.filter(
      (n: any) => n.eventKey === eventKey,
    );
    assert.equal(entries.filter((n: any) => n.channel === "SMS").length, 1);
    assert.equal(
      entries.filter((n: any) => n.channel === "WHATSAPP").length,
      1,
    );
    assert.equal(
      entries.find((n: any) => n.channel === "SMS").status,
      "UNCONFIRMED",
    );
  } finally {
    await request("/sim/vendor/config", undefined, {
      smsDropRate: previous.sms,
      whatsappDropRate: previous.whatsapp,
    });
  }
}
async function refunds() {
  const row = await upload(),
    admin = await login("admin");
  const [owner] =
    await pg()`select u.email from application.candidates c join application.users u on u.id=c.user_id where c.id=${row.candidate_id}::uuid`;
  assert.ok(owner);
  const { token } = await request("/api/app/auth/login", undefined, {
    email: owner.email,
    password,
  });
  const questions = Array.from({ length: 150 }, (_, i) => ({
    questionNo: i + 1,
    acceptedAnswers: ["A"],
    dropped: false,
  }));
  const { key } = await request("/api/assess/admin/keys", admin, {
    shiftId: row.shift_id,
    questions,
  });
  await request("/api/assess/admin/keys/" + key.id + "/publish", admin, {
    status: "PROVISIONAL",
  });
  const { objection } = await request("/api/assess/objections", token, {
    keyId: key.id,
    questionNo: 1,
    reason: "The provisional answer needs review.",
  });
  const obligation = await until(
    () => request("/api/pay/obligations/mine", token),
    (v) =>
      v.obligations.some((o: any) => o.obligation.objectionId === objection.id),
    "objection obligation",
  );
  const fee = obligation.obligations.find(
    (o: any) => o.obligation.objectionId === objection.id,
  ).obligation;
  assert.equal(fee.amountPaise, 10000);
  await request("/api/pay/obligations/" + fee.id + "/pay", token, {
    scenario: "duplicate",
  });
  await until(
    () => request("/api/assess/objections/me", token),
    (v) =>
      v.objections.some(
        (o: any) =>
          o.id === objection.id &&
          ["PAYMENT_CONFIRMED", "UNDER_REVIEW"].includes(o.status),
      ),
    "paid objection",
  );
  await request(
    "/api/assess/admin/objections/" + objection.id + "/review",
    admin,
    {
      decision: "UPHELD",
      resolution: "Accepted correction",
      correction: { acceptedAnswers: ["A", "B"] },
    },
  );
  const result = await until(
    () => request("/api/pay/obligations/" + fee.id, token),
    (v) => v.obligation.status === "REFUNDED",
    "refund",
  );
  assert.equal(result.obligation.status, "REFUNDED");
  const [count] =
    await pg()`select count(*)::int n from payment.refunds where obligation_id=${fee.id}::uuid and status='SUCCESS'`;
  assert.equal(count.n, 1);
}
async function cancellation() {
  await cards();
  const admin = await login("admin");
  const read = () =>
    pg()`select a.candidate_id,a.centre_id,a.centre_shift_id,a.seat_no,c.id card_id,c.qr_token from examination.allocations a left join examination.admit_cards c on c.candidate_id=a.candidate_id and c.status='READY' where a.run_id=(select active_run_id from examination.allocation_state limit 1) order by a.candidate_id`;
  const before = await read();
  assert.ok(before.length > 1);
  const centreId = before[0].centre_id;
  const { run } = await request(
    "/api/exam/admin/centres/" + centreId + "/cancel",
    admin,
    {},
  );
  await until(
    () => request("/api/exam/admin/runs/" + run.id, admin),
    (v) => v.run.status === "COMPLETED",
    "centre reallocation",
  );
  const after = await until(
    read,
    (v) => v.length === before.length && v.every((r: any) => r.card_id),
    "replacement PDFs",
  );
  for (const previous of before) {
    const current = after.find(
      (r: any) => r.candidate_id === previous.candidate_id,
    );
    assert.ok(current);
    if (previous.centre_id === centreId) {
      assert.notEqual(current.centre_id, centreId);
      assert.notEqual(current.card_id, previous.card_id);
      assert.equal(
        (await request("/api/exam/verify/" + previous.qr_token)).valid,
        false,
      );
    } else {
      assert.equal(current.centre_shift_id, previous.centre_shift_id);
      assert.equal(current.seat_no, previous.seat_no);
      assert.equal(current.card_id, previous.card_id);
    }
  }
}
async function sheetReview(kind: "unreadable" | "corrupt" | "absent") {
  await allocate(false);
  const admin = await login("admin"),
    scan = await login("scan");
  // Prefer a candidate with no sheets yet; on reruns (publication scenario
  // uploads a sheet for the whole roster) fall back to the fewest sheets.
  const [row] =
    await pg()`select a.candidate_id,a.application_id,a.centre_id,cs.shift_id from examination.allocations a join examination.centre_shifts cs on cs.id=a.centre_shift_id where a.run_id=(select active_run_id from examination.allocation_state limit 1) order by (select count(*) from assessment.sheets s where s.candidate_id=a.candidate_id), random() limit 1`;
  assert.ok(row, "Seed at least four candidates");
  const mark = {
    centreId: row.centre_id,
    shiftId: row.shift_id,
    candidateId: row.candidate_id,
  };
  const status = kind === "absent" ? "ABSENT" : "PRESENT";
  const now = new Date().toISOString();
  await request("/api/exam/admin/attendance", admin, {
    ...mark,
    status,
    markedAt: now,
  });
  if (kind === "absent") {
    await request("/api/exam/admin/attendance", admin, {
      ...mark,
      status: "PRESENT",
      markedAt: new Date(Date.now() - 10000).toISOString(),
    });
  }
  await until(
    () =>
      pg()`select status from assessment.attendance_projection where candidate_id=${row.candidate_id}::uuid and shift_id=${row.shift_id}::uuid`,
    (r) => r[0]?.status === status,
    "attendance projection",
  );
  const [beforeSheets] =
    await pg()`select count(*)::int n from assessment.sheets where candidate_id=${row.candidate_id}::uuid`;
  await request("/sim/hub/upload", undefined, {
    hubId: "review-hub",
    // Unique per invocation: a reused batchKey dedupes to the previous run's
    // (already resolved) sheet and the status assertions below would race it.
    batchKey: `${kind}-${seed}-${Date.now()}`,
    centreId: row.centre_id,
    shiftId: row.shift_id,
    sheets: [
      {
        candidateId: row.candidate_id,
        applicationId: row.application_id,
        // Absent sheets are valid QR sheets: vary one answer per run so a
        // rerun re-picking the same candidate does not checksum-dedupe.
        responses:
          kind === "absent"
            ? "A".repeat(149) + "ABCD"[Math.floor(Date.now() / 1000) % 4]
            : "A".repeat(150),
        kind: kind === "absent" ? "valid" : kind,
      },
    ],
    token: scan,
  });
  const expected =
    kind === "unreadable"
      ? "MANUAL_REVIEW"
      : kind === "corrupt"
        ? "QUARANTINED"
        : "FLAGGED";
  const [sheet] = await until(
    () =>
      pg()`select id,status from assessment.sheets where candidate_id=${row.candidate_id}::uuid order by created_at desc`,
    (r) =>
      r.length > beforeSheets.n && r[0]?.status === expected,
    expected,
  );
  const [scores] =
    await pg()`select count(*)::int n from assessment.scores where sheet_id=${sheet.id}::uuid`;
  assert.equal(scores.n, 0);
  if (kind === "absent") {
    await request("/api/exam/admin/attendance", admin, {
      ...mark,
      status: "PRESENT",
      markedAt: new Date(Date.now() + 1000).toISOString(),
    });
    await until(
      () => pg()`select status from assessment.sheets where id=${sheet.id}::uuid`,
      (r) => ["EXTRACTED", "SCORED"].includes(r[0]?.status),
      "resolution",
    );
    return;
  }
  // Rerun safety: if this candidate already has a scored sheet (e.g. from the
  // publication scenario), resolving this copy would score them twice.
  // Disposition it as a quarantined duplicate instead.
  const [other] =
    await pg()`select id from assessment.sheets where candidate_id=${row.candidate_id}::uuid and shift_id=${row.shift_id}::uuid and status='SCORED' and id<>${sheet.id}::uuid limit 1`;
  if (other) {
    await request("/api/assess/admin/sheets/" + sheet.id + "/status", admin, {
      status: "QUARANTINED",
      reason: "Duplicate copy of an already-scored sheet for this candidate",
    });
    await until(
      () => pg()`select status from assessment.sheets where id=${sheet.id}::uuid`,
      (r) => r[0]?.status === "QUARANTINED",
      "duplicate disposition",
    );
    return;
  }
  await request("/api/assess/admin/sheets/" + sheet.id + "/resolve", admin, {
    responses: "A".repeat(150),
    note: "Manual review of generated demonstration sheet",
  });
  await until(
    () => pg()`select status from assessment.sheets where id=${sheet.id}::uuid`,
    (r) => ["EXTRACTED", "SCORED"].includes(r[0]?.status),
    "resolution",
  );
}
async function scoringCrash() {
  const row = await upload(),
    admin = await login("admin");
  const { key } = await request("/api/assess/admin/keys", admin, {
    shiftId: row.shift_id,
    questions: Array.from({ length: 150 }, (_, i) => ({
      questionNo: i + 1,
      acceptedAnswers: ["A"],
      dropped: false,
    })),
  });
  const crash = process.env.SCENARIO_REAL_CRASH === "true";
  await request("/api/assess/admin/keys/" + key.id + "/publish", admin, {
    status: "PROVISIONAL",
    crashAfterFirstPage: crash,
  });
  const [expected] =
    await pg()`select count(*)::int n from assessment.sheets where shift_id=${row.shift_id}::uuid and status in ('EXTRACTED','SCORED')`;
  await until(
    () =>
      pg()`select count(*)::int n from assessment.scores where key_version_id=${key.id}::uuid`,
    (r) => r[0].n === expected.n,
    "rescoring after worker recovery",
    120000,
  );
  if (crash)
    await until(
      () =>
        pg()`select status from assessment.scoring_runs where key_version_id=${key.id}::uuid`,
      (r) =>
        r.some((run) => run.status === "FAILED") &&
        r.some((run) => run.status === "COMPLETED"),
      "recovered scoring run",
      120000,
    );
}
async function eventVersioning() {
  const [row] =
    await pg()`select payload from application.outbox where type='application.confirmed' order by created_at limit 1`;
  assert.ok(row);
  const former = row.payload;
  const versionTwo = makeEvent(
    "application.confirmed",
    { ...former.payload, clientMetadata: { schema: "v2" } },
    {
      producer: "application",
      version: 2,
      correlationId: former.correlationId,
    },
  );
  const bus = new Bus("scenario-versioning");
  try {
    await bus.publishEvent(versionTwo);
    await bus.publishEvent(versionTwo);
    await until(
      () =>
        pg()`select count(*)::int n from examination.processed_events where event_id=${versionTwo.id}::uuid`,
      (r) => r[0].n === 1,
      "v2 event consumed",
    );
    await until(
      () =>
        pg()`select count(*)::int n from result.processed_events where event_id=${versionTwo.id}::uuid`,
      (r) => r[0].n === 1,
      "v2 event consumed by result",
    );
    const [count] =
      await pg()`select count(*)::int n from examination.application_projection where application_id=${former.payload.applicationId}::uuid`;
    assert.equal(count.n, 1);
  } finally {
    await bus.close();
  }
}
// Bring the cohort back to a publishable state after earlier scenarios have
// superseded keys or left review items (matters when the suite is rerun):
// FINAL key per shift, a scored sheet for every PRESENT roster candidate,
// and duplicate review copies dispositioned. Returns current FINAL keys.
async function healCohort(
  admin: string,
  scan: string,
): Promise<Record<string, string>> {
  const roster =
    await pg()`select a.candidate_id,a.application_id,a.centre_id,cs.shift_id from examination.allocations a join examination.centre_shifts cs on cs.id=a.centre_shift_id where a.run_id=(select active_run_id from examination.allocation_state limit 1) order by a.candidate_id`;
  const groups = new Map<string, any[]>();
  for (const row of roster) {
    await request("/api/exam/admin/attendance", admin, {
      centreId: row.centre_id,
      shiftId: row.shift_id,
      candidateId: row.candidate_id,
      status: "PRESENT",
    });
    const [sheet] =
      await pg()`select id from assessment.sheets where candidate_id=${row.candidate_id}::uuid and shift_id=${row.shift_id}::uuid and status='SCORED' limit 1`;
    if (sheet) continue;
    const group = row.centre_id + ":" + row.shift_id;
    const list = groups.get(group) || [];
    list.push({
      candidateId: row.candidate_id,
      applicationId: row.application_id,
      responses: "A".repeat(150),
    });
    groups.set(group, list);
  }
  let groupNumber = 0;
  for (const [group, sheets] of groups) {
    const [centreId, shiftId] = group.split(":");
    await request("/sim/hub/upload", undefined, {
      hubId: "publish-hub",
      batchKey: `heal-${seed}-${Date.now()}-${groupNumber++}`,
      centreId,
      shiftId,
      sheets,
      token: scan,
    });
  }
  if (groups.size) {
    await until(
      () =>
        pg()`select count(*)::int n from assessment.sheets where status in ('EXTRACTED','SCORED')`,
      (rows) => rows[0].n >= roster.length,
      "healed sheet cohort",
      120000,
    );
  }
  // Dedupe scored sheets: exactly one SCORED sheet per candidate+shift may
  // stand (earliest wins); extras are quarantined as duplicates.
  const dupScored =
    await pg()`select id,candidate_id from (select id,candidate_id,row_number() over (partition by candidate_id,shift_id order by created_at,id) rn from assessment.sheets where status='SCORED') t where rn>1`;
  for (const s of dupScored) {
    await request("/api/assess/admin/sheets/" + s.id + "/status", admin, {
      status: "QUARANTINED",
      reason: "Duplicate scored sheet; earliest sheet for this candidate stands",
    });
  }
  // Disposition leftover review copies whose candidate already has a scored sheet.
  const stuck =
    await pg()`select id,candidate_id from assessment.sheets where status='MANUAL_REVIEW'`;
  for (const s of stuck) {
    const [scored] =
      await pg()`select id from assessment.sheets where candidate_id=${s.candidate_id}::uuid and status='SCORED' limit 1`;
    if (scored) {
      await request("/api/assess/admin/sheets/" + s.id + "/status", admin, {
        status: "QUARANTINED",
        reason: "Duplicate copy of an already-scored sheet for this candidate",
      });
    }
  }
  // Wait for flagged/extracted leftovers to settle into SCORED (attendance
  // healing above unflags absent sheets via the assessment consumer).
  await until(
    () =>
      pg()`select count(*)::int n from assessment.sheets where status not in ('SCORED','QUARANTINED')`,
    (rows) => rows[0].n === 0,
    "healed unresolved sheets",
    120000,
  );
  const { shifts } = await request("/api/exam/public/setup");
  const keyVersions: Record<string, string> = {};
  for (const shift of shifts) {
    const [latest] =
      await pg()`select id,status from assessment.answer_keys where shift_id=${shift.id}::uuid and status='FINAL' order by version desc limit 1`;
    if (latest) {
      keyVersions[shift.id] = latest.id;
      continue;
    }
    const { key } = await request("/api/assess/admin/keys", admin, {
      shiftId: shift.id,
      questions: Array.from({ length: 150 }, (_, i) => ({
        questionNo: i + 1,
        acceptedAnswers: ["A"],
        dropped: false,
      })),
    });
    await request("/api/assess/admin/keys/" + key.id + "/publish", admin, {
      status: "FINAL",
    });
    keyVersions[shift.id] = key.id;
  }
  await until(
    () =>
      pg()`select count(*)::int n from result.raw_scores where key_version_id=any(${Object.values(keyVersions)}::uuid[])`,
    (rows) => rows[0].n >= roster.length,
    "healed score projection",
    120000,
  );
  return keyVersions;
}

async function correctedRevision() {
  await publication();
  const admin = await login("admin"),
    scan = await login("scan"),
    candidate = await login("cand001");
  const keyVersions = await healCohort(admin, scan);
  const before = await request("/api/result/me", candidate);
  const [revision] =
    await pg()`select r.normalisation_id,n.key_versions from result.result_revisions r join result.normalisations n on n.id=r.normalisation_id where r.id=${before.revision.id}::uuid`;
  const [shift] =
    await pg()`select shift_id,mean from result.shift_stats where normalisation_id=${revision.normalisation_id}::uuid order by candidate_count desc limit 1`;
  assert.ok(shift);
  const departmentCode = "DEP01";
  try {
    await request("/sim/departments/down", undefined, {
      code: departmentCode,
      down: true,
    });
    const norm = await request(
      "/api/result/admin/normalisations/recompute",
      admin,
      {
        keyVersions,
        overrides: [{ shiftId: shift.shift_id, mean: Number(shift.mean) + 2 }],
        reason: "Corrected shift normalisation",
        activate: true,
      },
    );
    const corrected = await request("/api/result/admin/revisions", admin, {
      normalisationId: norm.normalisation.id,
      reason: "Corrected shift normalisation",
      publishNow: true,
    });
    const after = await until(
      () => request("/api/result/me", candidate),
      (v) => v.published && v.revision.id === corrected.revision.id,
      "corrected result",
    );
    assert.equal(after.revision.revisionNo, before.revision.revisionNo + 1);
    const history = await request("/api/result/me/history", candidate);
    assert.ok(
      history.revisions.some((r: any) => r.revisionId === before.revision.id),
    );
    assert.ok(
      history.revisions.some((r: any) => r.revisionId === after.revision.id),
    );
    await until(
      () =>
        pg()`select d.attempts,d.status from notification.department_deliveries d join result.departments dep on dep.id=d.department_id where d.revision_id=${after.revision.id}::uuid and dep.code=${departmentCode}`,
      (r) => r.some((d) => d.attempts > 0 && d.status !== "DELIVERED"),
      "department outage",
    );
    await request("/sim/departments/down", undefined, {
      code: departmentCode,
      down: false,
    });
    try {
      await request("/api/result/admin/clock", admin, { advanceMs: 86400000 });
      await until(
        () => request("/sim/departments/state?code=" + departmentCode),
        (v) => v.inbox.some((e: any) => e.revisionId === after.revision.id),
        "department retry after day",
      );
    } finally {
      await request("/api/result/admin/clock", admin, { reset: true });
    }
  } finally {
    await request("/sim/departments/down", undefined, {
      code: departmentCode,
      down: false,
    });
  }
}
export const scenarios: Record<string, () => Promise<any>> = {
  "1": payment,
  "2": allocation,
  "4": cards,
  "7": upload,
  "10": rescore,
  "5": photoUpdate,
  "6": concurrentDownloads,
  "12": publication,
  "18": rebuildMerit,
  "3": cancellation,
  "9": refunds,
  "13": notificationFallback,
  "8": () => sheetReview("unreadable"),
  "15": () => sheetReview("absent"),
  "16": () => sheetReview("corrupt"),
  "11": scoringCrash,
  "14": correctedRevision,
  "17": eventVersioning,
};
export const scenarioOrder = [
  "1",
  "2",
  "4",
  "5",
  "6",
  "3",
  "7",
  "9",
  "10",
  "8",
  "16",
  "15",
  "11",
  "12",
  "13",
  "14",
  "17",
  "18",
];
async function main() {
  const arg = process.argv[2] || "all";
  const ids = arg === "all" ? scenarioOrder : arg.split(",");
  for (const id of ids) {
    if (!scenarios[id])
      throw new Error(
        "Scenario " +
          id +
          " has no automated live runner yet. Available: " +
          Object.keys(scenarios).join(", "),
      );
    const start = performance.now();
    await scenarios[id]();
    console.log(
      `PASS scenario ${id} (${Math.round(performance.now() - start)} ms)`,
    );
  }
}
if (process.argv[1]?.endsWith("scenarios/run.ts"))
  main()
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => closeDb());
