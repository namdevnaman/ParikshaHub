import { Router } from "express";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  addOutbox,
  admitCardJobs,
  admitCards,
  allocationRuns,
  allocations,
  allocationState,
  attendance,
  centres,
  db,
  examinationOutbox,
  pg,
} from "@ph/db";
import {
  ApiError,
  DEFAULT_EXAM_ID,
  STAFF_ROLES,
  asyncHandler,
  badRequest,
  conflict,
  env,
  forbidden,
  getObjectBuffer,
  isDemo,
  makeEvent,
  newId,
  notFound,
  pageParams,
  requireRole,
  requireService,
  type EventEnvelope,
  type Role,
} from "@ph/core";
import type { Bus } from "@ph/bus";
import {
  issueCardsForUncarded,
  retryFailedCardJobs,
  ALLOCATION_ALGORITHM_VERSION,
} from "./jobs";

const attendanceSchema = z.object({
  centreId: z.string().uuid(),
  shiftId: z.string().uuid(),
  candidateId: z.string().uuid(),
  status: z.enum(["PRESENT", "ABSENT"]),
  markedAt: z.string().optional(),
});

const runSchema = z.object({
  force: z.boolean().optional(),
  issueCards: z.boolean().optional(),
});

const issueSchema = z.object({
  limit: z.number().int().min(1).max(2000).default(100),
  faultFirstAttempts: z.number().int().min(0).max(3).optional(),
  crashFirstJob: z.boolean().optional(),
});

function outbox(tx: any, type: string, payload: unknown, correlationId: string) {
  const event: EventEnvelope = makeEvent(type, payload, { producer: "examination", correlationId });
  return addOutbox(tx, examinationOutbox, event);
}

function requireAuth(req: any): NonNullable<typeof req.auth> {
  if (!req.auth) throw new ApiError(401, "UNAUTHENTICATED", "Sign in required");
  return req.auth;
}

function isStaff(role: Role | undefined): boolean {
  return !!role && STAFF_ROLES.includes(role);
}

interface CardRow {
  id: string;
  candidate_id: string;
  application_id: string;
  allocation_id: string;
  version: number;
  status: string;
  qr_token: string;
  priority: string;
  centre_id: string;
  shift_id: string;
  exam_date: string;
  reporting_time: string;
  s3_key: string | null;
  failure_reason: string | null;
  created_at: Date;
  updated_at: Date;
  superseded_at: Date | null;
  revoked_at: Date | null;
  seat_no: number | null;
  centre_name: string | null;
  centre_code: string | null;
  centre_address: string | null;
  district_name: string | null;
  shift_code: string | null;
  start_time: string | null;
  end_time: string | null;
  application_no: string | null;
  candidate_name: string | null;
}

function mapCard(row: CardRow) {
  return {
    id: row.id,
    candidateId: row.candidate_id,
    applicationId: row.application_id,
    allocationId: row.allocation_id,
    version: row.version,
    status: row.status,
    qrToken: row.qr_token,
    verifyUrl: `${env().PUBLIC_ORIGIN}/verify/${row.qr_token}`,
    priority: row.priority,
    examDate: typeof row.exam_date === "string" ? row.exam_date.slice(0, 10) : row.exam_date,
    reportingTime: row.reporting_time,
    seatNo: row.seat_no,
    rollNumber: row.application_no || row.application_id.slice(0, 8).toUpperCase(),
    candidateName: row.candidate_name,
    centre: row.centre_id
      ? {
          id: row.centre_id,
          name: row.centre_name,
          code: row.centre_code,
          address: row.centre_address,
          districtName: row.district_name,
        }
      : null,
    shift: row.shift_id
      ? {
          id: row.shift_id,
          code: row.shift_code,
          startTime: row.start_time,
          endTime: row.end_time,
        }
      : null,
    downloadUrl: row.s3_key ? `/api/exam/cards/${row.id}/download` : null,
    failureReason: row.failure_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    supersededAt: row.superseded_at,
    revokedAt: row.revoked_at,
  };
}

const CARD_SELECT = `
  select c.id, c.candidate_id, c.application_id, c.allocation_id, c.version, c.status, c.qr_token,
    c.priority, c.centre_id, c.shift_id, c.exam_date, c.reporting_time, c.s3_key, c.failure_reason,
    c.created_at, c.updated_at, c.superseded_at, c.revoked_at,
    a.seat_no,
    ct.name as centre_name, ct.code as centre_code, ct.address as centre_address, d.name as district_name,
    s.code as shift_code, s.start_time, s.end_time,
    p.application_no, p.candidate_name
  from examination.admit_cards c
  left join examination.allocations a on a.id = c.allocation_id
  left join examination.centres ct on ct.id = c.centre_id
  left join examination.districts d on d.id = ct.district_id
  left join examination.shifts s on s.id = c.shift_id
  left join examination.application_projection p on p.candidate_id = c.candidate_id
`;

async function cardsForCandidate(candidateId: string) {
  const rows = (await pg().unsafe(`${CARD_SELECT} where c.candidate_id = $1 order by c.created_at desc`, [
    candidateId,
  ])) as unknown as CardRow[];
  return rows.map(mapCard);
}

export function createRouter(bus: Bus): Router {
  const router: Router = Router();

  // -------------------------------------------------------------------------
  // Public verification
  // -------------------------------------------------------------------------

  router.get(
    "/api/exam/verify/:token",
    asyncHandler(async (req, res) => {
      const token = String(req.params.token || "").trim();
      if (!token || token.length > 120) {
        res.status(404).json({ status: "UNKNOWN", valid: false });
        return;
      }
      const rows = (await pg().unsafe(
        `${CARD_SELECT} where c.qr_token = $1 limit 1`,
        [token],
      )) as unknown as CardRow[];
      const row = rows[0];
      if (!row) {
        res.status(404).json({ status: "UNKNOWN", valid: false, message: "This QR code is not recognised." });
        return;
      }
      const valid = row.status === "READY";
      res.json({
        status: row.status === "READY" ? "VALID" : row.status,
        valid,
        cardId: row.id,
        version: row.version,
        examDate: row.exam_date ? String(row.exam_date).slice(0, 10) : null,
        reportingTime: row.reporting_time,
        seatNo: row.seat_no,
        centre: row.centre_name
          ? {
              name: row.centre_name,
              code: row.centre_code,
              districtName: row.district_name,
            }
          : null,
        shiftCode: row.shift_code,
        issuedAt: row.updated_at,
        message:
          row.status === "READY"
            ? "Valid admit card."
            : row.status === "SUPERSEDED"
              ? "This card was replaced. The candidate must carry the latest version."
              : row.status === "REVOKED"
                ? "This card has been revoked and is not valid for entry."
                : "This card has not been issued yet.",
      });
    }),
  );

  router.get(
    "/api/exam/public/setup",
    asyncHandler(async (_req, res) => {
      const shifts = await pg()`select id, code, exam_date, start_time, end_time, reporting_time, paper_code from examination.shifts order by code`;
      const [counts] = await pg()`select
        (select count(*)::int from examination.districts) as districts,
        (select count(*)::int from examination.centres where status = 'ACTIVE') as active_centres,
        (select count(*)::int from examination.centres) as centres,
        (select coalesce(sum(capacity), 0)::int from examination.centre_shifts cs join examination.centres c on c.id = cs.centre_id where c.status = 'ACTIVE') as seats`;
      const districts = await pg()`select id, code, name from examination.districts order by code`;
      res.json({ shifts, counts, districts });
    }),
  );

  // -------------------------------------------------------------------------
  // Candidate
  // -------------------------------------------------------------------------

  router.get(
    "/api/exam/cards/me",
    asyncHandler(async (req, res) => {
      const auth = requireAuth(req);
      if (!auth.candidateId) throw notFound("No candidate profile is linked to this account");
      const cards = await cardsForCandidate(auth.candidateId);
      const active = cards.find((c) => ["PENDING", "PROCESSING", "READY"].includes(c.status)) || null;
      res.json({ active, cards });
    }),
  );

  router.get(
    "/api/exam/cards/:id/download",
    asyncHandler(async (req, res) => {
      const auth = requireAuth(req);
      const [card] = await db().select().from(admitCards).where(eq(admitCards.id, req.params.id)).limit(1);
      if (!card) throw notFound("Admit card not found");
      if (!isStaff(auth.role) && card.candidateId !== auth.candidateId) {
        throw forbidden("This admit card belongs to another candidate");
      }
      if (card.status !== "READY" || !card.s3Key) {
        throw conflict(
          card.status === "REVOKED"
            ? "This admit card has been revoked"
            : card.status === "SUPERSEDED"
              ? "This admit card was replaced by a newer version"
              : card.status === "FAILED"
                ? "Admit card generation failed; the exam office has been alerted"
                : "Admit card is still being generated",
          { status: card.status },
        );
      }
      let buffer: Buffer;
      try {
        buffer = await getObjectBuffer(card.s3Key);
      } catch {
        throw new ApiError(503, "STORAGE_UNAVAILABLE", "The admit card file is temporarily unavailable");
      }
      const safeName = `admit-card-v${card.version}-${card.id.slice(0, 8)}.pdf`;
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="${safeName}"`);
      res.setHeader("Cache-Control", "private, max-age=60");
      res.send(buffer);
    }),
  );

  // -------------------------------------------------------------------------
  // Admin: overview, centres, runs, cards, attendance
  // -------------------------------------------------------------------------

  router.get(
    "/api/exam/admin/overview",
    requireRole(...STAFF_ROLES),
    asyncHandler(async (_req, res) => {
      const [state] = await db()
        .select()
        .from(allocationState)
        .where(eq(allocationState.examId, DEFAULT_EXAM_ID))
        .limit(1);
      const activeRunId = state?.activeRunId || null;
      const [counts] = await pg()`select
        (select count(*)::int from examination.application_projection where confirmed_at is not null) as confirmed,
        (select count(*)::int from examination.centres where status = 'ACTIVE') as active_centres,
        (select count(*)::int from examination.centres where status = 'CANCELLED') as cancelled_centres,
        (select count(*)::int from examination.centres) as total_centres,
        (select coalesce(sum(cs.capacity), 0)::int from examination.centre_shifts cs join examination.centres c on c.id = cs.centre_id where c.status = 'ACTIVE') as seats_total,
        (select coalesce(sum(cs.allocated), 0)::int from examination.centre_shifts cs join examination.centres c on c.id = cs.centre_id where c.status = 'ACTIVE') as seats_allocated,
        (select coalesce(sum(cs.ground_floor_seats), 0)::int from examination.centre_shifts cs join examination.centres c on c.id = cs.centre_id where c.status = 'ACTIVE') as ground_floor_seats,
        (select coalesce(sum(cs.ground_floor_allocated), 0)::int from examination.centre_shifts cs join examination.centres c on c.id = cs.centre_id where c.status = 'ACTIVE') as ground_floor_allocated,
        (select coalesce(sum(cs.scribe_seats), 0)::int from examination.centre_shifts cs join examination.centres c on c.id = cs.centre_id where c.status = 'ACTIVE') as scribe_seats,
        (select coalesce(sum(cs.scribe_allocated), 0)::int from examination.centre_shifts cs join examination.centres c on c.id = cs.centre_id where c.status = 'ACTIVE') as scribe_allocated
      `;
      const [allocRow] = activeRunId
        ? await pg()`select count(*)::int as n from examination.allocations where run_id = ${activeRunId}::uuid`
        : [{ n: 0 }];
      counts.allocated = allocRow?.n || 0;
      const cardRows: Array<{ status: string; n: number }> = await pg()`select status, count(*)::int as n from examination.admit_cards group by status`;
      const jobRows: Array<{ status: string; n: number }> = await pg()`select status, count(*)::int as n from examination.admit_card_jobs group by status`;
      const [latestRun] = await db()
        .select()
        .from(allocationRuns)
        .where(eq(allocationRuns.examId, DEFAULT_EXAM_ID))
        .orderBy(desc(allocationRuns.createdAt))
        .limit(1);
      const shifts = await pg()`select id, code, exam_date, start_time, end_time, reporting_time from examination.shifts order by code`;
      const cardsByStatus = Object.fromEntries(cardRows.map((r) => [r.status, r.n]));
      const jobsByStatus = Object.fromEntries(jobRows.map((r) => [r.status, r.n]));

      res.json({
        examId: DEFAULT_EXAM_ID,
        algorithmVersion: ALLOCATION_ALGORITHM_VERSION,
        activeRunId,
        confirmed: counts.confirmed,
        allocated: counts.allocated,
        unallocated: Math.max(counts.confirmed - counts.allocated, 0),
        centres: {
          active: counts.active_centres,
          cancelled: counts.cancelled_centres,
          total: counts.total_centres,
        },
        seats: {
          capacity: counts.seats_total,
          allocated: counts.seats_allocated,
          free: Math.max(counts.seats_total - counts.seats_allocated, 0),
          groundFloor: { total: counts.ground_floor_seats, allocated: counts.ground_floor_allocated },
          scribe: { total: counts.scribe_seats, allocated: counts.scribe_allocated },
        },
        cards: { byStatus: cardsByStatus, total: Object.values(cardsByStatus).reduce((a, b) => a + b, 0) },
        jobs: { byStatus: jobsByStatus, total: Object.values(jobsByStatus).reduce((a, b) => a + b, 0) },
        latestRun: latestRun || null,
        shifts,
      });
    }),
  );

  router.get(
    "/api/exam/admin/centres",
    requireRole(...STAFF_ROLES),
    asyncHandler(async (req, res) => {
      const { limit, offset } = pageParams(req, 50, 500);
      const status = req.query.status ? String(req.query.status) : null;
      const districtId = req.query.districtId ? String(req.query.districtId) : null;
      const q = req.query.q ? `%${String(req.query.q)}%` : null;
      const conditions = [pg()`true`];
      if (status) conditions.push(pg()`c.status = ${status}`);
      if (districtId) conditions.push(pg()`c.district_id = ${districtId}::uuid`);
      if (q) conditions.push(pg()`(c.name ilike ${q} or c.code ilike ${q} or d.name ilike ${q})`);
      const where = conditions.reduce((a, b) => pg()`${a} and ${b}`);
      const rows = await pg()`
        select c.id, c.code, c.name, c.address, c.status, c.district_id,
          d.name as district_name, d.code as district_code,
          coalesce(sum(cs.capacity), 0)::int as capacity,
          coalesce(sum(cs.allocated), 0)::int as allocated,
          count(cs.id)::int as shift_count
        from examination.centres c
        join examination.districts d on d.id = c.district_id
        left join examination.centre_shifts cs on cs.centre_id = c.id
        where ${where}
        group by c.id, d.name, d.code
        order by d.name asc, c.code asc
        limit ${limit} offset ${offset}
      `;
      const [totalRow] = await pg()`
        select count(*)::int as n from examination.centres c
        join examination.districts d on d.id = c.district_id
        where ${where}
      `;
      res.json({
        centres: rows.map((r: any) => ({
          id: r.id,
          code: r.code,
          name: r.name,
          address: r.address,
          status: r.status,
          districtId: r.district_id,
          districtName: r.district_name,
          districtCode: r.district_code,
          capacity: r.capacity,
          allocated: r.allocated,
          shiftCount: r.shift_count,
        })),
        total: totalRow.n,
        limit,
        offset,
      });
    }),
  );

  router.post(
    "/api/exam/admin/centres/:id/cancel",
    requireRole("EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const centreId = req.params.id;
      const result = await db().transaction(async (tx: any) => {
        // Serialise against allocation writers before flipping the centre status.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('examination:allocation'))`);
        const [centre] = await tx.select().from(centres).where(eq(centres.id, centreId)).for("update");
        if (!centre) throw notFound("Centre not found");
        if (centre.status === "CANCELLED") throw conflict("Centre is already cancelled");
        const [updated] = await tx
          .update(centres)
          .set({ status: "CANCELLED" })
          .where(eq(centres.id, centreId))
          .returning();
        const [run] = await tx
          .insert(allocationRuns)
          .values({
            examId: DEFAULT_EXAM_ID,
            status: "PENDING",
            inputHash: `pending:${newId()}`,
            options: { reallocate: true, centreId },
            triggeredBy: req.auth?.email || "admin",
            correlationId: req.correlationId,
          })
          .returning();
        await outbox(
          tx,
          "centre.cancelled",
          { centreId, centreCode: centre.code, centreName: centre.name, runId: run.id, reason: "Centre cancelled by administrator" },
          req.correlationId,
        );
        return { centre: updated, run };
      });

      await bus.publishJob(
        "q.allocation",
        { runId: result.run.id, kind: "reallocate", centreId },
        { correlationId: req.correlationId, messageId: `allocation:${result.run.id}` },
      );
      res.status(202).json(result);
    }),
  );

  router.post(
    "/api/exam/admin/allocations/run",
    requireRole("EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const body = runSchema.parse(req.body || {});
      const [run] = await db()
        .insert(allocationRuns)
        .values({
          examId: DEFAULT_EXAM_ID,
          status: "PENDING",
          inputHash: `pending:${newId()}`,
          options: { issueCards: body.issueCards !== false },
          triggeredBy: req.auth?.email || "admin",
          correlationId: req.correlationId,
        })
        .returning();
      await bus.publishJob(
        "q.allocation",
        { runId: run.id, kind: "full" },
        { correlationId: req.correlationId, messageId: `allocation:${run.id}` },
      );
      res.status(202).json({ run });
    }),
  );

  router.get(
    "/api/exam/admin/runs",
    requireRole(...STAFF_ROLES),
    asyncHandler(async (_req, res) => {
      const { limit } = pageParams(_req, 20, 100);
      const runs = await db()
        .select()
        .from(allocationRuns)
        .where(eq(allocationRuns.examId, DEFAULT_EXAM_ID))
        .orderBy(desc(allocationRuns.createdAt))
        .limit(limit);
      res.json({ runs });
    }),
  );

  router.get(
    "/api/exam/admin/runs/:id",
    requireRole(...STAFF_ROLES),
    asyncHandler(async (req, res) => {
      const [run] = await db()
        .select()
        .from(allocationRuns)
        .where(eq(allocationRuns.id, req.params.id))
        .limit(1);
      if (!run) throw notFound("Allocation run not found");
      const { limit } = pageParams(req, 20, 200);
      const rows = await pg()`
        select a.application_id, a.candidate_id, a.seat_no, a.centre_id, a.centre_shift_id, a.district_id,
          c.code as centre_code, c.name as centre_name, s.code as shift_code
        from examination.allocations a
        join examination.centres c on c.id = a.centre_id
        join examination.centre_shifts cs on cs.id = a.centre_shift_id
        join examination.shifts s on s.id = cs.shift_id
        where a.run_id = ${run.id}
        order by a.seat_no asc, a.application_id asc
        limit ${limit}
      `;
      res.json({ run, sample: rows });
    }),
  );

  router.get(
    "/api/exam/admin/cards",
    requireRole(...STAFF_ROLES),
    asyncHandler(async (req, res) => {
      const { limit, offset } = pageParams(req, 50, 200);
      const status = req.query.status ? String(req.query.status) : null;
      const candidateId = req.query.candidateId ? String(req.query.candidateId) : null;
      const q = req.query.q ? `%${String(req.query.q)}%` : null;
      const where = ["true"];
      const params: any[] = [];
      if (status) {
        params.push(status);
        where.push(`c.status = $${params.length}`);
      }
      if (candidateId) {
        params.push(candidateId);
        where.push(`c.candidate_id = $${params.length}::uuid`);
      }
      if (q) {
        params.push(q);
        where.push(
          `(p.candidate_name ilike $${params.length} or p.application_no ilike $${params.length} or c.qr_token ilike $${params.length})`,
        );
      }
      const whereSql = where.join(" and ");
      const rows = (await pg().unsafe(
        `${CARD_SELECT} where ${whereSql} order by c.updated_at desc limit ${limit} offset ${offset}`,
        params,
      )) as unknown as CardRow[];
      const countRows = (await pg().unsafe(
        `select count(*)::int as n from examination.admit_cards c
         left join examination.application_projection p on p.candidate_id = c.candidate_id
         where ${whereSql}`,
        params,
      )) as unknown as Array<{ n: number }>;
      res.json({ cards: rows.map(mapCard), total: countRows[0]?.n || 0, limit, offset });
    }),
  );

  router.post(
    "/api/exam/admin/cards/issue",
    requireRole("EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const body = issueSchema.parse(req.body || {});
      const jobs = await issueCardsForUncarded({
        limit: body.limit,
        correlationId: req.correlationId,
        crashFirstJob: isDemo() && body.crashFirstJob === true,
        faultFirstAttempts:
          isDemo() && body.faultFirstAttempts && body.faultFirstAttempts > 0
            ? body.faultFirstAttempts
            : undefined,
      });
      for (const job of jobs) {
        await bus.publishJob(
          job.priority === "HIGH" ? "q.admit_card.high" : "q.admit_card.bulk",
          { jobId: job.jobId },
          { correlationId: req.correlationId, messageId: job.jobId, priority: job.priority as any },
        );
      }
      res.status(202).json({ created: jobs.length, jobIds: jobs.map((j) => j.jobId) });
    }),
  );

  router.post(
    "/api/exam/admin/cards/retry-failed",
    requireRole("EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const jobs = await retryFailedCardJobs(200);
      for (const job of jobs) {
        await bus.publishJob(
          job.priority === "HIGH" ? "q.admit_card.high" : "q.admit_card.bulk",
          { jobId: job.jobId },
          { correlationId: req.correlationId, messageId: job.jobId, priority: job.priority as any },
        );
      }
      res.json({ requeued: jobs.length });
    }),
  );

  router.post(
    "/api/exam/admin/attendance",
    requireRole("EXAM_ADMIN", "HELPDESK"),
    asyncHandler(async (req, res) => {
      const body = attendanceSchema.parse(req.body);
      const markedAt = body.markedAt ? new Date(body.markedAt) : new Date();
      if (Number.isNaN(markedAt.getTime())) throw badRequest("markedAt must be an ISO timestamp");

      const result = await db().transaction(async (tx: any) => {
        const [state] = await tx
          .select()
          .from(allocationState)
          .where(eq(allocationState.examId, DEFAULT_EXAM_ID))
          .limit(1);
        if (!state?.activeRunId) throw conflict("No active allocation run");
        const [allocation] = await tx
          .select({
            applicationId: allocations.applicationId,
            centreShiftId: allocations.centreShiftId,
            shiftId: sql<string>`(select shift_id from examination.centre_shifts where id = ${allocations.centreShiftId})`,
          })
          .from(allocations)
          .where(
            and(
              eq(allocations.runId, state.activeRunId),
              eq(allocations.candidateId, body.candidateId),
              eq(allocations.centreId, body.centreId),
            ),
          )
          .limit(1);
        if (!allocation) {
          throw notFound("Candidate is not allocated to that centre in the active run");
        }
        if (allocation.shiftId !== body.shiftId) {
          throw badRequest("Candidate is allocated to a different shift at that centre");
        }
        const [row] = await tx
          .insert(attendance)
          .values({
            centreId: body.centreId,
            shiftId: body.shiftId,
            candidateId: body.candidateId,
            applicationId: allocation.applicationId,
            status: body.status,
            markedAt,
            source: "CENTRE",
          })
          .onConflictDoUpdate({
            target: [attendance.shiftId, attendance.candidateId],
            set: { status: body.status, markedAt, updatedAt: new Date(), source: "CENTRE" },
            setWhere: sql`${attendance.markedAt} < ${markedAt.toISOString()}::timestamptz`,
          })
          .returning();
        if (!row) {
          const [current] = await tx.select().from(attendance).where(and(eq(attendance.shiftId, body.shiftId), eq(attendance.candidateId, body.candidateId)));
          return current;
        }
        await outbox(
          tx,
          "attendance.recorded",
          {
            attendanceId: row.id,
            centreId: row.centreId,
            shiftId: row.shiftId,
            candidateId: row.candidateId,
            applicationId: row.applicationId,
            status: row.status,
            markedAt: row.markedAt.toISOString(),
          },
          req.correlationId,
        );
        return row;
      });
      res.json({ attendance: result });
    }),
  );

  router.get(
    "/api/exam/admin/attendance",
    requireRole(...STAFF_ROLES),
    asyncHandler(async (req, res) => {
      const shiftId = req.query.shiftId ? String(req.query.shiftId) : null;
      const centreId = req.query.centreId ? String(req.query.centreId) : null;
      const where = [pg()`true`];
      if (shiftId) where.push(pg()`a.shift_id = ${shiftId}::uuid`);
      if (centreId) where.push(pg()`a.centre_id = ${centreId}::uuid`);
      const whereSql = where.reduce((a, b) => pg()`${a} and ${b}`);
      const rows = await pg()`
        select a.id, a.centre_id, a.shift_id, a.candidate_id, a.application_id, a.status, a.marked_at, a.source,
          p.candidate_name, p.application_no
        from examination.attendance a
        left join examination.application_projection p on p.candidate_id = a.candidate_id
        where ${whereSql}
        order by a.marked_at desc
        limit 500
      `;
      const [summary] = await pg()`
        select count(*) filter (where status = 'PRESENT')::int as present,
               count(*) filter (where status = 'ABSENT')::int as absent
        from examination.attendance a where ${whereSql}
      `;
      res.json({ attendance: rows, summary });
    }),
  );

  // -------------------------------------------------------------------------
  // Internal (service-to-service)
  // -------------------------------------------------------------------------

  router.get(
    "/api/exam/internal/centres",
    requireService,
    asyncHandler(async (_req, res) => {
      const rows = await pg()`
        select c.id as centre_id, c.code as centre_code, c.name as centre_name, c.district_id, d.name as district_name,
          s.id as shift_id, s.code as shift_code, cs.id as centre_shift_id, cs.capacity, cs.allocated,
          cs.ground_floor_seats, cs.ground_floor_allocated, cs.scribe_seats, cs.scribe_allocated
        from examination.centres c
        join examination.districts d on d.id = c.district_id
        join examination.centre_shifts cs on cs.centre_id = c.id
        join examination.shifts s on s.id = cs.shift_id
        where c.status = 'ACTIVE'
        order by c.code asc, s.code asc
      `;
      res.json({ centres: rows });
    }),
  );

  router.get(
    "/api/exam/internal/centres/:centreId/shifts/:shiftId/roster",
    requireService,
    asyncHandler(async (req, res) => {
      const { limit, offset } = pageParams(req, 50, 500);
      const [state] = await db()
        .select()
        .from(allocationState)
        .where(eq(allocationState.examId, DEFAULT_EXAM_ID))
        .limit(1);
      if (!state?.activeRunId) {
        res.json({ roster: [], total: 0, runId: null });
        return;
      }
      const rows = await pg()`
        select a.application_id, a.candidate_id, a.seat_no, p.candidate_name, p.application_no,
          att.status as attendance_status
        from examination.allocations a
        join examination.centre_shifts cs on cs.id = a.centre_shift_id
        join examination.application_projection p on p.application_id = a.application_id
        left join examination.attendance att on att.candidate_id = a.candidate_id and att.shift_id = cs.shift_id
        where a.run_id = ${state.activeRunId}::uuid
          and a.centre_id = ${req.params.centreId}::uuid
          and cs.shift_id = ${req.params.shiftId}::uuid
        order by a.seat_no asc
        limit ${limit} offset ${offset}
      `;
      const [totalRow] = await pg()`
        select count(*)::int as n
        from examination.allocations a
        join examination.centre_shifts cs on cs.id = a.centre_shift_id
        where a.run_id = ${state.activeRunId}::uuid
          and a.centre_id = ${req.params.centreId}::uuid
          and cs.shift_id = ${req.params.shiftId}::uuid
      `;
      res.json({
        runId: state.activeRunId,
        total: totalRow.n,
        roster: rows.map((r: any) => ({
          applicationId: r.application_id,
          candidateId: r.candidate_id,
          candidateName: r.candidate_name,
          applicationNo: r.application_no,
          seatNo: r.seat_no,
          attendanceStatus: r.attendance_status,
        })),
      });
    }),
  );

  return router;
}

export { inArray };
