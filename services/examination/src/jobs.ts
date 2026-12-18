import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  addOutbox,
  admitCardJobs,
  admitCards,
  allocationRuns,
  allocations,
  allocationState,
  applicationProjection,
  centreShifts,
  centres,
  db,
  districts,
  examinationOutbox,
  pg,
  shifts,
} from "@ph/db";
import {
  env,
  getLogger,
  hashCanonical,
  makeEvent,
  newToken,
  notFound,
  putObject,
  getObjectBuffer,
  type EventEnvelope,
} from "@ph/core";
import { buildAdmitCardPdf } from "./lib/pdf";
import {
  planAllocation,
  type PlanCandidate,
  type PlanCentre,
  type PlanShift,
  type PlannedAllocation,
  type ShiftUsage,
} from "./lib/plan";

export const ALLOCATION_ALGORITHM_VERSION = "alloc-v1";
const ALLOCATION_LOCK = "examination:allocation";
const ALLOC_BATCH = 2000;
const JOB_STALE_MS = 20_000;
const MAX_CARD_ATTEMPTS = 5;

export type FinalizedStatus = "COMPLETED" | "SHORTAGE";

export interface ShortageSummary {
  totalUnallocated: number;
  samples: Array<{
    applicationId: string;
    candidateId: string;
    reason: string;
    preferredDistricts: string[];
  }>;
}

export interface AllocationJobPayload {
  runId: string;
  kind?: "full" | "reallocate";
  centreId?: string;
}

export interface CardJobPayload {
  jobId: string;
  correlationId?: string;
  faultFirstAttempts?: number;
}

interface CentreInfo {
  centreId: string;
  code: string;
  name: string;
  address: string;
  districtId: string;
  districtName: string;
}

interface ShiftInfo {
  centreShiftId: string;
  centreId: string;
  shiftId: string;
  shiftCode: string;
  examDate: string;
  reportingTime: string;
  startTime: string;
  endTime: string;
}

interface CentreBundle {
  planCentres: PlanCentre[];
  centreInfo: Map<string, CentreInfo>;
  shiftInfo: Map<string, ShiftInfo>;
}

function advisoryLock(tx: any) {
  return tx.execute(sql`select pg_advisory_xact_lock(hashtext(${ALLOCATION_LOCK}))`);
}

function summarizeShortage(
  unallocated: Array<{
    applicationId: string;
    candidateId: string;
    reason: string;
    preferredDistricts: string[];
  }>,
  extraTotal = 0,
  sampleLimit = 60,
): ShortageSummary {
  return {
    totalUnallocated: unallocated.length + extraTotal,
    samples: unallocated.slice(0, sampleLimit),
  };
}

function shiftCentre(rows: any[]): PlanCandidate[] {
  return rows.map((r) => ({
    applicationId: r.applicationId,
    candidateId: r.candidateId,
    submittedAt: r.submittedAt instanceof Date ? r.submittedAt.toISOString() : String(r.submittedAt),
    preferences: (r.preferences || []).map((p: any) => ({
      districtId: p.districtId,
      priority: p.priority,
    })),
    accessibility: !!r.accessibility,
    needsScribe: !!r.needsScribe,
  }));
}

async function loadCentreBundle(client: any): Promise<CentreBundle> {
  const rows = await client
    .select({
      centreId: centres.id,
      centreCode: centres.code,
      centreName: centres.name,
      centreAddress: centres.address,
      districtId: centres.districtId,
      districtName: districts.name,
      centreStatus: centres.status,
      centreShiftId: centreShifts.id,
      capacity: centreShifts.capacity,
      groundFloorSeats: centreShifts.groundFloorSeats,
      scribeSeats: centreShifts.scribeSeats,
      shiftId: shifts.id,
      shiftCode: shifts.code,
      examDate: shifts.examDate,
      reportingTime: shifts.reportingTime,
      startTime: shifts.startTime,
      endTime: shifts.endTime,
    })
    .from(centres)
    .innerJoin(districts, eq(districts.id, centres.districtId))
    .innerJoin(centreShifts, eq(centreShifts.centreId, centres.id))
    .innerJoin(shifts, eq(shifts.id, centreShifts.shiftId))
    .orderBy(asc(centres.code), asc(shifts.code));

  const byCentre = new Map<string, PlanCentre>();
  const centreInfo = new Map<string, CentreInfo>();
  const shiftInfo = new Map<string, ShiftInfo>();

  for (const row of rows) {
    let centre = byCentre.get(row.centreId);
    if (!centre) {
      centre = {
        centreId: row.centreId,
        code: row.centreCode,
        districtId: row.districtId,
        status: row.centreStatus,
        shifts: [],
      };
      byCentre.set(row.centreId, centre);
      centreInfo.set(row.centreId, {
        centreId: row.centreId,
        code: row.centreCode,
        name: row.centreName,
        address: row.centreAddress,
        districtId: row.districtId,
        districtName: row.districtName,
      });
    }
    const shift: PlanShift = {
      centreShiftId: row.centreShiftId,
      shiftId: row.shiftId,
      shiftCode: row.shiftCode,
      capacity: row.capacity,
      groundFloorSeats: row.groundFloorSeats,
      scribeSeats: row.scribeSeats,
    };
    centre.shifts.push(shift);
    shiftInfo.set(row.centreShiftId, {
      centreShiftId: row.centreShiftId,
      centreId: row.centreId,
      shiftId: row.shiftId,
      shiftCode: row.shiftCode,
      examDate: row.examDate,
      reportingTime: row.reportingTime,
      startTime: row.startTime,
      endTime: row.endTime,
    });
  }

  return {
    planCentres: Array.from(byCentre.values()).sort((a, b) =>
      a.code < b.code ? -1 : a.code > b.code ? 1 : 0,
    ),
    centreInfo,
    shiftInfo,
  };
}

async function loadConfirmedCandidates(client: any): Promise<PlanCandidate[]> {
  const rows = await client
    .select({
      applicationId: applicationProjection.applicationId,
      candidateId: applicationProjection.candidateId,
      submittedAt: applicationProjection.submittedAt,
      preferences: applicationProjection.preferences,
      accessibility: applicationProjection.accessibility,
      needsScribe: applicationProjection.needsScribe,
    })
    .from(applicationProjection)
    .where(sql`${applicationProjection.confirmedAt} is not null`);
  return shiftCentre(rows);
}

/**
 * Canonical fingerprint of everything the allocator reads. Cancelled centres
 * stay in the fingerprint (with their status) so a cancellation always
 * produces a new hash and is never mistaken for a duplicate run.
 */
export function allocationInputHash(
  examId: string,
  centres: PlanCentre[],
  candidates: PlanCandidate[],
): string {
  const centrePart = centres
    .map((c) => ({
      centreId: c.centreId,
      code: c.code,
      districtId: c.districtId,
      status: c.status,
      shifts: c.shifts
        .map((s) => ({
          centreShiftId: s.centreShiftId,
          shiftCode: s.shiftCode,
          capacity: s.capacity,
          groundFloorSeats: s.groundFloorSeats,
          scribeSeats: s.scribeSeats,
        }))
        .sort((a, b) => (a.shiftCode < b.shiftCode ? -1 : a.shiftCode > b.shiftCode ? 1 : 0)),
    }))
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const candidatePart = candidates
    .map((c) => ({
      applicationId: c.applicationId,
      submittedAt: c.submittedAt,
      preferences: c.preferences
        .map((p) => ({ districtId: p.districtId, priority: p.priority }))
        .sort((a, b) => a.priority - b.priority),
      accessibility: c.accessibility,
      needsScribe: c.needsScribe,
    }))
    .sort((a, b) =>
      a.submittedAt < b.submittedAt
        ? -1
        : a.submittedAt > b.submittedAt
          ? 1
          : a.applicationId < b.applicationId
            ? -1
            : a.applicationId > b.applicationId
              ? 1
              : 0,
    );
  return hashCanonical({
    examId,
    algorithm: ALLOCATION_ALGORITHM_VERSION,
    centres: centrePart,
    candidates: candidatePart,
  });
}

async function insertAllocations(
  tx: any,
  runId: string,
  planned: PlannedAllocation[],
  keepIds = false,
): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (let i = 0; i < planned.length; i += ALLOC_BATCH) {
    const chunk = planned.slice(i, i + ALLOC_BATCH).map((p) => ({
      runId,
      applicationId: p.applicationId,
      candidateId: p.candidateId,
      centreId: p.centreId,
      centreShiftId: p.centreShiftId,
      districtId: p.districtId,
      seatNo: p.seatNo,
      accessibilitySatisfied: p.accessibilitySatisfied,
    }));
    if (keepIds) {
      const rows = await tx
        .insert(allocations)
        .values(chunk)
        .returning({ id: allocations.id, applicationId: allocations.applicationId });
      for (const row of rows) ids.set(row.applicationId, row.id);
    } else {
      await tx.insert(allocations).values(chunk);
    }
  }
  return ids;
}

async function persistUsage(tx: any, usage: Record<string, ShiftUsage>): Promise<void> {
  const entries = Object.entries(usage);
  for (let i = 0; i < entries.length; i += 500) {
    const chunk = entries.slice(i, i + 500);
    const values = sql.join(
      chunk.map(
        ([id, u]) =>
          sql`(${id}::uuid, ${u.allocated}::int, ${u.groundFloorAllocated}::int, ${u.scribeAllocated}::int)`,
      ),
      sql`, `,
    );
    await tx.execute(sql`
      update examination.centre_shifts as cs
      set allocated = v.allocated, ground_floor_allocated = v.gf, scribe_allocated = v.sc
      from (values ${values}) as v(id, allocated, gf, sc)
      where cs.id = v.id
    `);
  }
}

async function upsertActiveRun(tx: any, examId: string, runId: string): Promise<void> {
  await tx
    .insert(allocationState)
    .values({ examId, activeRunId: runId, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: allocationState.examId,
      set: { activeRunId: runId, updatedAt: new Date() },
    });
}

function examinationEvent(
  tx: any,
  type: string,
  payload: unknown,
  correlationId: string,
): Promise<void> {
  const event: EventEnvelope = makeEvent(type, payload, {
    producer: "examination",
    correlationId,
  });
  return addOutbox(tx, examinationOutbox, event);
}

interface NewCardInput {
  allocationId: string;
  applicationId: string;
  candidateId: string;
  centreId: string;
  shiftId: string;
  examDate: string;
  reportingTime: string;
  priority: "HIGH" | "BULK";
  version: number;
  jobPayload: Record<string, unknown>;
}

async function insertCardsAndJobs(
  tx: any,
  cards: NewCardInput[],
): Promise<Array<{ jobId: string; priority: string }>> {
  const created: Array<{ jobId: string; priority: string }> = [];
  for (let i = 0; i < cards.length; i += 1000) {
    const chunk = cards.slice(i, i + 1000);
    const inserted: Array<{ id: string; priority: string; candidateId: string }> = await tx
      .insert(admitCards)
      .values(
        chunk.map((c) => ({
          candidateId: c.candidateId,
          applicationId: c.applicationId,
          allocationId: c.allocationId,
          version: c.version,
          status: "PENDING",
          qrToken: newToken(18),
          centreId: c.centreId,
          shiftId: c.shiftId,
          examDate: c.examDate,
          reportingTime: c.reportingTime,
          priority: c.priority,
        })),
      )
      .returning({ id: admitCards.id, priority: admitCards.priority, candidateId: admitCards.candidateId });
    // Payload is matched by candidateId, which is unique inside a chunk.
    const payloadByCandidate = new Map(chunk.map((c) => [c.candidateId, c.jobPayload]));
    const jobs: Array<{ id: string; cardId: string; priority: string }> = await tx
      .insert(admitCardJobs)
      .values(
        inserted.map((c) => ({
          cardId: c.id,
          priority: c.priority,
          payload: payloadByCandidate.get(c.candidateId) || {},
        })),
      )
      .returning({
        id: admitCardJobs.id,
        cardId: admitCardJobs.cardId,
        priority: admitCardJobs.priority,
      });
    for (const job of jobs) {
      created.push({ jobId: job.id, priority: job.priority });
    }
  }
  return created;
}

async function wakeCardJobs(
  wake: (jobId: string, priority: string) => Promise<void>,
  jobs: Array<{ jobId: string; priority: string }>,
): Promise<void> {
  // At most a few thousand wake-ups go through the broker inline; bulk runs leave
  // the rest for the worker sweeper so the API never blocks on publishing.
  const woken = jobs.slice(0, 2000);
  for (const job of woken) {
    await wake(job.jobId, job.priority);
  }
  // Mark them awake so the worker sweeper only picks up jobs the inline wake
  // skipped (bulk runs) or messages that were lost. A failed mark is safe: the
  // sweeper re-publishes and handleAdmitCardJob claims jobs atomically.
  if (woken.length) {
    await pg()`
      update examination.admit_card_jobs set enqueued_at = now()
      where id = any(${woken.map((j) => j.jobId)}::uuid[]) and enqueued_at is null
    `.catch((err) => getLogger("examination:jobs").warn({ err }, "could not mark woken card jobs"));
  }
}

/**
 * Full allocation run. Everything observable is written in one transaction, so
 * a crash leaves the run PENDING and RabbitMQ redelivery simply re-runs it.
 */
export async function handleAllocationJob(
  payload: AllocationJobPayload,
  wake?: (jobId: string, priority: string) => Promise<void>,
): Promise<void> {
  const logger = getLogger("examination:allocation");
  if (payload.kind === "reallocate") {
    await runReallocation(payload, wake);
    return;
  }

  const startedMs = Date.now();
  const [run] = await db()
    .select()
    .from(allocationRuns)
    .where(eq(allocationRuns.id, payload.runId))
    .limit(1);
  if (!run) throw notFound("Allocation run not found");
  if (run.status === "COMPLETED" || run.status === "SHORTAGE" || run.status === "FAILED") return;

  const bundle = await loadCentreBundle(db());
  const candidates = await loadConfirmedCandidates(db());
  const inputHash = allocationInputHash(run.examId, bundle.planCentres, candidates);

  // Fast path before we spend memory on planning: an identical run already exists.
  const [previous] = await db()
    .select()
    .from(allocationRuns)
    .where(
      and(
        eq(allocationRuns.examId, run.examId),
        eq(allocationRuns.inputHash, inputHash),
        eq(allocationRuns.algorithmVersion, ALLOCATION_ALGORITHM_VERSION),
        inArray(allocationRuns.status, ["COMPLETED", "SHORTAGE"]),
      ),
    )
    .orderBy(asc(allocationRuns.createdAt))
    .limit(1);
  if (previous && previous.id !== run.id) {
    await db().transaction(async (tx: any) => {
      await advisoryLock(tx);
      const [current] = await tx
        .select()
        .from(allocationRuns)
        .where(eq(allocationRuns.id, run.id))
        .for("update");
      if (!current || current.status === "COMPLETED" || current.status === "SHORTAGE") return;
      await tx
        .update(allocationRuns)
        .set({
          inputHash,
          status: previous.status,
          allocatedCount: previous.allocatedCount,
          unallocatedCount: previous.unallocatedCount,
          shortage: previous.shortage,
          startedAt: new Date(startedMs),
          finishedAt: new Date(),
        })
        .where(eq(allocationRuns.id, run.id));
      await upsertActiveRun(tx, run.examId, previous.id);
    });
    logger.info({ runId: run.id, reusedRunId: previous.id }, "identical allocation reused");
    return;
  }

  const plan = planAllocation(candidates, bundle.planCentres);
  const issueCards = (run.options as { issueCards?: boolean } | null)?.issueCards !== false;
  const shortage = summarizeShortage(plan.unallocated);
  const allocatedCount = plan.allocations.length;
  const unallocatedCount = plan.unallocated.length;
  const status: FinalizedStatus = unallocatedCount > 0 ? "SHORTAGE" : "COMPLETED";
  let wakeJobs: Array<{ jobId: string; priority: string }> = [];

  await db().transaction(async (tx: any) => {
    await advisoryLock(tx);
    const [current] = await tx
      .select()
      .from(allocationRuns)
      .where(eq(allocationRuns.id, run.id))
      .for("update");
    if (!current || current.status === "COMPLETED" || current.status === "SHORTAGE") return;

    const [existing] = await tx
      .select()
      .from(allocationRuns)
      .where(
        and(
          eq(allocationRuns.examId, run.examId),
          eq(allocationRuns.inputHash, inputHash),
          eq(allocationRuns.algorithmVersion, ALLOCATION_ALGORITHM_VERSION),
          inArray(allocationRuns.status, ["COMPLETED", "SHORTAGE"]),
        ),
      )
      .orderBy(asc(allocationRuns.createdAt))
      .limit(1);
    if (existing && existing.id !== run.id) {
      await tx
        .update(allocationRuns)
        .set({
          inputHash,
          status: existing.status,
          allocatedCount: existing.allocatedCount,
          unallocatedCount: existing.unallocatedCount,
          shortage: existing.shortage,
          startedAt: new Date(startedMs),
          finishedAt: new Date(),
        })
        .where(eq(allocationRuns.id, run.id));
      await upsertActiveRun(tx, run.examId, existing.id);
      return;
    }

    const allocationIds = await insertAllocations(tx, run.id, plan.allocations, issueCards);
    await persistUsage(tx, plan.usage);
    await tx
      .update(allocationRuns)
      .set({
        inputHash,
        status,
        allocatedCount,
        unallocatedCount,
        shortage,
        startedAt: new Date(startedMs),
        finishedAt: new Date(),
      })
      .where(eq(allocationRuns.id, run.id));
    await upsertActiveRun(tx, run.examId, run.id);

    if (issueCards && plan.allocations.length) {
      const correlationId = run.correlationId || run.id;
      const cardRows: NewCardInput[] = [];
      // A re-run with new candidates keeps the active card (and its seat) of every
      // candidate who already has one; only newly allocated candidates get a card.
      const activeHolders = new Set<string>(
        (
          (await tx.execute(sql`
            select candidate_id from examination.admit_cards
            where status in ('PENDING', 'PROCESSING', 'READY')
          `)) as unknown as Array<{ candidate_id: string }>
        ).map((r) => r.candidate_id),
      );
      for (const p of plan.allocations) {
        if (activeHolders.has(p.candidateId)) continue;
        const allocationId = allocationIds.get(p.applicationId);
        const shift = bundle.shiftInfo.get(p.centreShiftId);
        if (!allocationId || !shift) continue;
        cardRows.push({
          allocationId,
          applicationId: p.applicationId,
          candidateId: p.candidateId,
          centreId: p.centreId,
          shiftId: shift.shiftId,
          examDate: shift.examDate,
          reportingTime: shift.reportingTime,
          priority: "BULK",
          version: 1,
          jobPayload: { correlationId },
        });
      }
      wakeJobs = await insertCardsAndJobs(tx, cardRows);
    }

    await examinationEvent(
      tx,
      "allocation.completed",
      {
        runId: run.id,
        examId: run.examId,
        allocatedCount,
        unallocatedCount,
        inputHash,
        algorithmVersion: ALLOCATION_ALGORITHM_VERSION,
        centresUsed: Object.values(plan.usage).filter((u) => u.allocated > 0).length,
        cardsQueued: wakeJobs.length,
      },
      run.correlationId || run.id,
    );
  });

  logger.info(
    { runId: run.id, allocatedCount, unallocatedCount, cards: wakeJobs.length, ms: Date.now() - startedMs },
    "allocation run finished",
  );
  if (wake && wakeJobs.length) await wakeCardJobs(wake, wakeJobs);
}

/**
 * Reallocation after a centre is cancelled. Only candidates seated at the
 * cancelled centre are moved; every other seat is carried over untouched.
 */
async function runReallocation(
  payload: AllocationJobPayload,
  wake?: (jobId: string, priority: string) => Promise<void>,
): Promise<void> {
  const logger = getLogger("examination:reallocation");
  const centreId = payload.centreId;
  if (!centreId) throw new Error("reallocation job is missing centreId");
  let wakeJobs: Array<{ jobId: string; priority: string }> = [];

  await db().transaction(async (tx: any) => {
    await advisoryLock(tx);
    const [run] = await tx
      .select()
      .from(allocationRuns)
      .where(eq(allocationRuns.id, payload.runId))
      .for("update");
    if (!run) throw notFound("Reallocation run not found");
    if (run.status === "COMPLETED" || run.status === "SHORTAGE") return;

    const [centreRow] = await tx
      .select()
      .from(centres)
      .where(eq(centres.id, centreId))
      .limit(1);
    if (!centreRow) throw notFound("Centre not found");
    if (centreRow.status !== "CANCELLED") {
      throw new Error("Centre must be marked CANCELLED before reallocation");
    }

    const startedMs = Date.now();
    const [state] = await tx
      .select()
      .from(allocationState)
      .where(eq(allocationState.examId, run.examId))
      .limit(1);
    const activeRunId: string | null = state?.activeRunId || null;
    const [activeRun] = activeRunId
      ? await tx.select().from(allocationRuns).where(eq(allocationRuns.id, activeRunId)).limit(1)
      : [];
    if (!activeRun) throw new Error("No active allocation run to reallocate from");

    const affected = await tx
      .select({
        allocation: allocations,
        projection: applicationProjection,
      })
      .from(allocations)
      .leftJoin(applicationProjection, eq(applicationProjection.applicationId, allocations.applicationId))
      .where(and(eq(allocations.runId, activeRun.id), eq(allocations.centreId, centreId)));

    const bundle = await loadCentreBundle(tx);
    const usageRows: Array<{
      id: string;
      allocated: number;
      gf: number;
      sc: number;
      max_seat: number;
    }> = await tx.execute(sql`
      select a.centre_shift_id as id,
        count(*)::int as allocated,
        coalesce(sum(case when p.accessibility then 1 else 0 end), 0)::int as gf,
        coalesce(sum(case when p.needs_scribe then 1 else 0 end), 0)::int as sc,
        max(a.seat_no)::int as max_seat
      from examination.allocations a
      left join examination.application_projection p on p.application_id = a.application_id
      where a.run_id = ${activeRun.id}::uuid and a.centre_id <> ${centreId}::uuid
      group by a.centre_shift_id
    `);
    const initialUsage: Record<string, ShiftUsage> = {};
    let unaffectedCount = 0;
    for (const row of usageRows) {
      initialUsage[row.id] = {
        allocated: Number(row.allocated),
        groundFloorAllocated: Number(row.gf),
        scribeAllocated: Number(row.sc),
        nextSeatNo: Number(row.max_seat) + 1,
      };
      unaffectedCount += Number(row.allocated);
    }

    if (affected.length === 0) {
      // Nothing was seated at that centre: keep everything where it is.
      await tx
        .update(allocationRuns)
        .set({
          status: activeRun.status,
          inputHash: activeRun.inputHash,
          allocatedCount: activeRun.allocatedCount,
          unallocatedCount: activeRun.unallocatedCount,
          shortage: activeRun.shortage,
          startedAt: new Date(startedMs),
          finishedAt: new Date(),
        })
        .where(eq(allocationRuns.id, run.id));
      await upsertActiveRun(tx, run.examId, activeRun.id);
      return;
    }

    const affectedCandidates: PlanCandidate[] = [];
    for (const row of affected) {
      const p = row.projection;
      affectedCandidates.push({
        applicationId: row.allocation.applicationId,
        candidateId: row.allocation.candidateId,
        submittedAt: p ? new Date(p.submittedAt).toISOString() : new Date(row.allocation.createdAt).toISOString(),
        preferences: p ? p.preferences : [],
        accessibility: p ? p.accessibility : false,
        needsScribe: p ? p.needsScribe : false,
      });
    }

    const plan = planAllocation(affectedCandidates, bundle.planCentres, initialUsage);
    const plannedByApplication = new Map(plan.allocations.map((p) => [p.applicationId, p]));

    // Carry over every unaffected allocation into the new run.
    await tx.execute(sql`
      insert into examination.allocations
        (run_id, application_id, candidate_id, centre_id, centre_shift_id, district_id, seat_no, accessibility_satisfied)
      select ${run.id}::uuid, application_id, candidate_id, centre_id, centre_shift_id, district_id, seat_no, accessibility_satisfied
      from examination.allocations
      where run_id = ${activeRun.id}::uuid and centre_id <> ${centreId}::uuid
    `);
    const newIds = await insertAllocations(tx, run.id, plan.allocations, true);
    await persistUsage(tx, plan.usage);

    const oldShortage = (activeRun.shortage || {}) as Partial<ShortageSummary>;
    const shortage: ShortageSummary = {
      totalUnallocated: Number(oldShortage.totalUnallocated || 0) + plan.unallocated.length,
      samples: [
        ...(oldShortage.samples || []),
        ...plan.unallocated.slice(0, 60),
      ].slice(0, 60),
    };
    const allocatedCount = unaffectedCount + plan.allocations.length;
    const status: FinalizedStatus = shortage.totalUnallocated > 0 ? "SHORTAGE" : "COMPLETED";
    const correlationId = run.correlationId || activeRun.correlationId || run.id;

    const cardsToCreate: NewCardInput[] = [];
    const supersededEvents: Array<Record<string, unknown>> = [];
    const revokedEvents: Array<Record<string, unknown>> = [];
    let supersededCount = 0;
    let revokedCount = 0;

    for (const row of affected) {
      const candidateId = row.allocation.candidateId;
      const applicationId = row.allocation.applicationId;
      const planned = plannedByApplication.get(applicationId);
      const activeCardRows = await tx
        .select()
        .from(admitCards)
        .where(
          and(
            eq(admitCards.candidateId, candidateId),
            inArray(admitCards.status, ["PENDING", "PROCESSING", "READY"]),
          ),
        )
        .for("update");
      const activeCard = activeCardRows[0];
      const now = new Date();

      const [{ maxVersion }] = await tx
        .select({ maxVersion: sql<number>`coalesce(max(${admitCards.version}), 0)::int` })
        .from(admitCards)
        .where(eq(admitCards.candidateId, candidateId));
      const nextVersion = Number(maxVersion || 0) + 1;

      if (activeCard) {
        await tx
          .update(admitCardJobs)
          .set({ status: "CANCELLED", updatedAt: now })
          .where(
            and(eq(admitCardJobs.cardId, activeCard.id), inArray(admitCardJobs.status, ["PENDING", "PROCESSING"])),
          );
      }

      if (planned) {
        const shift = bundle.shiftInfo.get(planned.centreShiftId);
        const allocationId = newIds.get(applicationId);
        if (!shift || !allocationId) throw new Error("planned reallocation is missing its seat row");
        if (activeCard) {
          await tx
            .update(admitCards)
            .set({ status: "SUPERSEDED", supersededAt: now, updatedAt: now })
            .where(eq(admitCards.id, activeCard.id));
          supersededCount++;
        }
        cardsToCreate.push({
          allocationId,
          applicationId,
          candidateId,
          centreId: planned.centreId,
          shiftId: shift.shiftId,
          examDate: shift.examDate,
          reportingTime: shift.reportingTime,
          priority: "HIGH",
          version: nextVersion,
          jobPayload: { correlationId },
        });
        if (activeCard) {
          supersededEvents.push({
            candidateId,
            applicationId,
            oldCardId: activeCard.id,
            version: nextVersion,
            reason: "centre_cancelled",
            cancelledCentreId: centreId,
          });
        }
      } else if (activeCard) {
        await tx
          .update(admitCards)
          .set({ status: "REVOKED", revokedAt: now, updatedAt: now })
          .where(eq(admitCards.id, activeCard.id));
        revokedCount++;
        revokedEvents.push({
          candidateId,
          applicationId,
          cardId: activeCard.id,
          reason: "centre_cancelled_no_alternative",
          cancelledCentreId: centreId,
        });
      }
    }

    wakeJobs = await insertCardsAndJobs(tx, cardsToCreate);
    const highJobs = wakeJobs.filter((j) => j.priority === "HIGH");
    // Match new cards to their superseded events so consumers know the replacement id.
    const newCardsByApp = new Map<string, string>();
    if (cardsToCreate.length) {
      const latest = await tx
        .select({ id: admitCards.id, applicationId: admitCards.applicationId, version: admitCards.version })
        .from(admitCards)
        .where(inArray(admitCards.applicationId, cardsToCreate.map((c) => c.applicationId)))
        .orderBy(asc(admitCards.version));
      for (const c of latest) {
        newCardsByApp.set(c.applicationId, c.id);
      }
    }
    for (const evt of supersededEvents) {
      const appId = String(evt.applicationId);
      evt.newCardId = newCardsByApp.get(appId);
      evt.newCentreId = plannedByApplication.get(appId)?.centreId;
      evt.seatNo = plannedByApplication.get(appId)?.seatNo;
      await examinationEvent(tx, "admit_card.superseded", evt, correlationId);
    }
    for (const evt of revokedEvents) {
      await examinationEvent(tx, "admit_card.revoked", evt, correlationId);
    }

    const reallocationHash = hashCanonical({
      mode: "reallocate",
      activeRunId: activeRun.id,
      cancelledCentreId: centreId,
      runId: run.id,
    });
    await tx
      .update(allocationRuns)
      .set({
        inputHash: reallocationHash,
        status,
        allocatedCount,
        unallocatedCount: shortage.totalUnallocated,
        shortage,
        startedAt: new Date(startedMs),
        finishedAt: new Date(),
      })
      .where(eq(allocationRuns.id, run.id));
    await upsertActiveRun(tx, run.examId, run.id);

    await examinationEvent(
      tx,
      "allocation.completed",
      {
        runId: run.id,
        examId: run.examId,
        allocatedCount,
        unallocatedCount: shortage.totalUnallocated,
        inputHash: reallocationHash,
        algorithmVersion: ALLOCATION_ALGORITHM_VERSION,
        reallocation: true,
        cancelledCentreId: centreId,
        moved: plannedByApplication.size,
        displaced: affected.length,
        supersededCards: supersededCount,
        revokedCards: revokedCount,
        cardsQueued: wakeJobs.length,
      },
      correlationId,
    );
    wakeJobs = highJobs;
    logger.info(
      {
        runId: run.id,
        centreId,
        displaced: affected.length,
        moved: plannedByApplication.size,
        superseded: supersededCount,
        revoked: revokedCount,
        ms: Date.now() - startedMs,
      },
      "centre cancellation reallocation finished",
    );
  });

  if (wake && wakeJobs.length) await wakeCardJobs(wake, wakeJobs);
}

export async function markAllocationRunFailed(runId: string, error: string): Promise<void> {
  await pg()`update examination.allocation_runs
    set status = 'FAILED', finished_at = now(),
        shortage = jsonb_build_object('totalUnallocated', unallocated_count, 'samples', '[]'::jsonb, 'error', ${error}::text)
    where id = ${runId} and status not in ('COMPLETED', 'SHORTAGE')`;
}

// ---------------------------------------------------------------------------
// Admit card PDFs
// ---------------------------------------------------------------------------

interface ClaimedJobRow {
  id: string;
  card_id: string;
  priority: string;
  attempts: number;
  payload: Record<string, unknown>;
}

async function buildCardPdfFor(card: typeof admitCards.$inferSelect): Promise<{ key: string; seatNo: number; rollNumber: string }> {
  const [allocation] = await db()
    .select()
    .from(allocations)
    .where(eq(allocations.id, card.allocationId))
    .limit(1);
  const [centreRow] = await db()
    .select({
      name: centres.name,
      code: centres.code,
      address: centres.address,
      districtName: districts.name,
    })
    .from(centres)
    .innerJoin(districts, eq(districts.id, centres.districtId))
    .where(eq(centres.id, card.centreId))
    .limit(1);
  const [shiftRow] = await db()
    .select({
      code: shifts.code,
      startTime: shifts.startTime,
      endTime: shifts.endTime,
    })
    .from(shifts)
    .where(eq(shifts.id, card.shiftId))
    .limit(1);
  const [projection] = await db()
    .select()
    .from(applicationProjection)
    .where(eq(applicationProjection.candidateId, card.candidateId))
    .limit(1);
  if (!centreRow || !shiftRow) throw new Error("Centre or shift missing for admit card");

  const seatNo = allocation?.seatNo ?? 0;
  const candidateName = projection?.candidateName || "Candidate";
  const dob = projection?.dob || "2000-01-01";
  const rollNumber = projection?.applicationNo || card.applicationId.slice(0, 8).toUpperCase();

  let photo: Buffer | null = null;
  let photoIsJpeg = false;
  if (projection?.photoKey) {
    try {
      photo = await getObjectBuffer(projection.photoKey);
      photoIsJpeg = /\.jpe?g$/i.test(projection.photoKey);
    } catch {
      photo = null;
    }
  }

  const verifyUrl = `${env().PUBLIC_ORIGIN}/verify/${card.qrToken}`;
  const pdf = await buildAdmitCardPdf({
    boardName: "Saptagiri State Recruitment Board",
    examName: "SSRB Combined Recruitment Examination 2026",
    cardId: card.id,
    version: card.version,
    rollNumber,
    candidateName,
    dob,
    photo,
    photoIsJpeg,
    centreName: centreRow.name,
    centreCode: centreRow.code,
    centreAddress: centreRow.address,
    districtName: centreRow.districtName,
    shiftCode: shiftRow.code,
    examDate: card.examDate,
    reportingTime: card.reportingTime,
    startTime: shiftRow.startTime,
    endTime: shiftRow.endTime,
    seatNo,
    verifyUrl,
  });
  const key = `admit-cards/${card.id}-v${card.version}.pdf`;
  await putObject(key, pdf, "application/pdf");
  return { key, seatNo, rollNumber };
}

export async function handleAdmitCardJob(payload: CardJobPayload): Promise<void> {
  const logger = getLogger("examination:admit-cards");
  if (!payload?.jobId) return;
  const jobId = payload.jobId;

  const claimedRows = await pg()`
    update examination.admit_card_jobs
    set status = 'PROCESSING', attempts = attempts + 1, claimed_at = now(), updated_at = now()
    where id = ${jobId}
      and (status = 'PENDING' or (status = 'PROCESSING' and (claimed_at is null or claimed_at < now() - (${JOB_STALE_MS}::int * interval '1 millisecond'))))
    returning id, card_id, priority, attempts, payload
  `;
  const claimed = claimedRows[0] as unknown as ClaimedJobRow | undefined;
  if (!claimed) return;

  const cardId = claimed.card_id;
  const jobPayload = (claimed.payload || {}) as { correlationId?: string; faultFirstAttempts?: number; crashFirstJob?: boolean };

  if (jobPayload.crashFirstJob && claimed.attempts === 1) process.kill(process.pid, "SIGKILL");
  try {
    // Demo-only fault injection: exercises real broker retries for scenario 4.
    if (jobPayload.faultFirstAttempts && claimed.attempts <= jobPayload.faultFirstAttempts) {
      throw new Error("Injected transient admit-card worker failure");
    }

    const [card] = await db().select().from(admitCards).where(eq(admitCards.id, cardId)).limit(1);
    if (!card) throw new Error("Admit card row missing");
    if (!["PENDING", "PROCESSING"].includes(card.status)) {
      await pg()`update examination.admit_card_jobs set status = 'CANCELLED', updated_at = now() where id = ${jobId}`;
      return;
    }

    const built = await buildCardPdfFor(card);
    const now = new Date();

    await db().transaction(async (tx: any) => {
      const [locked] = await tx.select().from(admitCards).where(eq(admitCards.id, cardId)).for("update");
      if (!locked || !["PENDING", "PROCESSING"].includes(locked.status)) {
        await tx
          .update(admitCardJobs)
          .set({ status: "CANCELLED", updatedAt: now })
          .where(eq(admitCardJobs.id, jobId));
        return;
      }
      await tx
        .update(admitCards)
        .set({ status: "READY", s3Key: built.key, failureReason: null, updatedAt: now })
        .where(eq(admitCards.id, cardId));
      await tx
        .update(admitCardJobs)
        .set({ status: "DONE", lastError: null, updatedAt: now })
        .where(eq(admitCardJobs.id, jobId));
      await examinationEvent(
        tx,
        "admit_card.generated",
        {
          cardId,
          candidateId: locked.candidateId,
          applicationId: locked.applicationId,
          version: locked.version,
          qrToken: locked.qrToken,
          s3Key: built.key,
          verifyUrl: `${env().PUBLIC_ORIGIN}/verify/${locked.qrToken}`,
          rollNumber: built.rollNumber,
          seatNo: built.seatNo,
          centreId: locked.centreId,
          shiftId: locked.shiftId,
          examDate: locked.examDate,
          reportingTime: locked.reportingTime,
          priority: locked.priority,
        },
        jobPayload.correlationId || locked.id,
      );
    });
    logger.info({ jobId, cardId, attempt: claimed.attempts }, "admit card generated");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (claimed.attempts >= MAX_CARD_ATTEMPTS) {
      await db().transaction(async (tx: any) => {
        const [failedCard] = await tx
          .update(admitCards)
          .set({ status: "FAILED", failureReason: message, updatedAt: new Date() })
          .where(and(eq(admitCards.id, cardId), inArray(admitCards.status, ["PENDING", "PROCESSING"])))
          .returning();
        await tx
          .update(admitCardJobs)
          .set({ status: "FAILED", lastError: message, updatedAt: new Date() })
          .where(eq(admitCardJobs.id, jobId));
        if (failedCard) {
          await examinationEvent(
            tx,
            "admit_card.failed",
            {
              cardId,
              candidateId: failedCard.candidateId,
              applicationId: failedCard.applicationId,
              attempts: claimed.attempts,
              reason: message,
            },
            jobPayload.correlationId || cardId,
          );
        }
      });
    } else {
      await pg()`update examination.admit_card_jobs
        set status = 'PENDING', last_error = ${message}, updated_at = now()
        where id = ${jobId} and status = 'PROCESSING'`;
    }
    throw err;
  }
}

/**
 * Creates cards + jobs for allocations in the active run that do not have an
 * active card yet. Used after bulk runs that skipped card issuance.
 */
export async function issueCardsForUncarded(input: {
  limit: number;
  faultFirstAttempts?: number;
  crashFirstJob?: boolean;
  correlationId: string;
}): Promise<Array<{ jobId: string; priority: string }>> {
  const rows: Array<{
    allocation_id: string;
    application_id: string;
    candidate_id: string;
    centre_id: string;
    shift_id: string;
    exam_date: string;
    reporting_time: string;
  }> = await pg()`
    select a.id as allocation_id, a.application_id, a.candidate_id, a.centre_id,
      cs.shift_id, s.exam_date, s.reporting_time
    from examination.allocations a
    join examination.centre_shifts cs on cs.id = a.centre_shift_id
    join examination.shifts s on s.id = cs.shift_id
    join examination.allocation_state st on st.active_run_id = a.run_id
    where not exists (
      select 1 from examination.admit_cards c
      where c.application_id = a.application_id and c.status in ('PENDING', 'PROCESSING', 'READY')
    )
    order by a.application_id
    limit ${input.limit}
  `;
  if (!rows.length) return [];

  return db().transaction(async (tx: any) => {
    const inputs: NewCardInput[] = [];
    for (const row of rows) {
      const [{ maxVersion }] = await tx
        .select({ maxVersion: sql<number>`coalesce(max(${admitCards.version}), 0)::int` })
        .from(admitCards)
        .where(eq(admitCards.candidateId, row.candidate_id));
      inputs.push({
        allocationId: row.allocation_id,
        applicationId: row.application_id,
        candidateId: row.candidate_id,
        centreId: row.centre_id,
        shiftId: row.shift_id,
        examDate: String(row.exam_date).slice(0, 10),
        reportingTime: row.reporting_time,
        priority: "BULK",
        version: Number(maxVersion || 0) + 1,
        jobPayload: {
          correlationId: input.correlationId,
          ...(input.faultFirstAttempts ? { faultFirstAttempts: input.faultFirstAttempts } : {}),
          ...(input.crashFirstJob && inputs.length === 0 ? { crashFirstJob: true } : {}),
        },
      });
    }
    return insertCardsAndJobs(tx, inputs);
  });
}

/** Re-arms failed card jobs (admin retry). */
export async function retryFailedCardJobs(limit = 200): Promise<Array<{ jobId: string; priority: string }>> {
  const rows: Array<{ id: string; priority: string }> = await pg()`
    with failed as (
      select id from examination.admit_card_jobs where status = 'FAILED' order by created_at limit ${limit} for update skip locked
    )
    update examination.admit_card_jobs j
    set status = 'PENDING', attempts = 0, last_error = null, claimed_at = null, updated_at = now()
    from failed f where j.id = f.id
    returning j.id, j.priority
  `;
  if (!rows.length) return [];
  await pg()`
    update examination.admit_cards c
    set status = 'PENDING', failure_reason = null, updated_at = now()
    from examination.admit_card_jobs j
    where j.card_id = c.id and j.id = any(${rows.map((r) => r.id)}::uuid[]) and c.status = 'FAILED'
  `;
  return rows.map((r) => ({ jobId: r.id, priority: r.priority }));
}
