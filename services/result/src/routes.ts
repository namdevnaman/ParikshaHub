import { Router } from "express";
import { z } from "zod";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import {
  candidateProfiles,
  db,
  meritEntries,
  normalisations,
  pg,
  resultEntries,
  resultRevisions,
  shiftStats,
} from "@ph/db";
import {
  ApiError,
  DEFAULT_EXAM_ID,
  POSTS,
  STAFF_ROLES,
  asyncHandler,
  badRequest,
  conflict,
  getClockOffset,
  isDemo,
  notFound,
  pageParams,
  requireRole,
  requireService,
  setClockOffset,
} from "@ph/core";
import type { Bus } from "@ph/bus";
import {
  computeAndStoreNormalisation,
  createRevision,
  getCandidateHistory,
  getCandidateResult,
  getPublishedMeta,
  listPublishedRevisions,
  listRevisionRecipients,
  loadDepartments,
  publishDueRevisions,
  publishRevision,
  rebuildMeritList,
  rebuildReadModel,
  nowEffectiveMs,
} from "./lib/store";

const overrideSchema = z.object({
  shiftId: z.string().uuid(),
  mean: z.number().optional(),
  stddev: z.number().optional(),
});

const recomputeSchema = z.object({
  reason: z.string().max(500).optional(),
  activate: z.boolean().optional().default(true),
  overrides: z.array(overrideSchema).optional().default([]),
  keyVersions: z.record(z.string(), z.string().uuid()).optional(),
});

const createRevisionSchema = z.object({
  reason: z.string().min(3).max(1000),
  publishAt: z.string().datetime({ offset: true }).optional(),
  publishNow: z.boolean().optional().default(false),
  draft: z.boolean().optional().default(false),
  normalisationId: z.string().uuid().optional(),
});

const scheduleSchema = z.object({
  publishAt: z.string().datetime({ offset: true }),
});

const clockSchema = z.object({
  offsetMs: z.number().int().optional(),
  advanceMs: z.number().int().optional(),
  reset: z.boolean().optional(),
});

function requireAuth(req: any): NonNullable<typeof req.auth> {
  if (!req.auth) throw new ApiError(401, "UNAUTHENTICATED", "Sign in required");
  return req.auth;
}

function mapRevision(r: any) {
  return {
    id: r.id,
    examId: r.examId ?? r.exam_id,
    revisionNo: Number(r.revisionNo ?? r.revision_no),
    normalisationId: r.normalisationId ?? r.normalisation_id,
    status: r.status,
    publishAt: r.publishAt ?? r.publish_at,
    publishedAt: r.publishedAt ?? r.published_at,
    reason: r.reason,
    snapshotKey: r.snapshotKey ?? r.snapshot_key,
    checksum: r.checksum,
    createdBy: r.createdBy ?? r.created_by,
    createdAt: r.createdAt ?? r.created_at,
  };
}

export function createRouter(bus: Bus): Router {
  const router: Router = Router();

  // -------------------------------------------------------------------------
  // Candidate & public
  // -------------------------------------------------------------------------

  router.get(
    "/api/result/me",
    asyncHandler(async (req, res) => {
      const auth = requireAuth(req);
      if (auth.role !== "CANDIDATE" || !auth.candidateId) {
        throw new ApiError(403, "FORBIDDEN", "Candidate sign-in required");
      }
      try {
        const view = await getCandidateResult(auth.candidateId);
        res.json(view);
      } catch (err) {
        if (err instanceof ApiError && (err.code === "RESULT_NOT_PUBLISHED" || err.status === 404)) {
          const [next] = await pg()`
            select revision_no, publish_at, status from result.result_revisions
            where exam_id = ${DEFAULT_EXAM_ID}::uuid and status = 'SCHEDULED'
            order by publish_at asc limit 1
          `;
          res.json({
            published: false,
            message: "Results have not been announced yet.",
            scheduledFor: next ? next.publish_at : null,
          });
          return;
        }
        throw err;
      }
    }),
  );

  router.get(
    "/api/result/me/history",
    asyncHandler(async (req, res) => {
      const auth = requireAuth(req);
      if (!auth.candidateId) throw notFound("No candidate profile is linked to this account");
      res.json({ revisions: await getCandidateHistory(auth.candidateId) });
    }),
  );

  router.get(
    "/api/result/revisions",
    asyncHandler(async (_req, res) => {
      const revisions = await listPublishedRevisions();
      res.json({ revisions });
    }),
  );

  router.get(
    "/api/result/departments/me",
    requireRole("DEPARTMENT", "EXAM_ADMIN", "RESULT_ADMIN"),
    asyncHandler(async (req, res) => {
      const auth = requireAuth(req);
      const deptId =
        auth.role === "DEPARTMENT"
          ? auth.departmentId
          : (req.query.departmentId as string) || auth.departmentId;
      if (!deptId) throw badRequest("This account is not linked to a department");
      const depts = await loadDepartments();
      const dept = depts.find((d) => d.id === deptId);
      if (!dept) throw notFound("Department not found");
      const meta = await getPublishedMeta();
      if (!meta) {
        res.json({
          department: dept,
          published: false,
          revision: null,
          selected: [],
          total: 0,
        });
        return;
      }
      const { limit, offset } = pageParams(req, 100, 500);
      const rows = await pg()`
        select e.rank, e.candidate_id, e.application_id, e.normalised_score, e.raw_score, e.shift_id,
          cp.name as candidate_name, s.code as shift_code
        from result.result_entries e
        left join result.candidate_profiles cp on cp.candidate_id = e.candidate_id
        left join examination.shifts s on s.id = e.shift_id
        where e.revision_id = ${meta.revisionId}::uuid and e.department_id = ${dept.id}::uuid and e.selected
        order by e.rank asc
        limit ${limit} offset ${offset}
      `;
      const [count] = await pg()`
        select count(*)::int as n from result.result_entries
        where revision_id = ${meta.revisionId}::uuid and department_id = ${dept.id}::uuid and selected
      `;
      res.json({
        department: dept,
        published: true,
        revision: { id: meta.revisionId, revisionNo: meta.revisionNo, publishedAt: meta.publishedAt, reason: meta.reason },
        selected: rows.map((r: any) => ({
          rank: Number(r.rank),
          candidateId: r.candidate_id,
          applicationId: r.application_id,
          candidateName: r.candidate_name || "Candidate",
          normalisedScore: Number(r.normalised_score).toFixed(2),
          rawScore: Number(r.raw_score).toFixed(2),
          shiftCode: r.shift_code,
        })),
        total: count.n,
        limit,
        offset,
      });
    }),
  );

  // -------------------------------------------------------------------------
  // Admin
  // -------------------------------------------------------------------------

  router.get(
    "/api/result/admin/overview",
    requireRole(...STAFF_ROLES),
    asyncHandler(async (_req, res) => {
      const [activeNorm] = await pg()`
        select * from result.normalisations
        where exam_id = ${DEFAULT_EXAM_ID}::uuid and status = 'ACTIVE' limit 1
      `;
      const versions = await pg()`
        select n.id, n.version, n.status, n.overall_mean, n.overall_stddev, n.candidate_count, n.reason,
          n.created_at, n.key_versions, n.input_hash,
          (select count(*)::int from result.merit_entries m where m.normalisation_id = n.id) as merit_count,
          (select count(*)::int from result.merit_entries m where m.normalisation_id = n.id and m.selected) as selected_count
        from result.normalisations n
        where n.exam_id = ${DEFAULT_EXAM_ID}::uuid
        order by n.version desc
      `;
      let stats: any[] = [];
      if (activeNorm) {
        stats = await pg()`
          select ss.shift_id, s.code as shift_code, ss.mean, ss.stddev, ss.candidate_count
          from result.shift_stats ss
          join examination.shifts s on s.id = ss.shift_id
          where ss.normalisation_id = ${activeNorm.id}::uuid
          order by s.code asc
        `;
        // Key version lookup per shift (key_versions is keyed by shift id).
        const keyIds = Object.values((activeNorm.key_versions || {}) as Record<string, string>);
        const keys = keyIds.length
          ? await pg()`select id, shift_id, version, status from assessment.answer_keys where id = any(${keyIds}::uuid[])`
          : [];
        stats = stats.map((s: any) => {
          const key = keys.find((k: any) => k.id === (activeNorm.key_versions || {})[s.shift_id]);
          return {
            shiftId: s.shift_id,
            shiftCode: s.shift_code,
            mean: Number(s.mean).toFixed(4),
            stddev: Number(s.stddev).toFixed(4),
            candidateCount: Number(s.candidate_count),
            keyVersionId: key?.id || null,
            keyVersion: key?.version ?? null,
            keyStatus: key?.status ?? null,
          };
        });
      }
      const revisions = await pg()`
        select r.*, (select count(*)::int from result.result_entries e where e.revision_id = r.id) as entry_count,
          (select count(*)::int from result.result_entries e where e.revision_id = r.id and e.selected) as selected_count
        from result.result_revisions r where r.exam_id = ${DEFAULT_EXAM_ID}::uuid
        order by r.revision_no desc limit 20
      `;
      const scoring = await pg()`
        select ss.key_version_id, ss.total_sheets, ss.scored_sheets, ss.pending, ss.manual_review, ss.quarantined,
          ss.flagged, ss.completed_at, k.shift_id, s.code as shift_code, k.version as key_version, k.status as key_status
        from result.scoring_status ss
        left join assessment.answer_keys k on k.id = ss.key_version_id
        left join examination.shifts s on s.id = k.shift_id
        order by s.code asc, k.version desc
      `;
      const depts = await loadDepartments();
      let preview: any[] = [];
      if (activeNorm) {
        preview = await pg()`
          select m.rank, m.candidate_id, m.application_id, m.normalised_score, m.raw_score, m.wrong, m.selected,
            m.department_id, cp.name as candidate_name, s.code as shift_code
          from result.merit_entries m
          left join result.candidate_profiles cp on cp.candidate_id = m.candidate_id
          left join examination.shifts s on s.id = m.shift_id
          where m.normalisation_id = ${activeNorm.id}::uuid
          order by m.rank asc limit 10
        `;
      }
      const offsetMs = await getClockOffset();
      const published = revisions.find((r: any) => r.status === "PUBLISHED") || null;
      res.json({
        examId: DEFAULT_EXAM_ID,
        activeNormalisation: activeNorm
          ? {
              id: activeNorm.id,
              version: Number(activeNorm.version),
              status: activeNorm.status,
              overallMean: Number(activeNorm.overall_mean).toFixed(4),
              overallStddev: Number(activeNorm.overall_stddev).toFixed(4),
              candidateCount: Number(activeNorm.candidate_count),
              reason: activeNorm.reason,
              createdAt: activeNorm.created_at,
              keyVersions: activeNorm.key_versions,
              inputHash: activeNorm.input_hash,
              meritCount: versions.find((v: any) => v.id === activeNorm.id)?.merit_count ?? 0,
              selectedCount: versions.find((v: any) => v.id === activeNorm.id)?.selected_count ?? 0,
            }
          : null,
        shiftStats: stats,
        normalisations: versions.map((v: any) => ({
          id: v.id,
          version: Number(v.version),
          status: v.status,
          overallMean: Number(v.overall_mean).toFixed(4),
          overallStddev: Number(v.overall_stddev).toFixed(4),
          candidateCount: Number(v.candidate_count),
          reason: v.reason,
          createdAt: v.created_at,
          meritCount: v.merit_count,
          selectedCount: v.selected_count,
        })),
        revisions: revisions.map((r: any) => ({ ...mapRevision(r), entryCount: r.entry_count, selectedCount: r.selected_count })),
        published: published ? { ...mapRevision(published), entryCount: published.entry_count, selectedCount: published.selected_count } : null,
        scoring: scoring.map((s: any) => ({
          keyVersionId: s.key_version_id,
          shiftId: s.shift_id,
          shiftCode: s.shift_code,
          keyVersion: s.key_version,
          keyStatus: s.key_status,
          totalSheets: s.total_sheets,
          scoredSheets: s.scored_sheets,
          pending: s.pending,
          manualReview: s.manual_review,
          quarantined: s.quarantined,
          flagged: s.flagged,
          completedAt: s.completed_at,
        })),
        departments: depts,
        posts: depts.reduce((a, d) => a + d.vacancies, 0) || POSTS,
        preview: preview.map((p: any) => ({
          rank: Number(p.rank),
          candidateId: p.candidate_id,
          applicationId: p.application_id,
          candidateName: p.candidate_name,
          shiftCode: p.shift_code,
          normalisedScore: Number(p.normalised_score).toFixed(2),
          rawScore: Number(p.raw_score).toFixed(2),
          wrong: Number(p.wrong),
          selected: !!p.selected,
          departmentId: p.department_id,
        })),
        clock: { offsetMs, effectiveNow: new Date(Date.now() + offsetMs).toISOString() },
      });
    }),
  );

  router.get(
    "/api/result/admin/normalisations",
    requireRole(...STAFF_ROLES),
    asyncHandler(async (_req, res) => {
      const rows = await pg()`
        select n.*, (select count(*)::int from result.merit_entries m where m.normalisation_id = n.id) as merit_count
        from result.normalisations n where n.exam_id = ${DEFAULT_EXAM_ID}::uuid order by n.version desc
      `;
      res.json({
        normalisations: rows.map((n: any) => ({
          id: n.id,
          version: Number(n.version),
          status: n.status,
          overallMean: Number(n.overall_mean).toFixed(4),
          overallStddev: Number(n.overall_stddev).toFixed(4),
          candidateCount: n.candidate_count,
          reason: n.reason,
          inputHash: n.input_hash,
          keyVersions: n.key_versions,
          meritCount: n.merit_count,
          createdAt: n.created_at,
        })),
      });
    }),
  );

  router.get(
    "/api/result/admin/normalisations/:id",
    requireRole(...STAFF_ROLES),
    asyncHandler(async (req, res) => {
      const [norm] = await pg()`select * from result.normalisations where id = ${req.params.id}::uuid`;
      if (!norm) throw notFound("Normalisation not found");
      const stats = await pg()`
        select ss.shift_id, s.code as shift_code, ss.mean, ss.stddev, ss.candidate_count
        from result.shift_stats ss join examination.shifts s on s.id = ss.shift_id
        where ss.normalisation_id = ${norm.id}::uuid order by s.code
      `;
      const entries = await pg()`
        select m.rank, m.candidate_id, m.application_id, m.shift_id, m.raw_score, m.normalised_score, m.wrong,
          m.dob::text as dob, m.selected, m.department_id, cp.name as candidate_name
        from result.merit_entries m left join result.candidate_profiles cp on cp.candidate_id = m.candidate_id
        where m.normalisation_id = ${norm.id}::uuid order by m.rank asc limit 50
      `;
      res.json({
        normalisation: {
          id: norm.id,
          version: Number(norm.version),
          status: norm.status,
          overallMean: Number(norm.overall_mean).toFixed(4),
          overallStddev: Number(norm.overall_stddev).toFixed(4),
          candidateCount: norm.candidate_count,
          reason: norm.reason,
          inputHash: norm.input_hash,
          keyVersions: norm.key_versions,
          createdAt: norm.created_at,
        },
        shiftStats: stats.map((s: any) => ({
          shiftId: s.shift_id,
          shiftCode: s.shift_code,
          mean: Number(s.mean).toFixed(4),
          stddev: Number(s.stddev).toFixed(4),
          candidateCount: s.candidate_count,
        })),
        entries: entries.map((e: any) => ({
          rank: Number(e.rank),
          candidateId: e.candidate_id,
          applicationId: e.application_id,
          candidateName: e.candidate_name,
          shiftId: e.shift_id,
          rawScore: Number(e.raw_score).toFixed(2),
          normalisedScore: Number(e.normalised_score).toFixed(2),
          wrong: e.wrong,
          dob: e.dob,
          selected: !!e.selected,
          departmentId: e.department_id,
        })),
      });
    }),
  );

  router.post(
    "/api/result/admin/normalisations/recompute",
    requireRole("RESULT_ADMIN", "EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const body = recomputeSchema.parse(req.body || {});
      const result = await computeAndStoreNormalisation({
        examId: DEFAULT_EXAM_ID,
        reason: body.reason || "Manual normalisation recompute",
        overrides: body.overrides,
        activate: body.activate,
        keyVersions: body.keyVersions,
        correlationId: req.correlationId,
      });
      const { normalisation, reused, entries, checksum, shifts } = result;
      const stats = await pg()`
        select shift_id, mean, stddev, candidate_count from result.shift_stats where normalisation_id = ${normalisation.id}::uuid
      `;
      res.status(reused ? 200 : 201).json({
        normalisation: {
          id: normalisation.id,
          version: Number(normalisation.version),
          status: normalisation.status,
          overallMean: Number(normalisation.overallMean ?? normalisation.overall_mean).toFixed(4),
          overallStddev: Number(normalisation.overallStddev ?? normalisation.overall_stddev).toFixed(4),
          candidateCount: Number(normalisation.candidateCount ?? normalisation.candidate_count),
          reason: normalisation.reason,
          keyVersions: normalisation.keyVersions ?? normalisation.key_versions,
        },
        reused,
        entryCount: entries.length,
        selectedCount: entries.filter((e) => e.selected).length,
        checksum,
        shiftStats: stats.map((s: any) => ({
          shiftId: s.shift_id,
          mean: Number(s.mean).toFixed(4),
          stddev: Number(s.stddev).toFixed(4),
          candidateCount: s.candidate_count,
        })),
        shifts,
      });
    }),
  );

  router.get(
    "/api/result/admin/revisions",
    requireRole(...STAFF_ROLES),
    asyncHandler(async (_req, res) => {
      const rows = await pg()`
        select r.*, (select count(*)::int from result.result_entries e where e.revision_id = r.id) as entry_count,
          (select count(*)::int from result.result_entries e where e.revision_id = r.id and e.selected) as selected_count
        from result.result_revisions r where r.exam_id = ${DEFAULT_EXAM_ID}::uuid
        order by r.revision_no desc
      `;
      res.json({
        revisions: rows.map((r: any) => ({ ...mapRevision(r), entryCount: r.entry_count, selectedCount: r.selected_count })),
      });
    }),
  );

  router.post(
    "/api/result/admin/revisions",
    requireRole("RESULT_ADMIN", "EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const body = createRevisionSchema.parse(req.body || {});
      if (!body.publishAt && !body.publishNow && !body.draft) {
        throw badRequest("Provide publishAt for a scheduled revision, publishNow: true, or draft: true");
      }
      const effectiveNowMs = await nowEffectiveMs();
      const publishAt = body.publishNow ? new Date(await nowEffectiveMs()) : body.publishAt ? new Date(body.publishAt) : new Date(effectiveNowMs);
      if (Number.isNaN(publishAt.getTime())) throw badRequest("publishAt must be a valid ISO timestamp");
      const created = await createRevision({
        examId: DEFAULT_EXAM_ID,
        normalisationId: body.normalisationId,
        reason: body.reason,
        publishAt,
        draft: body.draft && !body.publishNow,
        createdBy: req.auth?.email || null,
        correlationId: req.correlationId,
      });
      let outcome: any = null;
      if (body.publishNow || (!body.draft && publishAt.getTime() <= effectiveNowMs)) {
        outcome = await publishRevision(created.revision.id, {
          requireDue: true,
          correlationId: req.correlationId,
        });
      } else if (!body.draft) {
        await bus.publishJob(
          "q.result.publish",
          { revisionId: created.revision.id, examId: DEFAULT_EXAM_ID, correlationId: req.correlationId },
          { correlationId: req.correlationId, messageId: `result-publish:${created.revision.id}` },
        );
      }
      res.status(201).json({
        revision: outcome ? mapRevision(outcome.revision) : mapRevision(created.revision),
        entryCount: created.entryCount,
        checksum: created.checksum,
        published: !!outcome && !outcome.alreadyPublished,
        diff: outcome?.diff
          ? {
              added: outcome.diff.added.length,
              removed: outcome.diff.removed.length,
              scoreChanged: outcome.diff.scoreChanged.length,
              rankChanged: outcome.diff.rankChanged.length,
              selectionChanged: outcome.diff.selectionChanged.length,
              departmentChanged: outcome.diff.departmentChanged.length,
              affectedDepartments: outcome.affectedDepartmentIds.length,
            }
          : null,
      });
    }),
  );

  router.get(
    "/api/result/admin/revisions/:id",
    requireRole(...STAFF_ROLES),
    asyncHandler(async (req, res) => {
      const [rev] = await pg()`select * from result.result_revisions where id = ${req.params.id}::uuid`;
      if (!rev) throw notFound("Revision not found");
      const [norm] = await pg()`select * from result.normalisations where id = ${rev.normalisation_id}::uuid`;
      const stats = norm
        ? await pg()`
            select ss.shift_id, s.code as shift_code, ss.mean, ss.stddev, ss.candidate_count
            from result.shift_stats ss join examination.shifts s on s.id = ss.shift_id
            where ss.normalisation_id = ${norm.id}::uuid order by s.code
          `
        : [];
      const entries = await pg()`
        select e.rank, e.candidate_id, e.application_id, e.normalised_score, e.raw_score, e.wrong, e.selected,
          e.department_id, e.shift_id, cp.name as candidate_name, s.code as shift_code
        from result.result_entries e
        left join result.candidate_profiles cp on cp.candidate_id = e.candidate_id
        left join examination.shifts s on s.id = e.shift_id
        where e.revision_id = ${rev.id}::uuid order by e.rank asc limit 50
      `;
      const [counts] = await pg()`
        select count(*)::int as entries, count(*) filter (where selected)::int as selected
        from result.result_entries where revision_id = ${rev.id}::uuid
      `;
      res.json({
        revision: { ...mapRevision(rev), entryCount: counts.entries, selectedCount: counts.selected },
        normalisation: norm
          ? {
              id: norm.id,
              version: Number(norm.version),
              status: norm.status,
              overallMean: Number(norm.overall_mean).toFixed(4),
              overallStddev: Number(norm.overall_stddev).toFixed(4),
              candidateCount: norm.candidate_count,
              reason: norm.reason,
              keyVersions: norm.key_versions,
            }
          : null,
        shiftStats: stats.map((s: any) => ({
          shiftId: s.shift_id,
          shiftCode: s.shift_code,
          mean: Number(s.mean).toFixed(4),
          stddev: Number(s.stddev).toFixed(4),
          candidateCount: s.candidate_count,
        })),
        entries: entries.map((e: any) => ({
          rank: Number(e.rank),
          candidateId: e.candidate_id,
          applicationId: e.application_id,
          candidateName: e.candidate_name,
          shiftId: e.shift_id,
          shiftCode: e.shift_code,
          normalisedScore: Number(e.normalised_score).toFixed(2),
          rawScore: Number(e.raw_score).toFixed(2),
          wrong: e.wrong,
          selected: !!e.selected,
          departmentId: e.department_id,
        })),
      });
    }),
  );

  router.post(
    "/api/result/admin/revisions/:id/schedule",
    requireRole("RESULT_ADMIN", "EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const body = scheduleSchema.parse(req.body || {});
      const publishAt = new Date(body.publishAt);
      if (Number.isNaN(publishAt.getTime())) throw badRequest("publishAt must be a valid ISO timestamp");
      const [rev] = await pg()`select * from result.result_revisions where id = ${req.params.id}::uuid`;
      if (!rev) throw notFound("Revision not found");
      if (!["DRAFT", "SCHEDULED"].includes(rev.status)) {
        throw conflict(`Revision ${rev.revision_no} is ${rev.status} and cannot be scheduled`);
      }
      await pg()`update result.result_revisions set status = 'SCHEDULED', publish_at = ${publishAt.toISOString()}::timestamptz where id = ${rev.id}::uuid`;
      let published = false;
      const now = await nowEffectiveMs();
      if (publishAt.getTime() <= now) {
        const outcome = await publishRevision(rev.id, { requireDue: true, correlationId: req.correlationId });
        published = !outcome.alreadyPublished;
      } else {
        await bus.publishJob(
          "q.result.publish",
          { revisionId: rev.id, examId: rev.exam_id, correlationId: req.correlationId },
          { correlationId: req.correlationId, messageId: `result-publish:${rev.id}` },
        );
      }
      const [updated] = await pg()`select * from result.result_revisions where id = ${rev.id}::uuid`;
      res.json({ revision: mapRevision(updated), published });
    }),
  );

  router.post(
    "/api/result/admin/revisions/:id/publish",
    requireRole("RESULT_ADMIN", "EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const outcome = await publishRevision(req.params.id, {
        requireDue: true,
        correlationId: req.correlationId,
      });
      res.json({
        revision: mapRevision(outcome.revision),
        alreadyPublished: outcome.alreadyPublished,
        previousRevisionId: outcome.previousRevisionId,
        affectedDepartments: outcome.affectedDepartmentIds.length,
        diff: outcome.diff
          ? {
              added: outcome.diff.added.length,
              removed: outcome.diff.removed.length,
              scoreChanged: outcome.diff.scoreChanged.length,
              rankChanged: outcome.diff.rankChanged.length,
              selectionChanged: outcome.diff.selectionChanged.length,
              departmentChanged: outcome.diff.departmentChanged.length,
              affectedDepartments: outcome.affectedDepartmentIds,
            }
          : null,
      });
    }),
  );

  router.post(
    "/api/result/admin/revisions/:id/cancel",
    requireRole("RESULT_ADMIN", "EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const [rev] = await pg()`select * from result.result_revisions where id = ${req.params.id}::uuid`;
      if (!rev) throw notFound("Revision not found");
      if (!["DRAFT", "SCHEDULED"].includes(rev.status)) {
        throw conflict(`Revision ${rev.revision_no} is ${rev.status} and cannot be cancelled`);
      }
      const [updated] = await pg()`
        update result.result_revisions set status = 'CANCELLED' where id = ${rev.id}::uuid returning *
      `;
      res.json({ revision: mapRevision(updated) });
    }),
  );

  router.post(
    "/api/result/admin/merit/rebuild",
    requireRole("RESULT_ADMIN", "EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const normalisationId = req.body?.normalisationId ? String(req.body.normalisationId) : undefined;
      const outcome = await rebuildMeritList({
        normalisationId,
        examId: DEFAULT_EXAM_ID,
        correlationId: req.correlationId,
      });
      res.json(outcome);
    }),
  );

  router.post(
    "/api/result/admin/merit/reset",
    requireRole("RESULT_ADMIN", "EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      if (!isDemo()) throw new ApiError(403, "FORBIDDEN", "Deleting the merit list is only available in demo mode");
      const normalisationId = req.body?.normalisationId ? String(req.body.normalisationId) : null;
      let normId = normalisationId;
      if (!normId) {
        const [norm] = await pg()`
          select id from result.normalisations where exam_id = ${DEFAULT_EXAM_ID}::uuid and status = 'ACTIVE' limit 1
        `;
        normId = norm?.id || null;
      }
      if (!normId) throw notFound("No active normalisation to reset");
      const deleted = await db()
        .delete(meritEntries)
        .where(eq(meritEntries.normalisationId, normId))
        .returning({ id: meritEntries.id });
      res.json({ normalisationId: normId, deleted: deleted.length });
    }),
  );

  router.post(
    "/api/result/admin/read-model/rebuild",
    requireRole("RESULT_ADMIN", "EXAM_ADMIN"),
    asyncHandler(async (_req, res) => {
      const rebuilt = await rebuildReadModel(DEFAULT_EXAM_ID);
      await publishDueRevisions(DEFAULT_EXAM_ID);
      res.json({ rebuilt: rebuilt.revision, final: await getPublishedMeta(DEFAULT_EXAM_ID) });
    }),
  );

  router.get(
    "/api/result/admin/clock",
    requireRole(...STAFF_ROLES),
    asyncHandler(async (_req, res) => {
      const offsetMs = await getClockOffset();
      res.json({ offsetMs, effectiveNow: new Date(Date.now() + offsetMs).toISOString() });
    }),
  );

  router.post(
    "/api/result/admin/clock",
    requireRole("RESULT_ADMIN", "EXAM_ADMIN"),
    asyncHandler(async (req, res) => {
      const body = clockSchema.parse(req.body || {});
      let offset = await getClockOffset();
      if (body.reset) offset = 0;
      else if (body.offsetMs !== undefined) offset = body.offsetMs;
      else if (body.advanceMs !== undefined) offset += body.advanceMs;
      else throw badRequest("Provide offsetMs, advanceMs or reset");
      await setClockOffset(offset);
      res.json({ offsetMs: offset, effectiveNow: new Date(Date.now() + offset).toISOString() });
    }),
  );

  // -------------------------------------------------------------------------
  // Internal (service-to-service)
  // -------------------------------------------------------------------------

  router.get(
    "/api/result/internal/revisions/:id/recipients",
    requireService,
    asyncHandler(async (req, res) => {
      const limit = Math.min(Math.max(Number(req.query.limit) || 1000, 1), 5000);
      const offset = Math.max(Number(req.query.offset) || 0, 0);
      const [rev] = await pg()`
        select id, revision_no, reason, published_at, exam_id from result.result_revisions
        where id = ${req.params.id}::uuid and published_at is not null
      `;
      if (!rev) throw notFound("Published revision not found");
      const recipients = await listRevisionRecipients(rev.id, limit, offset);
      const [count] = await pg()`select count(*)::int as n from result.result_entries where revision_id = ${rev.id}::uuid`;
      res.json({
        revision: {
          id: rev.id,
          revisionNo: Number(rev.revision_no),
          reason: rev.reason,
          publishedAt: rev.published_at,
          examId: rev.exam_id,
        },
        total: count.n,
        limit,
        offset,
        recipients,
      });
    }),
  );

  router.get(
    "/api/result/internal/revisions/latest",
    requireService,
    asyncHandler(async (_req, res) => {
      const meta = await getPublishedMeta(DEFAULT_EXAM_ID);
      res.json({ revision: meta });
    }),
  );

  router.get(
    "/api/result/internal/departments",
    requireService,
    asyncHandler(async (_req, res) => {
      res.json({ departments: await loadDepartments() });
    }),
  );

  return router;
}

export { and, asc, desc, eq, sql, candidateProfiles, resultEntries, resultRevisions, shiftStats, normalisations };
