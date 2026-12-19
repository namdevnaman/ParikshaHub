import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { PNG } from "pngjs";
import QRCode from "qrcode";
import {
  ApiError,
  asyncHandler,
  badRequest,
  createApp,
  env,
  getLogger,
  notFound,
  sha256,
} from "@ph/core";
import { packBatch } from "@ph/assessment-service/sheets";

/**
 * Examination-hub simulator. Builds PHB1 scan batches (QR-coded answer-sheet
 * PNGs + envelope metadata), pushes them through the real resumable multipart
 * upload API, and can simulate a broken connection mid-upload.
 */
const logger = getLogger("hub-sim");
const port = Number(process.env.PORT || 4102);
const TOTAL_QUESTIONS = 150;

type SheetKind = "valid" | "unreadable" | "corrupt" | "mismatch";

interface SheetSpec {
  candidateId: string;
  applicationId: string;
  responses?: string;
  kind?: SheetKind;
}

interface UploadSpec {
  hubId: string;
  batchKey: string;
  centreId: string;
  shiftId: string;
  sheets: SheetSpec[];
  partSize?: number;
  failAfterParts?: number;
  token?: string;
}

interface StoredJob {
  key: string;
  hubId: string;
  batchKey: string;
  spec: UploadSpec;
  buffer: Buffer;
  parts: Buffer[];
  state: "NEW" | "BROKEN" | "COMPLETED";
  uploadId: string | null;
  batchId: string | null;
  lastResult: any;
}

const jobs = new Map<string, StoredJob>();

const uploadSchema = z.object({
  hubId: z.string().min(1).max(64),
  batchKey: z.string().min(1).max(160),
  centreId: z.string().uuid(),
  shiftId: z.string().uuid(),
  sheets: z
    .array(
      z.object({
        candidateId: z.string().uuid(),
        applicationId: z.string().uuid(),
        responses: z.string().max(200).optional(),
        kind: z.enum(["valid", "unreadable", "corrupt", "mismatch"]).optional(),
      }),
    )
    .min(1)
    .max(4000),
  partSize: z.number().int().min(1024).max(64 * 1024 * 1024).optional(),
  failAfterParts: z.number().int().min(0).max(100000).optional(),
  token: z.string().optional(),
});

const resumeSchema = z.object({
  hubId: z.string().min(1).max(64),
  batchKey: z.string().min(1).max(160),
  token: z.string().optional(),
});

function blankPng(varyWith = ""): Buffer {
  // Real blank scans never share identical bytes (sensor noise); vary the
  // shade slightly so distinct sheets keep distinct checksums while still
  // containing no decodable QR.
  let h = 0;
  for (const ch of varyWith) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const shade = 240 + (h % 12);
  const png = new PNG({ width: 260, height: 260 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = shade + 8;
    png.data[i + 1] = shade + 6;
    png.data[i + 2] = shade + 1;
    png.data[i + 3] = 255;
  }
  png.data[(h % 997) * 4] = shade - 30;
  return PNG.sync.write(png);
}

function normaliseResponses(raw: string | undefined): string {
  return (raw || "")
    .toUpperCase()
    .replace(/[^A-D-]/g, "-")
    .padEnd(TOTAL_QUESTIONS, "-")
    .slice(0, TOTAL_QUESTIONS);
}

async function qrSheetPng(payload: string): Promise<Buffer> {
  return QRCode.toBuffer(payload, {
    type: "png",
    width: 480,
    margin: 2,
    errorCorrectionLevel: "M",
  });
}

async function buildBatchBuffer(spec: UploadSpec): Promise<Buffer> {
  const records = await Promise.all(
    spec.sheets.map(async (sheet) => {
      const kind: SheetKind = sheet.kind || "valid";
      const meta = {
        candidateId: sheet.candidateId,
        applicationId: sheet.applicationId,
        shiftId: spec.shiftId,
        centreId: spec.centreId,
      };
      let png: Buffer;
      if (kind === "corrupt") {
        png = Buffer.from(`not-a-png::${sheet.candidateId}::${randomBytes(16).toString("hex")}`);
      } else if (kind === "unreadable") {
        png = blankPng(sheet.candidateId + ":" + randomBytes(4).toString("hex"));
      } else {
        const payload = {
          v: 1,
          cid: sheet.candidateId,
          aid: sheet.applicationId,
          sid: spec.shiftId,
          centre: kind === "mismatch" ? randomUUID() : spec.centreId,
          ans: normaliseResponses(sheet.responses),
        };
        png = await qrSheetPng(JSON.stringify(payload));
      }
      return { meta, png };
    }),
  );
  return packBatch(records);
}

function splitParts(buffer: Buffer, partSize: number): Buffer[] {
  const parts: Buffer[] = [];
  for (let offset = 0; offset < buffer.length; offset += partSize) {
    parts.push(buffer.subarray(offset, Math.min(offset + partSize, buffer.length)));
  }
  return parts;
}

// ---------------------------------------------------------------------------
// Authentication against the application service (scanning operator)
// ---------------------------------------------------------------------------

let cachedToken: string | null = null;

async function operatorToken(override?: string): Promise<string> {
  if (override) return override;
  if (cachedToken) return cachedToken;
  const email = process.env.HUB_SIM_EMAIL || "scan@pariksha.local";
  const password = process.env.HUB_SIM_PASSWORD || "Pariksha@2026";
  const res = await fetch(`${env().APPLICATION_URL}/api/app/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`hub-sim operator login failed with ${res.status}`);
  const body = (await res.json()) as { token?: string };
  if (!body.token) throw new Error("hub-sim operator login returned no token");
  cachedToken = body.token;
  return body.token;
}

async function readError(res: Response): Promise<string> {
  try {
    const text = await res.text();
    try {
      const parsed = JSON.parse(text) as { message?: string; error?: string };
      return parsed.message || parsed.error || text.slice(0, 300);
    } catch {
      return text.slice(0, 300);
    }
  } catch {
    return `HTTP ${res.status}`;
  }
}

async function assessmentCall(
  path: string,
  init: RequestInit,
  tokenOverride?: string,
): Promise<Response> {
  const token = await operatorToken(tokenOverride);
  const make = (bearer: string) =>
    fetch(`${env().ASSESSMENT_URL}${path}`, {
      ...init,
      headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${bearer}` },
      signal: AbortSignal.timeout(120_000),
    });
  let res = await make(token);
  if (res.status === 401 && !tokenOverride) {
    cachedToken = null;
    const fresh = await operatorToken();
    res = await make(fresh);
  }
  return res;
}

async function ensureJob(spec: UploadSpec): Promise<StoredJob> {
  const key = `${spec.hubId}::${spec.batchKey}`;
  const existing = jobs.get(key);
  if (existing) return existing;
  const buffer = await buildBatchBuffer(spec);
  const partSize = spec.partSize ?? 128 * 1024;
  const job: StoredJob = {
    key,
    hubId: spec.hubId,
    batchKey: spec.batchKey,
    spec,
    buffer,
    parts: splitParts(buffer, partSize),
    state: "NEW",
    uploadId: null,
    batchId: null,
    lastResult: null,
  };
  jobs.set(key, job);
  return job;
}

async function performUpload(
  job: StoredJob,
  opts: { token?: string; failAfterParts?: number } = {},
): Promise<any> {
  const spec = job.spec;
  const initRes = await assessmentCall(
    "/api/assess/uploads/init",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        hubId: job.hubId,
        batchKey: job.batchKey,
        centreId: spec.centreId,
        shiftId: spec.shiftId,
        fileName: `${job.batchKey}.phb`,
        totalSize: job.buffer.length,
        checksum: sha256(job.buffer),
        contentType: "application/octet-stream",
      }),
    },
    opts.token,
  );
  if (!initRes.ok) {
    throw new ApiError(502, "ASSESSMENT_UPLOAD_INIT_FAILED", await readError(initRes));
  }
  const init = (await initRes.json()) as any;
  const uploadId = String(init.uploadId);
  job.uploadId = uploadId;

  if (init.completed) {
    job.state = "COMPLETED";
    job.batchId = init.batchId || null;
    job.lastResult = {
      uploadId,
      batchId: job.batchId,
      status: "COMPLETED",
      deduped: true,
      duplicateUpload: true,
      partsUploaded: job.parts.length,
      partsTotal: job.parts.length,
      bytes: job.buffer.length,
      sheetCount: spec.sheets.length,
      checksum: sha256(job.buffer),
    };
    return job.lastResult;
  }

  const already = new Set<number>(
    ((init.uploadedParts || []) as Array<{ partNumber: number }>).map((p) => Number(p.partNumber)),
  );
  let uploadedThisCall = 0;
  for (let n = 1; n <= job.parts.length; n++) {
    if (already.has(n)) continue;
    if (opts.failAfterParts !== undefined && uploadedThisCall >= opts.failAfterParts) {
      job.state = "BROKEN";
      job.lastResult = {
        uploadId,
        batchId: null,
        status: "BROKEN",
        simulatedFailure: true,
        partsUploaded: already.size + uploadedThisCall,
        partsTotal: job.parts.length,
        bytesUploaded: uploadedThisCall,
        sheetCount: spec.sheets.length,
      };
      return job.lastResult;
    }
    const part = job.parts[n - 1];
    const putRes = await assessmentCall(
      `/api/assess/uploads/${uploadId}/parts/${n}`,
      {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: part as any,
      },
      opts.token,
    );
    if (!putRes.ok) {
      throw new ApiError(502, "ASSESSMENT_UPLOAD_PART_FAILED", await readError(putRes), {
        partNumber: n,
      });
    }
    uploadedThisCall += 1;
  }

  const completeRes = await assessmentCall(
    `/api/assess/uploads/${uploadId}/complete`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    },
    opts.token,
  );
  if (!completeRes.ok) {
    throw new ApiError(502, "ASSESSMENT_UPLOAD_COMPLETE_FAILED", await readError(completeRes));
  }
  const complete = (await completeRes.json()) as any;
  job.state = "COMPLETED";
  job.batchId = complete.batch?.id || null;
  job.lastResult = {
    uploadId,
    batchId: job.batchId,
    uploadStatus: complete.upload?.status || "RECEIVED",
    status: "COMPLETED",
    deduped: !!complete.deduped,
    resumed: already.size > 0,
    resumedFromPart: already.size,
    partsUploaded: already.size + uploadedThisCall,
    partsTotal: job.parts.length,
    bytes: job.buffer.length,
    sheetCount: spec.sheets.length,
    checksum: sha256(job.buffer),
  };
  logger.info(
    { hubId: job.hubId, batchKey: job.batchKey, uploadId, batchId: job.batchId, parts: job.parts.length },
    "hub batch uploaded",
  );
  return job.lastResult;
}

// ---------------------------------------------------------------------------
// HTTP API
// ---------------------------------------------------------------------------

const app = createApp("hub-sim");

app.post(
  "/sim/upload",
  asyncHandler(async (req, res) => {
    const parsed = uploadSchema.safeParse(req.body);
    if (!parsed.success) {
      throw badRequest("Invalid upload request", parsed.error.issues);
    }
    const spec = parsed.data as UploadSpec;
    const job = await ensureJob(spec);
    const result = await performUpload(job, {
      token: spec.token,
      failAfterParts: spec.failAfterParts,
    });
    res.status(result.status === "BROKEN" ? 200 : 201).json(result);
  }),
);

app.post(
  "/sim/resume",
  asyncHandler(async (req, res) => {
    const parsed = resumeSchema.safeParse(req.body);
    if (!parsed.success) throw badRequest("Invalid resume request", parsed.error.issues);
    const job = jobs.get(`${parsed.data.hubId}::${parsed.data.batchKey}`);
    if (!job) throw notFound("No upload job is stored for that hubId + batchKey");
    const result = await performUpload(job, { token: parsed.data.token });
    res.json(result);
  }),
);

app.get("/sim/jobs", (_req, res) => {
  res.json({
    jobs: Array.from(jobs.values()).map((j) => ({
      key: j.key,
      hubId: j.hubId,
      batchKey: j.batchKey,
      centreId: j.spec.centreId,
      shiftId: j.spec.shiftId,
      state: j.state,
      uploadId: j.uploadId,
      batchId: j.batchId,
      partsTotal: j.parts.length,
      bytes: j.buffer.length,
      sheetCount: j.spec.sheets.length,
      lastResult: j.lastResult,
    })),
  });
});

app.get("/sim/state", (_req, res) => {
  res.json({
    jobCount: jobs.size,
    bytesPrepared: Array.from(jobs.values()).reduce((acc, j) => acc + j.buffer.length, 0),
    jobs: Array.from(jobs.values()).map((j) => ({
      key: j.key,
      state: j.state,
      uploadId: j.uploadId,
      batchId: j.batchId,
      sheets: j.spec.sheets.length,
    })),
  });
});

app.post("/sim/reset", (_req, res) => {
  jobs.clear();
  res.json({ ok: true });
});

app.listen(port, () => {
  logger.info({ port }, "hub simulator listening");
});
