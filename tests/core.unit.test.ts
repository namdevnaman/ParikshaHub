import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import {
  planAllocation,
  type PlanCandidate,
  type PlanCentre,
} from "../services/examination/src/lib/plan";
import {
  scoreResponses,
  validateKeyQuestions,
} from "../services/assessment/src/lib/scoring";
import { normaliseScores } from "../services/result/src/lib/normalise";
import { packBatch, unpackBatch } from "../services/assessment/src/lib/sheets";
const questions = Array.from({ length: 150 }, (_, i) => ({
  questionNo: i + 1,
  acceptedAnswers: ["A"],
  dropped: i === 149,
}));
describe("quarter-mark scoring", () => {
  it("uses the PDF marking rules", () => {
    const result = scoreResponses(
      "A".repeat(100) + "B".repeat(30) + "-".repeat(20),
      questions,
    );
    expect(result).toEqual({
      rawQuarters: 374,
      rawScore: 93.5,
      correct: 100,
      wrong: 30,
      blank: 19,
      dropped: 1,
    });
  });
  it("accepts alternative answers and always scores dropped questions", () => {
    const key = [
      { questionNo: 1, acceptedAnswers: ["A", "B"], dropped: false },
      { questionNo: 2, acceptedAnswers: [], dropped: true },
    ];
    expect(scoreResponses("B-", key, 2).rawScore).toBe(2);
  });
  it("rejects incomplete keys", () =>
    expect(validateKeyQuestions(questions.slice(1))).not.toHaveLength(0));
  it("preserves scoring conservation for random sheets", () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom("A", "B", "C", "D", "-"), {
          minLength: 150,
          maxLength: 150,
        }),
        (answers) => {
          const r = scoreResponses(answers, questions);
          expect(r.correct + r.wrong + r.blank + r.dropped).toBe(150);
          expect(r.rawQuarters).toBe(4 * (r.correct + r.dropped) - r.wrong);
        },
      ),
      { numRuns: 120 },
    );
  });
});
describe("deterministic allocation", () => {
  const centre = (id: string, capacity: number): PlanCentre => ({
    centreId: id,
    code: id,
    districtId: "district",
    status: "ACTIVE",
    shifts: [
      {
        centreShiftId: id + "-1",
        shiftId: "shift",
        shiftCode: "1",
        capacity,
        groundFloorSeats: Math.floor(capacity / 2),
        scribeSeats: Math.floor(capacity / 3),
      },
    ],
  });
  it("respects capacity, accessibility and uniqueness across random additions and retries", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            accessibility: fc.boolean(),
            needsScribe: fc.boolean(),
            time: fc.integer({ min: 0, max: 100 }),
          }),
          { maxLength: 80 },
        ),
        fc.integer({ min: 1, max: 40 }),
        (inputs, capacity) => {
          const candidates: PlanCandidate[] = inputs.map((x, i) => ({
            applicationId: String(i),
            candidateId: String(i),
            submittedAt: new Date(x.time).toISOString(),
            preferences: [{ districtId: "district", priority: 1 }],
            accessibility: x.accessibility,
            needsScribe: x.needsScribe,
          }));
          const centres = [centre("A", capacity), centre("B", capacity)];
          const plan = planAllocation(candidates, centres);
          expect(
            planAllocation([...candidates].reverse(), [...centres].reverse()),
          ).toEqual(plan);
          expect(new Set(plan.allocations.map((a) => a.candidateId)).size).toBe(
            plan.allocations.length,
          );
          expect(plan.allocations.length + plan.unallocated.length).toBe(
            candidates.length,
          );
          for (const s of Object.values(plan.usage)) {
            expect(s.allocated).toBeLessThanOrEqual(capacity);
            expect(s.groundFloorAllocated).toBeLessThanOrEqual(
              Math.floor(capacity / 2),
            );
            expect(s.scribeAllocated).toBeLessThanOrEqual(
              Math.floor(capacity / 3),
            );
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
describe("normalisation", () => {
  it("is stable under shuffled input and zero variance", () => {
    const rows = [
      {
        candidateId: "b",
        applicationId: "b",
        shiftId: "s",
        rawQuarters: 10,
        wrong: 1,
        dob: "2000-01-01",
      },
      {
        candidateId: "a",
        applicationId: "a",
        shiftId: "s",
        rawQuarters: 10,
        wrong: 0,
        dob: "2001-01-01",
      },
    ];
    const departments = [{ id: "d", code: "D", vacancies: 1 }];
    const result = normaliseScores(rows, departments);
    expect(normaliseScores([...rows].reverse(), departments)).toEqual(result);
    expect(result.entries[0]).toMatchObject({
      candidateId: "a",
      normalisedScore: "2.50",
      rank: 1,
      selected: true,
    });
  });
});
describe("scan batches", () => {
  it("round-trips the original bytes and rejects truncation", () => {
    const records = [
      {
        meta: {
          candidateId: "candidate",
          applicationId: "app",
          centreId: "centre",
          shiftId: "shift",
        },
        png: Buffer.from("image test"),
      },
    ];
    const packed = packBatch(records as any);
    expect(unpackBatch(packed)[0].png).toEqual(records[0].png);
    expect(unpackBatch(packed.subarray(0, -1))[0].metaError).toBe(
      "truncated record",
    );
  });
});
