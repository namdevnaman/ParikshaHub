import jsQR from "jsqr";
import { PNG } from "pngjs";
import { TOTAL_QUESTIONS } from "./scoring";

export const BATCH_MAGIC = Buffer.from("PHB1", "ascii");

export interface SheetMeta {
  candidateId: string;
  applicationId: string;
  shiftId: string;
  centreId: string;
}

export interface SheetQrPayload {
  v: 1;
  cid: string;
  aid: string;
  sid: string;
  centre: string;
  ans: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ANSWER_RE = new RegExp(`^[A-D-]{${TOTAL_QUESTIONS}}$`);

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/**
 * Batch container: "PHB1" followed by records of
 *   [u32 metaLen][meta JSON][u32 pngLen][PNG bytes]
 * Envelope metadata lets a corrupt PNG still be attributed to its candidate.
 */
export function packBatch(records: Array<{ meta: SheetMeta; png: Buffer }>): Buffer {
  const parts: Buffer[] = [BATCH_MAGIC];
  for (const record of records) {
    const meta = Buffer.from(JSON.stringify(record.meta), "utf8");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(meta.length, 0);
    const pngLen = Buffer.alloc(4);
    pngLen.writeUInt32BE(record.png.length, 0);
    parts.push(len, meta, pngLen, record.png);
  }
  return Buffer.concat(parts);
}

export interface UnpackedRecord {
  index: number;
  meta: SheetMeta | null;
  metaError?: string;
  png: Buffer;
}

export function unpackBatch(buffer: Buffer): UnpackedRecord[] {
  if (buffer.length < 4 || !buffer.subarray(0, 4).equals(BATCH_MAGIC)) {
    throw new Error("Not a ParikshaHub scan batch (bad magic)");
  }
  const records: UnpackedRecord[] = [];
  let offset = 4;
  let index = 0;
  while (offset + 4 <= buffer.length) {
    const metaLen = buffer.readUInt32BE(offset);
    offset += 4;
    if (offset + metaLen + 4 > buffer.length) break;
    const metaBuf = buffer.subarray(offset, offset + metaLen);
    offset += metaLen;
    const pngLen = buffer.readUInt32BE(offset);
    offset += 4;
    if (offset + pngLen > buffer.length) {
      records.push({
        index,
        meta: null,
        metaError: "truncated record",
        png: buffer.subarray(offset),
      });
      break;
    }
    const png = Buffer.from(buffer.subarray(offset, offset + pngLen));
    offset += pngLen;
    let meta: SheetMeta | null = null;
    let metaError: string | undefined;
    try {
      const parsed = JSON.parse(metaBuf.toString("utf8"));
      if (
        isUuid(parsed.candidateId) &&
        isUuid(parsed.applicationId) &&
        isUuid(parsed.shiftId) &&
        isUuid(parsed.centreId)
      ) {
        meta = {
          candidateId: parsed.candidateId,
          applicationId: parsed.applicationId,
          shiftId: parsed.shiftId,
          centreId: parsed.centreId,
        };
      } else {
        metaError = "envelope metadata is missing valid ids";
      }
    } catch {
      metaError = "envelope metadata is not valid JSON";
    }
    records.push({ index, meta, metaError, png });
    index += 1;
  }
  return records;
}

export type QrDecodeResult =
  | { ok: true; payload: SheetQrPayload }
  | { ok: false; reason: "corrupt_image" | "unreadable_qr" | "invalid_qr_payload"; detail: string };

export function decodeSheetPng(pngBuffer: Buffer): QrDecodeResult {
  let png: PNG;
  try {
    png = PNG.sync.read(pngBuffer);
  } catch (err) {
    return { ok: false, reason: "corrupt_image", detail: (err as Error).message || "PNG decode failed" };
  }
  try {
    const rgba = new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.byteLength);
    const code = jsQR(rgba, png.width, png.height, { inversionAttempts: "dontInvert" });
    if (!code || !code.data) {
      return { ok: false, reason: "unreadable_qr", detail: "No QR code found in sheet image" };
    }
    let parsed: any;
    try {
      parsed = JSON.parse(code.data);
    } catch {
      return { ok: false, reason: "invalid_qr_payload", detail: "QR payload is not JSON" };
    }
    if (
      parsed?.v !== 1 ||
      !isUuid(parsed.cid) ||
      !isUuid(parsed.aid) ||
      !isUuid(parsed.sid) ||
      !isUuid(parsed.centre) ||
      typeof parsed.ans !== "string" ||
      !ANSWER_RE.test(parsed.ans)
    ) {
      return { ok: false, reason: "invalid_qr_payload", detail: "QR payload failed validation" };
    }
    return {
      ok: true,
      payload: {
        v: 1,
        cid: parsed.cid,
        aid: parsed.aid,
        sid: parsed.sid,
        centre: parsed.centre,
        ans: parsed.ans,
      },
    };
  } catch (err) {
    return { ok: false, reason: "unreadable_qr", detail: (err as Error).message || "QR decode failed" };
  }
}
