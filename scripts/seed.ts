import bcrypt from "bcryptjs";
import { PNG } from "pngjs";
import { closeDb, pg } from "@ph/db";
import {
  DEFAULT_EXAM_ID,
  env,
  serviceFetch,
  webhookSecretFor,
  type Role,
} from "@ph/core";

/**
 * Baseline seed. Idempotent: reference data is upserted, staff users are reset
 * to the demo password, the demo candidate and `SEED_CANDIDATES` fully-confirmed
 * candidates are created through the public HTTP APIs (so every projection,
 * obligation and event is produced the same way as in production).
 *
 * Requires the stack (or at least the gateway) to be running for the candidate
 * part; reference data is written directly through the owning schema tables.
 */

const EXAM_ID = env().EXAM_ID || DEFAULT_EXAM_ID;
const BASE = process.env.SEED_BASE_URL || env().PUBLIC_ORIGIN;
const PASSWORD = "Pariksha@2026";
const SEED_CANDIDATES = Math.max(0, Number(env().SEED_CANDIDATES || 0));

const DISTRICT_NAMES = [
  "Patna", "Gaya", "Bhagalpur", "Muzaffarpur", "Darbhanga", "Purnia", "Nalanda", "Bhojpur",
  "Begusarai", "Katihar", "Munger", "Saran", "Vaishali", "Saharsa", "East Champaran",
  "West Champaran", "Siwan", "Rohtas", "Nawada", "Aurangabad", "Jamui", "Jehanabad",
  "Sitamarhi", "Madhubani", "Samastipur", "Supaul", "Araria", "Kishanganj", "Banka", "Sheohar",
];

const DEPARTMENT_NAMES = [
  "Home Department", "Finance Department", "Health Department", "Education Department",
  "Public Works Department", "Agriculture Department", "Revenue and Land Reforms",
  "Rural Development Department", "Social Welfare Department", "Minor Irrigation Department",
  "Water Resources Department", "Road Construction Department", "Building Construction Department",
  "Energy Department", "Food and Consumer Protection", "Commercial Taxes Department",
  "Excise and Prohibition Department", "Transport Department", "Urban Development Department",
  "Housing Department", "Labour Resources Department", "Industries Department",
  "Mines and Geology Department", "Environment and Forest Department", "Animal Husbandry Department",
  "Fisheries Department", "Cooperative Department", "Planning and Development Department",
  "Science and Technology Department", "Information and Public Relations", "Law Department",
  "Home Guards and Fire Services", "Disaster Management Department", "Panchayati Raj Department",
  "Sugarcane Industries Department", "Backward Classes Welfare", "Minority Welfare Department",
  "Sports Department", "Art and Culture Department", "Tourism Department",
];

const SHIFTS = [
  { code: "S1", examDate: "2027-03-06", startTime: "09:30", endTime: "12:30", reportingTime: "08:00", paperCode: "PAPER-A" },
  { code: "S2", examDate: "2027-03-06", startTime: "14:30", endTime: "17:30", reportingTime: "13:00", paperCode: "PAPER-B" },
  { code: "S3", examDate: "2027-03-07", startTime: "09:30", endTime: "12:30", reportingTime: "08:00", paperCode: "PAPER-C" },
];

const CENTRE_TEMPLATES = [
  "Zila School", "Mahavidyalaya", "Town Hall", "Polytechnic", "Model High School",
  "Girls High School", "Sanskrit College", "ITI Campus", "Central School", "Arya Vidyalaya",
  "Kanya Uchchatar Vidyalaya", "Degree College", "Teachers Training College", "Mission School",
  "Nagar Parishad Hall",
];

const CENTRES_PER_DISTRICT = 15;
const CENTRE_SHIFT_CAPACITY = 680;
const GROUND_FLOOR_SEATS = 20;
const SCRIBE_SEATS = 10;
const VACANCIES_PER_DEPARTMENT = 80;

const STAFF: Array<{ email: string; name: string; role: Role; deptCode?: string }> = [
  { email: "admin@pariksha.local", name: "Ananya Verma", role: "EXAM_ADMIN" },
  { email: "result@pariksha.local", name: "Raghav Menon", role: "RESULT_ADMIN" },
  { email: "finance@pariksha.local", name: "Meera Iyer", role: "FINANCE" },
  { email: "scan@pariksha.local", name: "Vikram Das", role: "SCANNING_OPERATOR" },
  { email: "reviewer@pariksha.local", name: "Sana Qureshi", role: "REVIEWER" },
  { email: "expert@pariksha.local", name: "Dr. Arjun Rao", role: "SUBJECT_EXPERT" },
  { email: "helpdesk@pariksha.local", name: "Priya Nair", role: "HELPDESK" },
  { email: "dept@pariksha.local", name: "Home Department Cell", role: "DEPARTMENT", deptCode: "DEP01" },
  { email: "dept-finance@pariksha.local", name: "Finance Department Cell", role: "DEPARTMENT", deptCode: "DEP02" },
];

const FIRST_NAMES = [
  "Aarav", "Aditi", "Akash", "Ananya", "Arjun", "Bhavya", "Chetan", "Deepika", "Devansh", "Divya",
  "Farhan", "Gauri", "Harsh", "Isha", "Kabir", "Kavya", "Kunal", "Lakshmi", "Manish", "Meera",
  "Mohit", "Nandini", "Nikhil", "Neha", "Om", "Pallavi", "Pranav", "Priya", "Rahul", "Riya",
  "Rohan", "Sakshi", "Sandeep", "Shreya", "Siddharth", "Simran", "Tanvi", "Uday", "Varun", "Zoya",
];
const LAST_NAMES = [
  "Sharma", "Verma", "Gupta", "Singh", "Kumar", "Yadav", "Mishra", "Pandey", "Tiwari", "Dubey",
  "Jha", "Thakur", "Rajput", "Khan", "Ansari", "Qureshi", "Das", "Roy", "Sen", "Bose",
  "Nair", "Menon", "Iyer", "Reddy", "Rao", "Patel", "Joshi", "Chauhan", "Bhatt", "Prasad",
];
const CATEGORIES = ["General", "OBC", "SC", "ST", "EWS"];

function log(msg: string, extra?: unknown): void {
  // eslint-disable-next-line no-console
  console.log(`[seed] ${msg}`, extra === undefined ? "" : extra);
}

// ---------------------------------------------------------------------------
// HTTP helper
// ---------------------------------------------------------------------------

async function api(
  path: string,
  opts: { method?: string; token?: string; body?: unknown; raw?: Buffer; contentType?: string } = {},
): Promise<{ status: number; ok: boolean; json: any }> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: any;
  if (opts.raw) {
    body = opts.raw;
    headers["content-type"] = opts.contentType || "application/octet-stream";
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers["content-type"] = "application/json";
  }
  const res = await fetch(`${BASE}${path}`, { method: opts.method || "GET", headers, body });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, ok: res.ok, json };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function makePhoto(seed: number): Buffer {
  const png = new PNG({ width: 96, height: 96 });
  // A deterministic, non-trivial picture so the PNG is well above the 200-byte
  // minimum and each candidate's file is distinct.
  const hue = (seed * 47) % 255;
  for (let y = 0; y < 96; y++) {
    for (let x = 0; x < 96; x++) {
      const i = (y * 96 + x) * 4;
      const bg = (x * 3 + y * 5 + seed * 13) % 255;
      const insideFace = x > 24 && x < 72 && y > 16 && y < 76;
      png.data[i] = insideFace ? (hue + y * 2) % 255 : bg;
      png.data[i + 1] = insideFace ? (120 + x) % 255 : (bg * 3) % 255;
      png.data[i + 2] = insideFace ? (90 + seed * 7) % 255 : (255 - bg) % 255;
      png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

// ---------------------------------------------------------------------------
// Reference data (direct, owning-schema tables)
// ---------------------------------------------------------------------------

async function seedReferenceData(): Promise<{ districtIds: Map<string, string>; deptIds: Map<string, string> }> {
  const sql = pg();
  const districtIds = new Map<string, string>();

  const existingDistricts = await sql`select id, code from examination.districts`;
  for (const row of existingDistricts) districtIds.set(row.code, row.id);
  for (let i = 0; i < DISTRICT_NAMES.length; i++) {
    const code = `D${String(i + 1).padStart(2, "0")}`;
    if (districtIds.has(code)) continue;
    const [row] = await sql`
      insert into examination.districts (code, name) values (${code}, ${DISTRICT_NAMES[i]})
      returning id
    `;
    districtIds.set(code, row.id);
  }
  log(`districts: ${districtIds.size}`);

  // Shifts
  const shiftIds = new Map<string, string>();
  for (const s of SHIFTS) {
    const [row] = await sql`
      insert into examination.shifts (exam_id, code, exam_date, start_time, end_time, reporting_time, paper_code)
      values (${EXAM_ID}::uuid, ${s.code}, ${s.examDate}::date, ${s.startTime}, ${s.endTime}, ${s.reportingTime}, ${s.paperCode})
      on conflict (exam_id, code) do update
        set exam_date = excluded.exam_date, start_time = excluded.start_time, end_time = excluded.end_time,
            reporting_time = excluded.reporting_time, paper_code = excluded.paper_code
      returning id
    `;
    shiftIds.set(s.code, row.id);
  }
  log(`shifts: ${shiftIds.size}`);

  // Centres (15 per district = 450)
  const centreRows: Array<{ district_id: string; code: string; name: string; address: string }> = [];
  let seq = 0;
  for (const [dCode, districtId] of districtIds) {
    const dIdx = Number(dCode.slice(1)) - 1;
    const districtName = DISTRICT_NAMES[dIdx] || dCode;
    for (let k = 0; k < CENTRES_PER_DISTRICT; k++) {
      seq += 1;
      const code = `C${String(seq).padStart(3, "0")}`;
      const name = `${districtName} ${CENTRE_TEMPLATES[k]}`;
      const address = `${k + 1}, Station Road, ${districtName}, ${dCode.slice(1)}xxx`;
      centreRows.push({ district_id: districtId, code, name, address });
    }
  }
  const centreIds = new Map<string, string>();
  for (const row of await sql`select id, code from examination.centres`) centreIds.set(row.code, row.id);
  const missingCentres = centreRows.filter((c) => !centreIds.has(c.code));
  if (missingCentres.length) {
    const inserted = await sql`
      insert into examination.centres ${sql(missingCentres)}
      on conflict (code) do nothing
      returning id, code
    `;
    for (const row of inserted) centreIds.set(row.code, row.id);
  }
  await sql`
    update examination.centres c set name = v.name, address = v.address, district_id = v.district_id::uuid
    from (select * from unnest(${centreRows.map((c) => c.code)}::text[], ${centreRows.map((c) => c.name)}::text[],
      ${centreRows.map((c) => c.address)}::text[], ${centreRows.map((c) => c.district_id)}::text[]) as t(code, name, address, district_id)) v
    where c.code = v.code and (c.name <> v.name or c.address <> v.address or c.district_id <> v.district_id::uuid)
  `;
  log(`centres: ${centreIds.size}`);

  // Centre-shift seats (450 × 3 = 1350 rows, 918,000 seats)
  const csRows: Array<{ centre_id: string; shift_id: string; capacity: number; ground_floor_seats: number; scribe_seats: number }> = [];
  for (const c of centreRows) {
    const centreId = centreIds.get(c.code);
    if (!centreId) continue;
    for (const s of SHIFTS) {
      csRows.push({
        centre_id: centreId,
        shift_id: shiftIds.get(s.code)!,
        capacity: CENTRE_SHIFT_CAPACITY,
        ground_floor_seats: GROUND_FLOOR_SEATS,
        scribe_seats: SCRIBE_SEATS,
      });
    }
  }
  for (let i = 0; i < csRows.length; i += 500) {
    const chunk = csRows.slice(i, i + 500);
    await sql`
      insert into examination.centre_shifts ${sql(chunk)}
      on conflict (centre_id, shift_id) do nothing
    `;
  }
  const [{ count: csCount }] = await sql`select count(*)::int as count from examination.centre_shifts`;
  log(`centre-shift seats: ${csCount} rows, ${csCount * CENTRE_SHIFT_CAPACITY} seats`);

  // Departments + webhook endpoints
  const deptIds = new Map<string, string>();
  const existingDepts = await sql`select id, code from result.departments`;
  for (const row of existingDepts) deptIds.set(row.code, row.id);
  for (let i = 0; i < DEPARTMENT_NAMES.length; i++) {
    const code = `DEP${String(i + 1).padStart(2, "0")}`;
    let id = deptIds.get(code);
    if (!id) {
      const [row] = await sql`
        insert into result.departments (code, name, vacancies)
        values (${code}, ${DEPARTMENT_NAMES[i]}, ${VACANCIES_PER_DEPARTMENT})
        returning id
      `;
      id = row.id as string;
      deptIds.set(code, id!);
    } else {
      await sql`
        update result.departments set name = ${DEPARTMENT_NAMES[i]}, vacancies = ${VACANCIES_PER_DEPARTMENT}
        where id = ${id}::uuid
      `;
    }
    const endpointUrl = `${env().DEPARTMENT_SIM_URL}/sim/hook/${code}`;
    await sql`
      insert into notification.department_endpoints (department_id, name, url, secret, active)
      values (${id}::uuid, ${DEPARTMENT_NAMES[i]}, ${endpointUrl}, ${webhookSecretFor(code)}, true)
      on conflict (department_id) do update
        set name = excluded.name, url = excluded.url, secret = excluded.secret, active = true
    `;
  }
  log(`departments: ${deptIds.size} (+ signed webhook endpoints)`);

  return { districtIds, deptIds };
}

async function seedStaff(deptIds: Map<string, string>): Promise<void> {
  const sql = pg();
  const hash = await bcrypt.hash(PASSWORD, 10);
  for (const s of STAFF) {
    const departmentId = s.deptCode ? deptIds.get(s.deptCode) || null : null;
    await sql`
      insert into application.users (email, password_hash, name, role, department_id)
      values (${s.email}, ${hash}, ${s.name}, ${s.role}, ${departmentId})
      on conflict (email) do update
        set name = excluded.name, role = excluded.role, department_id = excluded.department_id,
            password_hash = excluded.password_hash
    `;
  }
  log(`staff accounts: ${STAFF.length} (password ${PASSWORD})`);
}

// ---------------------------------------------------------------------------
// Candidates through public HTTP
// ---------------------------------------------------------------------------

function candidateName(i: number): string {
  const first = FIRST_NAMES[i % FIRST_NAMES.length];
  const last = LAST_NAMES[(i * 7 + 3) % LAST_NAMES.length];
  return `${first} ${last}`;
}

function dobFor(i: number): string {
  const year = 1990 + (i % 12);
  const month = 1 + ((i * 5) % 12);
  const day = 1 + ((i * 11) % 27);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function phoneFor(i: number): string {
  return `+9198${String(10000000 + i * 137).slice(0, 8)}`;
}

function pickPreferences(i: number, districtIds: Map<string, string>) {
  const codes = Array.from(districtIds.keys()).sort();
  const n = codes.length;
  // First preference is skewed so some districts fill up and candidates spill
  // into their second/third choices (exercises the allocator).
  const first = (i * 7) % n;
  const second = (first + 1 + ((i * 3) % (n - 2))) % n;
  let third = (first + 2 + ((i * 5) % (n - 3))) % n;
  const used = new Set([first, second]);
  while (used.has(third)) third = (third + 1) % n;
  return [first, second, third].map((idx, pos) => ({
    districtId: districtIds.get(codes[idx])!,
    name: DISTRICT_NAMES[idx],
    priority: pos + 1,
  }));
}

async function ensureDemoCandidate(districtIds: Map<string, string>): Promise<void> {
  const email = "candidate@pariksha.local";
  const login = await api("/api/app/auth/login", { method: "POST", body: { email, password: PASSWORD } });
  let token: string;
  let applicationId: string;
  if (login.ok) {
    token = login.json.token;
    const mine = await api("/api/app/applications/me", { token });
    const app = mine.json?.application;
    if (app && app.status !== "DRAFT") {
      log("demo candidate already progressed past DRAFT; leaving as is");
      return;
    }
    applicationId = app.id;
  } else {
    const reg = await api("/api/app/auth/register", {
      method: "POST",
      body: { email, password: PASSWORD, name: "Aarav Sharma", dob: "1998-07-14", phone: "+919876543210" },
    });
    if (!reg.ok) throw new Error(`demo candidate register failed: ${reg.status} ${JSON.stringify(reg.json)}`);
    token = reg.json.token;
    applicationId = reg.json.application.id;
  }
  const prefs = pickPreferences(3, districtIds);
  await api(`/api/app/applications/${applicationId}`, {
    method: "PATCH",
    token,
    body: {
      personal: {
        fatherName: "Rajesh Sharma",
        gender: "Male",
        category: "General",
        education: "B.Tech, Computer Science",
        address: "42, Rajendra Nagar, Patna",
      },
    },
  });
  await api(`/api/app/applications/${applicationId}/preferences`, {
    method: "PUT",
    token,
    body: { preferences: prefs.map((p) => ({ districtId: p.districtId, districtName: p.name })) },
  });
  log("demo candidate ready (candidate@pariksha.local, DRAFT with details + preferences)");
}

type SeedOutcome = "skipped" | "confirmed";

async function ensureConfirmedCandidate(i: number, districtIds: Map<string, string>): Promise<SeedOutcome> {
  const email = `cand${String(i).padStart(3, "0")}@pariksha.local`;
  const name = candidateName(i + 5);
  const dob = dobFor(i);

  let login = await api("/api/app/auth/login", { method: "POST", body: { email, password: PASSWORD } });
  let token: string;
  let applicationId: string;

  if (login.ok) {
    token = login.json.token;
    const me = await api("/api/app/auth/me", { token });
    const app = me.json?.application;
    if (app && ["CONFIRMED", "ALLOCATED"].includes(app.status)) return "skipped";
    if (!app) throw new Error(`${email} exists without an application`);
    applicationId = app.id;
  } else {
    const reg = await api("/api/app/auth/register", {
      method: "POST",
      body: { email, password: PASSWORD, name, dob, phone: phoneFor(i) },
    });
    if (!reg.ok) throw new Error(`${email} register failed: ${reg.status} ${JSON.stringify(reg.json)}`);
    token = reg.json.token;
    applicationId = reg.json.application.id;
  }

  // Some candidates request a fee waiver (SC/ST/EWS/PWD/Ex-serviceman are auto-waived).
  const waiverCategory = i % 11 === 0 ? ["SC", "ST", "EWS", "PWD", "EX_SERVICEMAN"][(Math.floor(i / 11) % 5)] : null;
  const accessibility = waiverCategory === "PWD" || i % 50 === 0;
  const needsScribe = i % 100 === 0;
  const category = waiverCategory === "PWD" || waiverCategory === "EX_SERVICEMAN" ? "General" : waiverCategory || CATEGORIES[i % CATEGORIES.length];

  const patched = await api(`/api/app/applications/${applicationId}`, {
    method: "PATCH",
    token,
    body: {
      personal: {
        fatherName: `${LAST_NAMES[(i * 3) % LAST_NAMES.length]} ${LAST_NAMES[(i * 5) % LAST_NAMES.length]}`,
        gender: i % 2 === 0 ? "Male" : "Female",
        category,
        education: i % 3 === 0 ? "Graduate" : i % 3 === 1 ? "Post Graduate" : "Diploma",
        address: `${10 + (i % 90)}, ${DISTRICT_NAMES[(i * 7) % 30]} Road`,
      },
      accessibility,
      needsScribe: needsScribe || accessibility,
      waiverRequested: !!waiverCategory,
      waiverCategory,
    },
  });
  if (!patched.ok) throw new Error(`${email} patch failed: ${patched.status} ${JSON.stringify(patched.json)}`);

  const prefs = pickPreferences(i + 1, districtIds);
  const prefRes = await api(`/api/app/applications/${applicationId}/preferences`, {
    method: "PUT",
    token,
    body: { preferences: prefs.map((p) => ({ districtId: p.districtId, districtName: p.name })) },
  });
  if (!prefRes.ok) throw new Error(`${email} preferences failed: ${prefRes.status} ${JSON.stringify(prefRes.json)}`);

  const photoRes = await api(`/api/app/applications/${applicationId}/photo`, {
    method: "PUT",
    token,
    raw: makePhoto(i),
    contentType: "image/png",
  });
  if (!photoRes.ok) throw new Error(`${email} photo failed: ${photoRes.status} ${JSON.stringify(photoRes.json)}`);

  const submit = await api(`/api/app/applications/${applicationId}/submit`, { method: "POST", token, body: {} });
  if (!submit.ok) throw new Error(`${email} submit failed: ${submit.status} ${JSON.stringify(submit.json)}`);

  // Wait for the payment obligation to be created by the payment service.
  let obligationId: string | null = null;
  for (let attempt = 0; attempt < 100 && !obligationId; attempt++) {
    const mine = await api("/api/pay/obligations/mine", { token });
    const row = (mine.json?.obligations || []).find((o: any) => o.obligation?.purpose === "EXAM_FEE");
    if (row?.obligation?.id) obligationId = row.obligation.id;
    else await sleep(60);
  }
  if (!obligationId) throw new Error(`${email} obligation did not appear`);

  const ob = await api(`/api/pay/obligations/${obligationId}`, { token });
  if (ob.json?.obligation?.status === "PENDING") {
    const pay = await api(`/api/pay/obligations/${obligationId}/pay`, { method: "POST", token, body: {} });
    if (!pay.ok) throw new Error(`${email} pay failed: ${pay.status} ${JSON.stringify(pay.json)}`);
  }

  // Wait for confirmation (gateway callback -> payment.succeeded -> application.confirmed).
  for (let attempt = 0; attempt < 200; attempt++) {
    const me = await api("/api/app/auth/me", { token });
    const status = me.json?.application?.status;
    if (status === "CONFIRMED" || status === "ALLOCATED") return "confirmed";
    await sleep(60);
  }
  throw new Error(`${email} was not confirmed in time`);
}

async function runPool<T, R>(items: T[], concurrency: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  let completed = 0;
  const worker = async () => {
    for (;;) {
      const idx = next++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx], idx);
      completed += 1;
      if (completed % 25 === 0) log(`candidates confirmed: ${completed}/${items.length}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

export async function seedDemo(closeConnection = true): Promise<void> {
  log(`seed starting (exam ${EXAM_ID}, gateway ${BASE}, SEED_CANDIDATES=${SEED_CANDIDATES})`);
  const { districtIds, deptIds } = await seedReferenceData();
  await seedStaff(deptIds);

  if (!SEED_CANDIDATES) {
    log("SEED_CANDIDATES=0; skipping candidate population");
    if (closeConnection) await closeDb();
    return;
  }

  // Wait for services + workers to be reachable before using the HTTP flow.
  for (let attempt = 1; attempt <= 60; attempt++) {
    try {
      const res = await serviceFetch(env().APPLICATION_URL, "/health");
      const res2 = await serviceFetch(env().PAYMENT_URL, "/health");
      const res3 = await serviceFetch(env().EXAMINATION_URL, "/health");
      if (res.ok && res2.ok && res3.ok) break;
    } catch {
      // retry
    }
    if (attempt === 60) throw new Error("services are not reachable; start the stack before seeding");
    log("waiting for services to come up...");
    await sleep(1000);
  }

  await ensureDemoCandidate(districtIds);

  const items = Array.from({ length: SEED_CANDIDATES }, (_, idx) => idx + 1);
  const started = Date.now();
  const outcomes = await runPool(items, 8, (i) => ensureConfirmedCandidate(i, districtIds));
  const confirmed = outcomes.filter((o) => o === "confirmed").length;
  log(`seeded candidates: ${outcomes.length} (${confirmed} newly confirmed, ${outcomes.length - confirmed} already) in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  if (closeConnection) await closeDb();
}

if (process.argv[1]?.endsWith("scripts/seed.ts") || process.argv[1]?.endsWith("scripts/seed.js")) seedDemo().catch(async (err) => {
  // eslint-disable-next-line no-console
  console.error("[seed] failed", err);
  await closeDb().catch(() => undefined);
  process.exit(1);
});
