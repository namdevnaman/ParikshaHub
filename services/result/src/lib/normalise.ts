import Decimal from "decimal.js";
import { hashCanonical } from "@ph/core";

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export interface RawCandidateRow {
  candidateId: string;
  applicationId: string;
  shiftId: string;
  rawQuarters: number;
  wrong: number;
  dob: string;
}

export interface NormalisationOverride {
  shiftId: string;
  mean?: string | number;
  stddev?: string | number;
}

export interface ShiftStatResult {
  shiftId: string;
  mean: string;
  stddev: string;
  candidateCount: number;
}

export interface MeritComputedEntry {
  candidateId: string;
  applicationId: string;
  shiftId: string;
  rawQuarters: number;
  rawScore: string;
  normalisedScore: string;
  wrong: number;
  dob: string;
  rank: number;
  selected: boolean;
  departmentId: string | null;
}

export interface DepartmentSpec {
  id: string;
  code: string;
  vacancies: number;
}

export interface NormalisationResult {
  overallMean: string;
  overallStddev: string;
  candidateCount: number;
  shiftStats: ShiftStatResult[];
  entries: MeritComputedEntry[];
  checksum: string;
  inputHash: string;
}

const FOUR_PLACES = new Decimal("0.0001");
const TWO_PLACES = new Decimal("0.01");

function q4(value: Decimal): string {
  return value.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);
}

function q2(value: Decimal): string {
  return value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

/**
 * Deterministic normalisation:
 *  - per shift: population mean and standard deviation of raw marks (1 mark = 4 quarters)
 *  - overall: candidate-weighted mean and standard deviation across all shifts
 *  - normalised = (raw - shiftMean) / shiftStd * overallStd + overallMean
 *  - stats are rounded to 4 dp before use so a rebuild from stored history is exact
 *  - a shift with zero variance is placed at the overall mean
 * Marks stay in integer quarter-pre-units internally; every emitted value is a fixed decimal string.
 */
export function normaliseScores(
  rows: RawCandidateRow[],
  departments: DepartmentSpec[],
  overrides: NormalisationOverride[] = [],
): NormalisationResult {
  const sorted = [...rows].sort((a, b) =>
    a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0,
  );
  const byShift = new Map<string, RawCandidateRow[]>();
  for (const row of sorted) {
    const list = byShift.get(row.shiftId) || [];
    list.push(row);
    byShift.set(row.shiftId, list);
  }
  const overrideByShift = new Map(overrides.map((o) => [o.shiftId, o]));

  const n = sorted.length;
  const allRaw = sorted.map((r) => new Decimal(r.rawQuarters).div(4));
  const overallMeanRaw = n ? allRaw.reduce((a, b) => a.add(b), new Decimal(0)).div(n) : new Decimal(0);
  const overallVarianceRaw = n
    ? allRaw.reduce((acc, x) => acc.add(x.sub(overallMeanRaw).pow(2)), new Decimal(0)).div(n)
    : new Decimal(0);
  const overallMean = new Decimal(q4(overallMeanRaw));
  const overallStd = new Decimal(q4(overallVarianceRaw.sqrt()));

  const shiftIds = Array.from(byShift.keys()).sort();
  const shiftStats: ShiftStatResult[] = [];
  const statsByShift = new Map<string, { mean: Decimal; stddev: Decimal }>();

  for (const shiftId of shiftIds) {
    const list = byShift.get(shiftId)!;
    const values = list.map((r) => new Decimal(r.rawQuarters).div(4));
    const meanRaw = values.reduce((a, b) => a.add(b), new Decimal(0)).div(values.length);
    const varianceRaw = values
      .reduce((acc, x) => acc.add(x.sub(meanRaw).pow(2)), new Decimal(0))
      .div(values.length);
    const override = overrideByShift.get(shiftId);
    const mean = new Decimal(
      q4(override?.mean !== undefined ? new Decimal(override.mean) : meanRaw),
    );
    const stddev = new Decimal(
      q4(override?.stddev !== undefined ? new Decimal(override.stddev) : varianceRaw.sqrt()),
    );
    statsByShift.set(shiftId, { mean, stddev });
    shiftStats.push({
      shiftId,
      mean: mean.toFixed(4),
      stddev: stddev.toFixed(4),
      candidateCount: list.length,
    });
  }

  const normByCandidate = new Map<string, string>();
  const rawByCandidate = new Map<string, string>();
  for (const row of sorted) {
    const raw = new Decimal(row.rawQuarters).div(4);
    const stats = statsByShift.get(row.shiftId)!;
    let normalised: Decimal;
    if (stats.stddev.isZero()) {
      normalised = overallMean;
    } else if (overallStd.isZero()) {
      normalised = overallMean;
    } else {
      normalised = raw.sub(stats.mean).div(stats.stddev).mul(overallStd).add(overallMean);
    }
    rawByCandidate.set(row.candidateId, q2(raw));
    normByCandidate.set(row.candidateId, q2(normalised));
  }

  // Merit order: normalised marks desc, fewer wrong answers, earlier date of birth, then id.
  const ordered = [...sorted].sort((a, b) => {
    const na = new Decimal(normByCandidate.get(a.candidateId)!);
    const nb = new Decimal(normByCandidate.get(b.candidateId)!);
    if (!na.eq(nb)) return nb.comparedTo(na);
    if (a.wrong !== b.wrong) return a.wrong - b.wrong;
    const da = a.dob || "9999-12-31";
    const db = b.dob || "9999-12-31";
    if (da !== db) return da < db ? -1 : 1;
    return a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0;
  });

  const deptOrder = [...departments].sort((a, b) =>
    a.code < b.code ? -1 : a.code > b.code ? 1 : 0,
  );
  const remaining = new Map(deptOrder.map((d) => [d.id, d.vacancies]));
  let deptCursor = 0;
  const totalPosts = deptOrder.reduce((acc, d) => acc + d.vacancies, 0);

  const entries: MeritComputedEntry[] = ordered.map((row, index) => {
    const rank = index + 1;
    let selected = false;
    let departmentId: string | null = null;
    if (rank <= totalPosts) {
      while (deptCursor < deptOrder.length && (remaining.get(deptOrder[deptCursor].id) || 0) <= 0) {
        deptCursor += 1;
      }
      const dept = deptOrder[deptCursor];
      if (dept) {
        selected = true;
        departmentId = dept.id;
        remaining.set(dept.id, (remaining.get(dept.id) || 0) - 1);
      }
    }
    return {
      candidateId: row.candidateId,
      applicationId: row.applicationId,
      shiftId: row.shiftId,
      rawQuarters: row.rawQuarters,
      rawScore: rawByCandidate.get(row.candidateId)!,
      normalisedScore: normByCandidate.get(row.candidateId)!,
      wrong: row.wrong,
      dob: row.dob || "9999-12-31",
      rank,
      selected,
      departmentId,
    };
  });

  const checksum = meritChecksum(entries);
  const inputHash = hashCanonical({
    rule: "norm-v1",
    rows: sorted.map((r) => ({
      candidateId: r.candidateId,
      shiftId: r.shiftId,
      rawQuarters: r.rawQuarters,
      wrong: r.wrong,
      dob: r.dob,
    })),
    overrides: [...overrides]
      .map((o) => ({
        shiftId: o.shiftId,
        mean: o.mean !== undefined ? new Decimal(o.mean).toFixed(4) : null,
        stddev: o.stddev !== undefined ? new Decimal(o.stddev).toFixed(4) : null,
      }))
      .sort((a, b) => (a.shiftId < b.shiftId ? -1 : 1)),
    departments: deptOrder.map((d) => ({ id: d.id, code: d.code, vacancies: d.vacancies })),
  });

  return {
    overallMean: overallMean.toFixed(4),
    overallStddev: overallStd.toFixed(4),
    candidateCount: n,
    shiftStats,
    entries,
    checksum,
    inputHash,
  };
}

export function meritChecksum(entries: MeritComputedEntry[]): string {
  return hashCanonical(
    entries.map((e) => ({
      candidateId: e.candidateId,
      applicationId: e.applicationId,
      shiftId: e.shiftId,
      rawQuarters: e.rawQuarters,
      rawScore: e.rawScore,
      normalisedScore: e.normalisedScore,
      wrong: e.wrong,
      dob: e.dob,
      rank: e.rank,
      selected: e.selected,
      departmentId: e.departmentId,
    })),
  );
}

export interface EntryLike {
  candidateId: string;
  applicationId: string;
  shiftId: string;
  rank: number;
  rawScore: string;
  normalisedScore: string;
  wrong: number;
  selected: boolean;
  departmentId: string | null;
}

export interface RevisionDiff {
  added: string[];
  removed: string[];
  scoreChanged: string[];
  rankChanged: string[];
  selectionChanged: string[];
  departmentChanged: string[];
  affectedCandidateIds: string[];
  affectedDepartmentIds: string[];
}

/** Field-level diff between two materialised result entry sets. */
export function diffEntries(previous: EntryLike[], next: EntryLike[]): RevisionDiff {
  const prevMap = new Map(previous.map((e) => [e.candidateId, e]));
  const nextMap = new Map(next.map((e) => [e.candidateId, e]));
  const diff: RevisionDiff = {
    added: [],
    removed: [],
    scoreChanged: [],
    rankChanged: [],
    selectionChanged: [],
    departmentChanged: [],
    affectedCandidateIds: [],
    affectedDepartmentIds: [],
  };
  const affected = new Set<string>();
  const departments = new Set<string>();
  for (const e of next) {
    const p = prevMap.get(e.candidateId);
    if (!p) {
      diff.added.push(e.candidateId);
      affected.add(e.candidateId);
      if (e.selected && e.departmentId) departments.add(e.departmentId);
      continue;
    }
    if (new Decimal(p.normalisedScore).toFixed(2) !== new Decimal(e.normalisedScore).toFixed(2) || new Decimal(p.rawScore).toFixed(2) !== new Decimal(e.rawScore).toFixed(2)) {
      diff.scoreChanged.push(e.candidateId);
      affected.add(e.candidateId);
    }
    if (p.rank !== e.rank) {
      diff.rankChanged.push(e.candidateId);
      affected.add(e.candidateId);
    }
    if (p.selected !== e.selected) {
      diff.selectionChanged.push(e.candidateId);
      affected.add(e.candidateId);
    }
    if ((p.departmentId || null) !== (e.departmentId || null)) {
      diff.departmentChanged.push(e.candidateId);
      affected.add(e.candidateId);
    }
    if (p.selected && p.departmentId) departments.add(p.departmentId);
    if (e.selected && e.departmentId) departments.add(e.departmentId);
  }
  for (const p of previous) {
    if (!nextMap.has(p.candidateId)) {
      diff.removed.push(p.candidateId);
      affected.add(p.candidateId);
      if (p.selected && p.departmentId) departments.add(p.departmentId);
    }
  }
  diff.affectedCandidateIds = Array.from(affected).sort();
  diff.affectedDepartmentIds = Array.from(departments).sort();
  return diff;
}
