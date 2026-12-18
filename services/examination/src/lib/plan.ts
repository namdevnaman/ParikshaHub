export interface PlanCandidate {
  applicationId: string;
  candidateId: string;
  submittedAt: string;
  preferences: { districtId: string; priority: number }[];
  accessibility: boolean;
  needsScribe: boolean;
}

export interface PlanShift {
  centreShiftId: string;
  shiftId: string;
  shiftCode: string;
  capacity: number;
  groundFloorSeats: number;
  scribeSeats: number;
}

export interface PlanCentre {
  centreId: string;
  code: string;
  districtId: string;
  status: "ACTIVE" | "CANCELLED";
  shifts: PlanShift[];
}

export interface ShiftUsage {
  allocated: number;
  groundFloorAllocated: number;
  scribeAllocated: number;
  nextSeatNo: number;
}

export interface PlannedAllocation {
  applicationId: string;
  candidateId: string;
  centreId: string;
  centreShiftId: string;
  districtId: string;
  seatNo: number;
  preferenceRank: number;
  accessibilitySatisfied: boolean;
}

export interface UnallocatedCandidate {
  applicationId: string;
  candidateId: string;
  reason: "NO_SEAT_IN_PREFERENCES";
  preferredDistricts: string[];
}

export interface PlanResult {
  allocations: PlannedAllocation[];
  unallocated: UnallocatedCandidate[];
  usage: Record<string, ShiftUsage>;
}

function compareStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Pure, deterministic planner.
 *
 * Order: candidate submission time (then application id), district preference
 * rank, centre code (then id), shift code (then id). First fit wins. Same input
 * always produces the same plan; no clock, randomness or hash-map order leaks in.
 *
 * `initialUsage` lets a partial reallocation keep every seat that is already
 * occupied and only fill the remaining capacity.
 */
export function planAllocation(
  candidates: PlanCandidate[],
  centres: PlanCentre[],
  initialUsage: Record<string, ShiftUsage> = {},
): PlanResult {
  const usage: Record<string, ShiftUsage> = {};
  for (const centre of centres) {
    for (const shift of centre.shifts) {
      const existing = initialUsage[shift.centreShiftId];
      usage[shift.centreShiftId] = existing
        ? { ...existing }
        : { allocated: 0, groundFloorAllocated: 0, scribeAllocated: 0, nextSeatNo: 1 };
    }
  }

  const activeCentres = centres
    .filter((c) => c.status === "ACTIVE")
    .map((c) => ({ ...c }))
    .sort((a, b) => compareStr(a.code, b.code) || compareStr(a.centreId, b.centreId));

  const byDistrict = new Map<string, PlanCentre[]>();
  for (const centre of activeCentres) {
    const list = byDistrict.get(centre.districtId) || [];
    list.push(centre);
    byDistrict.set(centre.districtId, list);
  }
  for (const list of byDistrict.values()) {
    for (const centre of list) {
      centre.shifts = centre.shifts
        .slice()
        .sort(
          (a, b) => compareStr(a.shiftCode, b.shiftCode) || compareStr(a.centreShiftId, b.centreShiftId),
        );
    }
  }

  const ordered = candidates
    .slice()
    .sort(
      (a, b) =>
        Date.parse(a.submittedAt) - Date.parse(b.submittedAt) ||
        compareStr(a.applicationId, b.applicationId),
    );

  const allocations: PlannedAllocation[] = [];
  const unallocated: UnallocatedCandidate[] = [];

  for (const candidate of ordered) {
    const prefs = candidate.preferences
      .slice()
      .sort((a, b) => a.priority - b.priority || compareStr(a.districtId, b.districtId));
    let placed = false;

    for (const pref of prefs) {
      const centresInDistrict = byDistrict.get(pref.districtId) || [];
      for (const centre of centresInDistrict) {
        for (const shift of centre.shifts) {
          const u = usage[shift.centreShiftId];
          if (u.allocated >= shift.capacity) continue;
          if (candidate.accessibility && u.groundFloorAllocated >= shift.groundFloorSeats) continue;
          if (candidate.needsScribe && u.scribeAllocated >= shift.scribeSeats) continue;

          const seatNo = u.nextSeatNo;
          u.nextSeatNo += 1;
          u.allocated += 1;
          if (candidate.accessibility) u.groundFloorAllocated += 1;
          if (candidate.needsScribe) u.scribeAllocated += 1;

          allocations.push({
            applicationId: candidate.applicationId,
            candidateId: candidate.candidateId,
            centreId: centre.centreId,
            centreShiftId: shift.centreShiftId,
            districtId: centre.districtId,
            seatNo,
            preferenceRank: pref.priority,
            accessibilitySatisfied: candidate.accessibility,
          });
          placed = true;
          break;
        }
        if (placed) break;
      }
      if (placed) break;
    }

    if (!placed) {
      unallocated.push({
        applicationId: candidate.applicationId,
        candidateId: candidate.candidateId,
        reason: "NO_SEAT_IN_PREFERENCES",
        preferredDistricts: prefs.map((p) => p.districtId),
      });
    }
  }

  return { allocations, unallocated, usage };
}

export function usedSeats(usage: Record<string, ShiftUsage>) {
  let allocated = 0;
  let groundFloor = 0;
  let scribe = 0;
  for (const u of Object.values(usage)) {
    allocated += u.allocated;
    groundFloor += u.groundFloorAllocated;
    scribe += u.scribeAllocated;
  }
  return { allocated, groundFloor, scribe };
}
