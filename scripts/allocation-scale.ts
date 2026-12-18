import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  planAllocation,
  type PlanCandidate,
  type PlanCentre,
} from "../services/examination/src/lib/plan";

const count = Number(process.env.ALLOCATION_SCALE || 900_000);
assert.ok(Number.isSafeInteger(count) && count > 0);
const centres: PlanCentre[] = Array.from({ length: 450 }, (_, i) => ({
  centreId: "centre-" + i,
  code: "C" + String(i).padStart(3, "0"),
  districtId: "D" + Math.floor(i / 15),
  status: "ACTIVE",
  shifts: Array.from({ length: 3 }, (_, j) => ({
    centreShiftId: i + ":" + j,
    shiftId: "S" + j,
    shiftCode: "S" + j,
    capacity: 680,
    groundFloorSeats: 20,
    scribeSeats: 10,
  })),
}));
const candidates: PlanCandidate[] = Array.from({ length: count }, (_, i) => ({
  applicationId: "ap-" + String(i).padStart(7, "0"),
  candidateId: "candidate-" + i,
  submittedAt: new Date(1700000000000 + i).toISOString(),
  preferences: [0, 1, 2].map((j) => ({
    districtId: "D" + ((i + j * 7) % 30),
    priority: j + 1,
  })),
  accessibility: Math.floor(i / 30) % 100 === 0,
  needsScribe: Math.floor(i / 30) % 200 === 0,
}));
function run(input: PlanCandidate[], centreInput: PlanCentre[]) {
  const started = performance.now();
  const plan = planAllocation(input, centreInput);
  assert.equal(plan.allocations.length + plan.unallocated.length, count);
  assert.equal(
    new Set(plan.allocations.map((a) => a.candidateId)).size,
    plan.allocations.length,
  );
  const hash = createHash("sha256");
  for (const a of plan.allocations)
    hash.update([a.candidateId, a.centreShiftId, a.seatNo].join(":") + "\n");
  for (const centre of centreInput)
    for (const shift of centre.shifts) {
      const usage = plan.usage[shift.centreShiftId];
      assert.ok(usage.allocated <= shift.capacity);
      assert.ok(usage.groundFloorAllocated <= shift.groundFloorSeats);
      assert.ok(usage.scribeAllocated <= shift.scribeSeats);
    }
  return {
    allocated: plan.allocations.length,
    unallocated: plan.unallocated.length,
    checksum: hash.digest("hex"),
    ms: Math.round(performance.now() - started),
  };
}
const first = run(candidates, centres);
const second = run([...candidates].reverse(), [...centres].reverse());
assert.equal(first.checksum, second.checksum);
assert.equal(first.allocated, second.allocated);
console.log(
  JSON.stringify(
    {
      candidates: count,
      centres: centres.length,
      first,
      second,
      deterministic: true,
    },
    null,
    2,
  ),
);
