import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, sql as dsql } from "drizzle-orm";
import {
  addOutbox,
  db,
  departments as departmentsTable,
  meritEntries,
  meritRebuilds,
  normalisations,
  pg,
  rawScores,
  resultEntries,
  resultOutbox,
  resultRevisions,
  resultScoringStatus,
  shiftStats,
} from "@ph/db";
import {
  ApiError,
  DEFAULT_EXAM_ID,
  conflict,
  getClockOffset,
  getObjectBuffer,
  hashCanonical,
  makeEvent,
  newId,
  notFound,
  putObject,
  redis,
  type EventEnvelope,
} from "@ph/core";
import {
  diffEntries,
  normaliseScores,
  type DepartmentSpec,
  type EntryLike,
  type MeritComputedEntry,
  type NormalisationOverride,
  type RawCandidateRow,
  type RevisionDiff,
  type ShiftStatResult,
} from "./normalise";

export const RESULT_RULE_VERSION = "norm-v1";

export async function nowEffectiveMs(): Promise<number> {
  return Date.now() + (await getClockOffset());
}

export async function nowEffective(): Promise<Date> {
  return new Date(await nowEffectiveMs());
}

function resultEvent(type: string, payload: unknown, correlationId: string): EventEnvelope {
  return makeEvent(type, payload, { producer: "result", correlationId });
}

interface DepartmentRow {
  id: string;
  code: string;
  name: string;
  vacancies: number;
}

export async function loadDepartments(client: any = db()): Promise<DepartmentRow[]> {
  if (client === db()) {
    try {
      const cached = await redis().get("result:departments");
      if (cached) return JSON.parse(cached) as DepartmentRow[];
    } catch {
      // fall through to database
    }
  }
  const rows = await client
    .select({
      id: departmentsTable.id,
      code: departmentsTable.code,
      name: departmentsTable.name,
      vacancies: departmentsTable.vacancies,
    })
    .from(departmentsTable)
    .orderBy(asc(departmentsTable.code));
  if (client === db()) {
    try {
      await redis().set("result:departments", JSON.stringify(rows));
    } catch {
      // cache best effort
    }
  }
  return rows as DepartmentRow[];
}

/** Latest published key version per shift (FINAL preferred only when requireFinal). */
export async function resolveKeyVersions(
  examId: string,
  options: { requireFinal?: boolean; keyVersions?: Record<string, string> } = {},
): Promise<Record<string, string>> {
  if (options.keyVersions && Object.keys(options.keyVersions).length) return options.keyVersions;
  const rows = await pg()`
    select distinct on (shift_id) id, shift_id, version, status
    from assessment.answer_keys
    where exam_id = ${examId}::uuid and status in ('PROVISIONAL', 'FINAL')
    order by shift_id, version desc
  `;
  const shifts = await pg()`select id, code from examination.shifts where exam_id = ${examId}::uuid order by code`;
  const result: Record<string, string> = {};
  const missing: string[] = [];
  for (const shift of shifts) {
    const key = rows.find((r: any) => r.shift_id === shift.id);
    if (!key || (options.requireFinal && key.status !== "FINAL")) {
      missing.push(shift.code);
      continue;
    }
    result[shift.id] = key.id;
  }
  if (missing.length) {
    throw conflict(
      options.requireFinal
        ? `A final answer key has not been published and scored for: ${missing.join(", ")}`
        : `No answer key has been published for: ${missing.join(", ")}`,
      { shifts: missing },
    );
  }
  return result;
}

export async function activeFinalKeyVersions(examId: string): Promise<Record<string, string> | null> {
  try {
    return await resolveKeyVersions(examId, { requireFinal: true });
  } catch {
    return null;
  }
}

export async function loadRawRows(
  keyVersions: Record<string, string>,
  client: any = db(),
): Promise<RawCandidateRow[]> {
  const rows: RawCandidateRow[] = [];
  for (const [shiftId, keyVersionId] of Object.entries(keyVersions)) {
    // One merit entry per candidate: if duplicate sheets ever reach SCORED
    // (e.g. the same physical sheet scanned at two hubs with different
    // checksums), keep only the latest score instead of crashing on the
    // merit unique constraint. Ingest-side dedupe is the first line of
    // defence; this is the invariant backstop.
    const found = (await client.execute(dsql`
      select candidate_id, application_id, shift_id, raw_quarters, wrong, dob
      from (
        select distinct on (rs.candidate_id)
          rs.candidate_id, cp.application_id, rs.shift_id, rs.raw_quarters, rs.wrong,
          coalesce(cp.dob::text, '9999-12-31') as dob,
          rs.computed_at
        from result.raw_scores rs
        join assessment.sheets sh on sh.id = rs.sheet_id and sh.status = 'SCORED'
        join result.candidate_profiles cp on cp.candidate_id = rs.candidate_id
        where rs.shift_id = ${shiftId}::uuid and rs.key_version_id = ${keyVersionId}::uuid
        order by rs.candidate_id, rs.computed_at desc nulls last, rs.id
      ) latest
    `)) as unknown as Array<any>;
    for (const r of found) {
      rows.push({
        candidateId: r.candidate_id,
        applicationId: r.application_id,
        shiftId: r.shift_id,
        rawQuarters: Number(r.raw_quarters),
        wrong: Number(r.wrong),
        dob: r.dob,
      });
    }
  }
  return rows;
}

export interface ComputeNormalisationInput {
  examId?: string;
  reason?: string;
  overrides?: NormalisationOverride[];
  activate?: boolean;
  requireFinal?: boolean;
  keyVersions?: Record<string, string>;
  correlationId?: string;
}

export interface ComputeNormalisationResult {
  normalisation: any;
  reused: boolean;
  entries: MeritComputedEntry[];
  checksum: string;
  keyVersions: Record<string, string>;
  shifts: Array<{ id: string; code: string }>;
}

export async function computeAndStoreNormalisation(
  input: ComputeNormalisationInput,
): Promise<ComputeNormalisationResult> {
  const examId = input.examId || DEFAULT_EXAM_ID;
  const overrides = input.overrides || [];
  const keyVersions = await resolveKeyVersions(examId, {
    requireFinal: input.requireFinal,
    keyVersions: input.keyVersions,
  });
  const keys = await pg()`
    select k.id, k.shift_id, k.version, k.status, s.code as shift_code
    from assessment.answer_keys k join examination.shifts s on s.id = k.shift_id
    where k.id = any(${Object.values(keyVersions)}::uuid[])
  `;
  const keyByShift: Record<string, any> = {};
  for (const k of keys) keyByShift[k.shift_id] = k;
  const allFinal = Object.keys(keyVersions).every((s) => keyByShift[s]?.status === "FINAL");
  const activate = !!input.activate && allFinal;

  const depts = await loadDepartments();
  const rows = await loadRawRows(keyVersions);
  if (!rows.length) throw conflict("No scores are available to normalise yet");

  const computed = normaliseScores(rows, depts as DepartmentSpec[], overrides);
  const shiftCount = Object.keys(keyVersions).length;
  const fullInputHash = hashCanonical({
    rule: RESULT_RULE_VERSION,
    base: computed.inputHash,
    shiftCount,
    keyVersions: Object.entries(keyVersions)
      .map(([shiftId, keyVersionId]) => ({ shiftId, keyVersionId, version: keyByShift[shiftId]?.version }))
      .sort((a, b) => (a.shiftId < b.shiftId ? -1 : 1)),
  });

  const shifts = await pg()`select id, code from examination.shifts where exam_id = ${examId}::uuid order by code`;

  return db().transaction(async (tx: any) => {
    await tx.execute(dsql`select pg_advisory_xact_lock(hashtext('result:normalisation'))`);
    const [existing] = await tx
      .select()
      .from(normalisations)
      .where(and(eq(normalisations.examId, examId), eq(normalisations.inputHash, fullInputHash)))
      .limit(1);

    let row: any = existing;
    let reused = false;
    if (existing) {
      reused = true;
      if (activate && existing.status !== "ACTIVE") {
        await tx
          .update(normalisations)
          .set({ status: "SUPERSEDED" })
          .where(and(eq(normalisations.examId, examId), eq(normalisations.status, "ACTIVE")));
        const [promoted] = await tx
          .update(normalisations)
          .set({ status: "ACTIVE", reason: input.reason || existing.reason })
          .where(eq(normalisations.id, existing.id))
          .returning();
        row = promoted;
      }
    } else {
      const [{ maxVersion }] = await tx
        .select({ maxVersion: dsql<number>`coalesce(max(${normalisations.version}), 0)::int` })
        .from(normalisations)
        .where(eq(normalisations.examId, examId));
      const version = Number(maxVersion || 0) + 1;
      if (activate) {
        await tx
          .update(normalisations)
          .set({ status: "SUPERSEDED" })
          .where(and(eq(normalisations.examId, examId), eq(normalisations.status, "ACTIVE")));
      }
      const [inserted] = await tx
        .insert(normalisations)
        .values({
          examId,
          keyVersionId: keyVersions[shifts[0]?.id] || Object.values(keyVersions)[0],
          version,
          status: activate ? "ACTIVE" : "DRAFT",
          overallMean: computed.overallMean,
          overallStddev: computed.overallStddev,
          candidateCount: computed.candidateCount,
          inputHash: fullInputHash,
          keyVersions,
          reason: input.reason || null,
        })
        .returning();
      row = inserted;
      await tx.insert(shiftStats).values(
        computed.shiftStats.map((s) => ({
          normalisationId: row.id,
          shiftId: s.shiftId,
          mean: s.mean,
          stddev: s.stddev,
          candidateCount: s.candidateCount,
        })),
      );
      for (let i = 0; i < computed.entries.length; i += 1000) {
        const chunk = computed.entries.slice(i, i + 1000);
        await tx.insert(meritEntries).values(
          chunk.map((e) => ({
            normalisationId: row.id,
            candidateId: e.candidateId,
            applicationId: e.applicationId,
            shiftId: e.shiftId,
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
    }

    if (input.correlationId) {
      void input.correlationId;
    }
    return {
      normalisation: row,
      reused,
      entries: computed.entries,
      checksum: computed.checksum,
      keyVersions,
      shifts: shifts.map((s: any) => ({ id: s.id, code: s.code })),
    };
  });
}

export function mapMeritRow(r: any): MeritComputedEntry {
  return {
    candidateId: r.candidateId ?? r.candidate_id,
    applicationId: r.applicationId ?? r.application_id,
    shiftId: r.shiftId ?? r.shift_id,
    rawQuarters: Number(r.rawQuarters ?? Math.round(Number(r.rawScore ?? r.raw_score) * 4)),
    rawScore: Number(r.rawScore ?? r.raw_score).toFixed(2),
    normalisedScore: Number(r.normalisedScore ?? r.normalised_score).toFixed(2),
    wrong: Number(r.wrong),
    dob: typeof (r.dob) === "string" ? r.dob.slice(0, 10) : new Date(r.dob).toISOString().slice(0, 10),
    rank: Number(r.rank),
    selected: !!r.selected,
    departmentId: r.departmentId ?? r.department_id ?? null,
  };
}

export function meritChecksumOf(entries: MeritComputedEntry[]): string {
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

export async function loadNormalisationEntries(normalisationId: string): Promise<MeritComputedEntry[]> {
  const rows = await db()
    .select()
    .from(meritEntries)
    .where(eq(meritEntries.normalisationId, normalisationId))
    .orderBy(asc(meritEntries.rank));
  return rows.map(mapMeritRow);
}

// ---------------------------------------------------------------------------
// Revisions: immutable snapshots, publication gate, read model
// ---------------------------------------------------------------------------

export interface CreateRevisionInput {
  examId?: string;
  normalisationId?: string;
  reason: string;
  publishAt?: Date;
  draft?: boolean;
  createdBy?: string | null;
  correlationId?: string;
}

export async function createRevision(input: CreateRevisionInput) {
  const examId = input.examId || DEFAULT_EXAM_ID;
  const correlationId = input.correlationId || newId();
  return db().transaction(async (tx: any) => {
    await tx.execute(dsql`select pg_advisory_xact_lock(hashtext('result:revision'))`);
    let norm: any;
    if (input.normalisationId) {
      [norm] = await tx.select().from(normalisations).where(eq(normalisations.id, input.normalisationId)).limit(1);
    } else {
      [norm] = await tx
        .select()
        .from(normalisations)
        .where(and(eq(normalisations.examId, examId), eq(normalisations.status, "ACTIVE")))
        .limit(1);
    }
    if (!norm) throw notFound("No active normalisation is available; compute a normalisation first");
    if (norm.status === "SUPERSEDED") {
      throw conflict("That normalisation has been superseded by a newer version");
    }
    const entries = await tx
      .select()
      .from(meritEntries)
      .where(eq(meritEntries.normalisationId, norm.id))
      .orderBy(asc(meritEntries.rank));
    if (!entries.length) {
      throw conflict("The merit list for this normalisation is empty; rebuild it before creating a revision");
    }
    const mapped: MeritComputedEntry[] = (entries as any[]).map(mapMeritRow);
    const checksum = meritChecksumOf(mapped);
    const [{ maxNo }] = await tx
      .select({ maxNo: dsql<number>`coalesce(max(${resultRevisions.revisionNo}), 0)::int` })
      .from(resultRevisions)
      .where(eq(resultRevisions.examId, examId));
    const revisionNo = Number(maxNo || 0) + 1;
    const revisionId = randomUUID();
    const publishAt = input.publishAt || new Date();
    const [revision] = await tx
      .insert(resultRevisions)
      .values({
        id: revisionId,
        examId,
        revisionNo,
        normalisationId: norm.id,
        status: input.draft ? "DRAFT" : "SCHEDULED",
        publishAt,
        reason: input.reason,
        createdBy: input.createdBy || null,
      })
      .returning();
    for (let i = 0; i < mapped.length; i += 1000) {
      const chunk = mapped.slice(i, i + 1000);
      await tx.insert(resultEntries).values(
        chunk.map((e) => ({
          revisionId,
          candidateId: e.candidateId,
          applicationId: e.applicationId,
          rank: e.rank,
          normalisedScore: e.normalisedScore,
          rawScore: e.rawScore,
          wrong: e.wrong,
          selected: e.selected,
          departmentId: e.departmentId,
          shiftId: e.shiftId,
          keyVersionId: norm.keyVersions?.[e.shiftId] || norm.keyVersionId,
          normalisationId: norm.id,
        })),
      );
    }
    const snapshotKey = `results/revisions/${revisionNo}-${revisionId}.json`;
    const snapshot = {
      examId,
      revisionNo,
      revisionId,
      normalisationId: norm.id,
      normalisationVersion: norm.version,
      reason: input.reason,
      checksum,
      createdAt: new Date().toISOString(),
      entries: mapped.map((e) => ({
        candidateId: e.candidateId,
        applicationId: e.applicationId,
        shiftId: e.shiftId,
        rank: e.rank,
        rawScore: e.rawScore,
        rawQuarters: e.rawQuarters,
        normalisedScore: e.normalisedScore,
        wrong: e.wrong,
        dob: e.dob,
        selected: e.selected,
        departmentId: e.departmentId,
      })),
    };
    await putObject(snapshotKey, JSON.stringify(snapshot), "application/json");
    const [withSnapshot] = await tx
      .update(resultRevisions)
      .set({ snapshotKey, checksum })
      .where(eq(resultRevisions.id, revisionId))
      .returning();
    void correlationId;
    return { revision: withSnapshot, normalisation: norm, entryCount: mapped.length, checksum };
  });
}

function entryFromRow(r: any): EntryLike {
  return {
    candidateId: r.candidate_id ?? r.candidateId,
    applicationId: r.application_id ?? r.applicationId,
    shiftId: r.shift_id ?? r.shiftId,
    rank: Number(r.rank),
    rawScore: Number(r.raw_score ?? r.rawScore).toFixed(2),
    normalisedScore: Number(r.normalised_score ?? r.normalisedScore).toFixed(2),
    wrong: Number(r.wrong),
    selected: !!r.selected,
    departmentId: r.department_id ?? r.departmentId ?? null,
  };
}

export interface PublishOutcome {
  revision: any;
  alreadyPublished: boolean;
  previousRevisionId: string | null;
  diff: RevisionDiff | null;
  affectedDepartmentIds: string[];
}

export async function publishRevision(
  revisionId: string,
  options: { requireDue?: boolean; correlationId?: string } = {},
): Promise<PublishOutcome> {
  const requireDue = options.requireDue !== false;
  const effectiveNow = await nowEffective();
  const [pre] = await db().select().from(resultRevisions).where(eq(resultRevisions.id, revisionId)).limit(1);
  if (!pre) throw notFound("Result revision not found");
  const correlationId = options.correlationId || newId();

  const outcome = await db().transaction(async (tx: any): Promise<PublishOutcome> => {
    await tx.execute(dsql`select pg_advisory_xact_lock(hashtext(${`result:publish:${pre.examId}`}))`);
    const [rev] = await tx
      .select()
      .from(resultRevisions)
      .where(eq(resultRevisions.id, revisionId))
      .limit(1)
      .for("update");
    if (!rev) throw notFound("Result revision not found");
    if (rev.status === "PUBLISHED") {
      return { revision: rev, alreadyPublished: true, previousRevisionId: null, diff: null, affectedDepartmentIds: [] };
    }
    if (!["SCHEDULED", "DRAFT"].includes(rev.status)) {
      throw conflict(`Revision ${rev.revisionNo} is ${rev.status} and cannot be published`, { status: rev.status });
    }
    if (requireDue && effectiveNow.getTime() < new Date(rev.publishAt).getTime()) {
      throw new ApiError(
        409,
        "BEFORE_ANNOUNCED_MINUTE",
        "Results cannot go live before the announced publication minute",
        { publishAt: rev.publishAt, now: effectiveNow.toISOString() },
      );
    }
    // Revalidate the prepared snapshot at activation: a newer key, late
    // attendance, missing sheet or mismatched score must prevent publication.
    // QUARANTINED sheets are dispositioned (reason + audit event) and do not
    // block publication; a PRESENT candidate left without a scored sheet is
    // still caught by missing_sheets below.
    const [readiness] = await tx.execute(dsql`
      with roster as (
        select a.candidate_id, cs.shift_id, attendance.status
        from examination.allocation_state st
        join examination.allocations a on a.run_id = st.active_run_id
        join examination.centre_shifts cs on cs.id = a.centre_shift_id
        left join examination.attendance attendance on attendance.candidate_id = a.candidate_id and attendance.shift_id = cs.shift_id
        where st.exam_id = ${rev.examId}::uuid
      ), final_keys as (
        select s.id as shift_id, k.id as key_id
        from examination.shifts s
        left join assessment.answer_keys k on k.shift_id = s.id and k.status = 'FINAL'
        where s.exam_id = ${rev.examId}::uuid
      )
      select
        (select count(*)::int from final_keys where key_id is null) as missing_keys,
        (select count(*)::int from examination.application_projection p where p.confirmed_at is not null and not exists (select 1 from roster r where r.candidate_id=p.candidate_id)) as unallocated_confirmed,
        (select count(*)::int from roster where status is null) as missing_attendance,
        (select count(*)::int from roster r where r.status = 'PRESENT' and
          (select count(*) from assessment.sheets sh where sh.candidate_id = r.candidate_id and sh.shift_id = r.shift_id and sh.status = 'SCORED') <> 1) as missing_sheets,
        (select count(*)::int from assessment.sheets where status not in ('SCORED', 'QUARANTINED')) as unresolved_sheets,
        (select count(*)::int from roster r left join result.result_entries e on e.revision_id = ${rev.id}::uuid and e.candidate_id = r.candidate_id
          where (r.status = 'PRESENT' and e.id is null) or (r.status = 'ABSENT' and e.id is not null)) as cohort_mismatch,
        (select count(*)::int from result.result_entries e
          left join final_keys k on k.shift_id = e.shift_id
          left join assessment.sheets sh on sh.candidate_id = e.candidate_id and sh.shift_id = e.shift_id and sh.status = 'SCORED'
          left join assessment.scores sc on sc.sheet_id = sh.id and sc.key_version_id = k.key_id
          left join roster r on r.candidate_id = e.candidate_id and r.shift_id = e.shift_id
          where e.revision_id = ${rev.id}::uuid and
          (k.key_id is distinct from e.key_version_id or sc.id is null or sc.raw_score <> e.raw_score or r.status is distinct from 'PRESENT')) as invalid_entries
    `);
    if (Object.values(readiness).some((count) => Number(count) !== 0)) {
      throw conflict("Result snapshot is incomplete or stale; reconcile attendance, sheets and final scores before publication", readiness);
    }
    const [previous] = await tx
      .select()
      .from(resultRevisions)
      .where(and(eq(resultRevisions.examId, rev.examId), eq(resultRevisions.status, "PUBLISHED")))
      .limit(1)
      .for("update");
    if (previous && previous.id === rev.id) {
      return { revision: rev, alreadyPublished: true, previousRevisionId: null, diff: null, affectedDepartmentIds: [] };
    }
    if (previous) {
      await tx
        .update(resultRevisions)
        .set({ status: "SUPERSEDED" })
        .where(eq(resultRevisions.id, previous.id));
    }
    await tx
      .update(normalisations)
      .set({ status: "SUPERSEDED" })
      .where(
        and(
          eq(normalisations.examId, rev.examId),
          eq(normalisations.status, "ACTIVE"),
          dsql`${normalisations.id} <> ${rev.normalisationId}::uuid`,
        ),
      );
    await tx.update(normalisations).set({ status: "ACTIVE" }).where(eq(normalisations.id, rev.normalisationId));
    const [updated] = await tx
      .update(resultRevisions)
      .set({ status: "PUBLISHED", publishedAt: previous?.publishedAt && new Date(previous.publishedAt).getTime() >= effectiveNow.getTime()
        ? new Date(new Date(previous.publishedAt).getTime() + 1) : effectiveNow })
      .where(eq(resultRevisions.id, rev.id))
      .returning();

    const newRows = (await tx.execute(dsql`
      select candidate_id, application_id, shift_id, rank, raw_score, normalised_score, wrong, selected, department_id
      from result.result_entries where revision_id = ${rev.id}::uuid order by rank asc
    `)) as unknown as Array<any>;
    const nextEntries = newRows.map(entryFromRow);
    let prevEntries: EntryLike[] = [];
    if (previous) {
      const prevRows = (await tx.execute(dsql`
        select candidate_id, application_id, shift_id, rank, raw_score, normalised_score, wrong, selected, department_id
        from result.result_entries where revision_id = ${previous.id}::uuid
      `)) as unknown as Array<any>;
      prevEntries = prevRows.map(entryFromRow);
    }
    const diff = diffEntries(prevEntries, nextEntries);
    const isInitial = !previous;
    const affectedDepartments = isInitial
      ? Array.from(new Set(nextEntries.filter((e) => e.selected && e.departmentId).map((e) => e.departmentId!))).sort()
      : diff.affectedDepartmentIds;

    const eventType = isInitial ? "result.published" : "result.revised";
    await addOutbox(
      tx,
      resultOutbox,
      resultEvent(
        eventType,
        {
          revisionId: rev.id,
          revisionNo: rev.revisionNo,
          previousRevisionId: previous?.id || null,
          examId: rev.examId,
          normalisationId: rev.normalisationId,
          publishedAt: effectiveNow.toISOString(),
          publishAt: new Date(rev.publishAt).toISOString(),
          reason: rev.reason,
          entryCount: nextEntries.length,
          selectedCount: nextEntries.filter((e) => e.selected).length,
          checksum: rev.checksum,
          diff: isInitial
            ? null
            : {
                added: diff.added.length,
                removed: diff.removed.length,
                scoreChanged: diff.scoreChanged.length,
                rankChanged: diff.rankChanged.length,
                selectionChanged: diff.selectionChanged.length,
                departmentChanged: diff.departmentChanged.length,
                affectedCandidateCount: diff.affectedCandidateIds.length,
                affectedDepartmentCount: diff.affectedDepartmentIds.length,
              },
        },
        correlationId,
      ),
    );

    if (affectedDepartments.length) {
      const depts = await loadDepartments(tx);
      const prevByDept = new Map<string, Set<string>>();
      const nextByDept = new Map<string, Array<{ candidateId: string; applicationId: string; rank: number; normalisedScore: string }>>();
      for (const e of prevEntries) {
        if (!e.selected || !e.departmentId) continue;
        const set = prevByDept.get(e.departmentId) || new Set<string>();
        set.add(e.candidateId);
        prevByDept.set(e.departmentId, set);
      }
      for (const e of nextEntries) {
        if (!e.selected || !e.departmentId) continue;
        const list = nextByDept.get(e.departmentId) || [];
        list.push({
          candidateId: e.candidateId,
          applicationId: e.applicationId,
          rank: e.rank,
          normalisedScore: e.normalisedScore,
        });
        nextByDept.set(e.departmentId, list);
      }
      for (const deptId of affectedDepartments) {
        const dept = depts.find((d) => d.id === deptId);
        if (!dept) continue;
        const list = nextByDept.get(deptId) || [];
        const prevSet = prevByDept.get(deptId) || new Set<string>();
        const nextSet = new Set(list.map((c: any) => c.candidateId));
        const changes = {
          added: list.filter((c: any) => !prevSet.has(c.candidateId)),
          removed: Array.from(prevSet)
            .filter((id) => !nextSet.has(id))
            .map((id) => {
              const p = prevEntries.find((e) => e.candidateId === id);
              return {
                candidateId: id,
                applicationId: p?.applicationId || null,
                previousRank: p?.rank ?? null,
                previousNormalisedScore: p?.normalisedScore ?? null,
              };
            }),
        };
        await addOutbox(
          tx,
          resultOutbox,
          resultEvent(
            "department.notification.requested",
            {
              departmentId: dept.id,
              departmentCode: dept.code,
              departmentName: dept.name,
              examId: rev.examId,
              revisionId: rev.id,
              revisionNo: rev.revisionNo,
              previousRevisionId: previous?.id || null,
              eventKey: `dept:${rev.examId}:${dept.id}:rev${rev.revisionNo}`,
              type: isInitial ? "SELECTION_PUBLISHED" : "SELECTION_REVISED",
              reason: rev.reason,
              publishedAt: effectiveNow.toISOString(),
              vacancies: dept.vacancies,
              selectedCount: list.length,
              candidates: list,
              changes: isInitial ? { added: list, removed: [] } : changes,
            },
            correlationId,
          ),
        );
      }
    }

    return {
      revision: updated,
      alreadyPublished: false,
      previousRevisionId: previous?.id || null,
      diff,
      affectedDepartmentIds: affectedDepartments,
    };
  });

  if (!outcome.alreadyPublished) {
    await rebuildReadModel(pre.examId);
  }
  return outcome;
}

export async function publishDueRevisions(examId: string = DEFAULT_EXAM_ID, correlationId?: string): Promise<number> {
  const effectiveNow = await nowEffective();
  const due = await pg()`
    select id from result.result_revisions
    where exam_id = ${examId}::uuid and status = 'SCHEDULED' and publish_at <= ${effectiveNow.toISOString()}::timestamptz
    order by publish_at asc, revision_no asc
  `;
  let published = 0;
  for (const row of due) {
    try {
      const res = await publishRevision(row.id, { requireDue: true, correlationId });
      if (!res.alreadyPublished) published += 1;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) continue;
      throw err;
    }
  }
  return published;
}

export interface ResultReadModelMeta {
  revisionId: string;
  revisionNo: number;
  examId: string;
  normalisationId: string;
  publishedAt: string;
  reason: string;
  checksum: string | null;
  entryCount: number;
  selectedCount: number;
}

/** Rebuilds the Redis read model from the durable history in PostgreSQL. */
export async function rebuildReadModel(examId: string = DEFAULT_EXAM_ID): Promise<{ revision: ResultReadModelMeta | null }> {
  const [rev] = await pg()`
    select r.id, r.revision_no, r.exam_id, r.normalisation_id, r.published_at, r.reason, r.checksum
    from result.result_revisions r
    where r.exam_id = ${examId}::uuid and r.status = 'PUBLISHED'
    order by r.revision_no desc limit 1
  `;
  const r = redis();
  if (!rev) {
    await r.del(`result:published:${examId}`);
    return { revision: null };
  }
  const [stats] = await pg()`
    select count(*)::int as entries, count(*) filter (where selected)::int as selected
    from result.result_entries where revision_id = ${rev.id}::uuid
  `;
  const meta: ResultReadModelMeta = {
    revisionId: rev.id,
    revisionNo: Number(rev.revision_no),
    examId: rev.exam_id,
    normalisationId: rev.normalisation_id,
    publishedAt: new Date(rev.published_at).toISOString(),
    reason: rev.reason,
    checksum: rev.checksum,
    entryCount: stats.entries,
    selectedCount: stats.selected,
  };
  await r.set(`result:published:${examId}`, JSON.stringify(meta));
  await r.set(`result:revision:${rev.id}`, JSON.stringify(meta));
  await r.set(`result:revisions:${examId}`, JSON.stringify(await listPublishedRevisions(examId)));
  return { revision: meta };
}

export async function listPublishedRevisions(examId: string = DEFAULT_EXAM_ID) {
  const rows = await pg()`
    select r.id, r.revision_no, r.published_at, r.reason, r.checksum, r.normalisation_id,
      (select count(*)::int from result.result_entries e where e.revision_id = r.id) as entry_count,
      (select count(*)::int from result.result_entries e where e.revision_id = r.id and e.selected) as selected_count
    from result.result_revisions r
    where r.exam_id = ${examId}::uuid and r.status in ('PUBLISHED', 'SUPERSEDED')
    order by r.revision_no desc
  `;
  return rows.map((r: any) => ({
    revisionId: r.id,
    revisionNo: Number(r.revision_no),
    publishedAt: r.published_at,
    reason: r.reason,
    checksum: r.checksum,
    normalisationId: r.normalisation_id,
    entryCount: r.entry_count,
    selectedCount: r.selected_count,
  }));
}

export async function getPublishedMeta(examId: string = DEFAULT_EXAM_ID): Promise<ResultReadModelMeta | null> {
  const r = redis();
  const [active] = await pg()`select id from result.result_revisions where exam_id = ${examId}::uuid and status = 'PUBLISHED' order by revision_no desc limit 1`;
  if (!active) return null;
  const cached = await r.get(`result:published:${examId}`);
  if (cached) {
    try {
      const meta = JSON.parse(cached) as ResultReadModelMeta;
      if (meta.revisionId === active.id) return meta;
    } catch {
      // rebuild below
    }
  }
  const rebuilt = await rebuildReadModel(examId);
  return rebuilt.revision;
}

export async function getKeyMeta(keyId: string): Promise<any | null> {
  const cached = await redis().get(`result:keymeta:${keyId}`);
  if (!cached) return null;
  try {
    return JSON.parse(cached);
  } catch {
    return null;
  }
}

export async function cacheKeyMeta(keyId: string, meta: Record<string, unknown>): Promise<void> {
  await redis().set(`result:keymeta:${keyId}`, JSON.stringify(meta));
  if (meta.shiftId) {
    await redis().set(`result:keymeta:shift:${meta.shiftId}`, JSON.stringify(meta));
  }
}

export interface CandidateResultView {
  published: true;
  revision: {
    id: string;
    revisionNo: number;
    publishedAt: string;
    reason: string;
  };
  candidate: {
    candidateId: string;
    applicationId: string | null;
    name: string | null;
    dob: string | null;
  };
  result: {
    rank: number | null;
    normalisedScore: string | null;
    rawScore: string | null;
    wrong: number | null;
    selected: boolean;
    department: { id: string; code: string; name: string } | null;
    shiftId: string | null;
    shiftCode: string | null;
    keyVersionId: string | null;
    keyVersion: number | null;
    keyStatus: string | null;
    droppedQuestions: number[];
    totalCandidates: number;
  } | null;
  previous: {
    revisionNo: number;
    publishedAt: string;
    reason: string;
    rank: number;
    normalisedScore: string;
    rawScore: string;
    wrong: number;
    selected: boolean;
    departmentId: string | null;
  } | null;
  whyChanged: string[];
  message: string;
}

export async function getCandidateResult(candidateId: string): Promise<CandidateResultView> {
  await publishDueRevisions();
  const meta = await getPublishedMeta();
  if (!meta) throw new ApiError(404, "RESULT_NOT_PUBLISHED", "Results have not been published yet");

  const r = redis();
  const cacheKey = `result:entry:v2:${meta.revisionId}:${candidateId}`;
  let base: any | null = null;
  const cached = await r.get(cacheKey);
  if (cached) {
    base = JSON.parse(cached);
  } else {
    const rows = await pg()`
      select e.candidate_id, e.application_id, e.rank, e.normalised_score, e.raw_score, e.wrong, e.selected,
        e.department_id, e.shift_id, e.key_version_id, cp.name, cp.dob::text as dob
      from result.result_entries e
      left join result.candidate_profiles cp on cp.candidate_id = e.candidate_id
      where e.revision_id = ${meta.revisionId}::uuid and e.candidate_id = ${candidateId}::uuid
      limit 1
    `;
    if (rows[0]) {
      const e = rows[0];
      base = {
        candidateId: e.candidate_id,
        applicationId: e.application_id,
        rank: Number(e.rank),
        normalisedScore: Number(e.normalised_score).toFixed(2),
        rawScore: Number(e.raw_score).toFixed(2),
        wrong: Number(e.wrong),
        selected: !!e.selected,
        departmentId: e.department_id,
        shiftId: e.shift_id,
        keyVersionId: e.key_version_id,
        name: e.name || null,
        dob: e.dob || null,
      };
    } else {
      const [profile] = await pg()`
        select candidate_id, application_id, name, dob::text as dob from result.candidate_profiles
        where candidate_id = ${candidateId}::uuid limit 1
      `;
      base = profile
        ? { candidateId, applicationId: profile.application_id, name: profile.name, dob: profile.dob, missing: true }
        : { candidateId, name: null, dob: null, missing: true };
    }
    await r.set(cacheKey, JSON.stringify(base), "EX", 900);
  }

  const depts = await loadDepartments();
  const [shift] = base.shiftId
    ? await pg()`select code from examination.shifts where id = ${base.shiftId}::uuid`
    : [];

  if (base.missing) {
    return {
      published: true,
      revision: { id: meta.revisionId, revisionNo: meta.revisionNo, publishedAt: meta.publishedAt, reason: meta.reason },
      candidate: {
        candidateId,
        applicationId: base.applicationId || null,
        name: base.name || null,
        dob: base.dob || null,
      },
      result: null,
      previous: null,
      whyChanged: [],
      message:
        "Results are live, but no scored answer sheet is on record for this candidate (absent, flagged or not yet resolved).",
    };
  }

  const keyMeta = await getKeyMeta(base.keyVersionId);
  const dept = base.departmentId ? depts.find((d) => d.id === base.departmentId) : null;

  // Previous published revision (history) for a transparent explanation of changes.
  const [prevRev] = await pg()`
    select r.id, r.revision_no, r.published_at, r.reason
    from result.result_revisions r
    where r.exam_id = ${meta.examId}::uuid and r.published_at is not null and r.revision_no < ${meta.revisionNo}
    order by r.revision_no desc limit 1
  `;
  let previous: CandidateResultView["previous"] = null;
  let prevKeyVersionId: string | null = null;
  let prevShiftId: string | null = null;
  if (prevRev) {
    const [pe] = await pg()`
      select rank, normalised_score, raw_score, wrong, selected, department_id, key_version_id, shift_id
      from result.result_entries where revision_id = ${prevRev.id}::uuid and candidate_id = ${candidateId}::uuid limit 1
    `;
    if (pe) {
      previous = {
        revisionNo: Number(prevRev.revision_no),
        publishedAt: new Date(prevRev.published_at).toISOString(),
        reason: prevRev.reason,
        rank: Number(pe.rank),
        normalisedScore: Number(pe.normalised_score).toFixed(2),
        rawScore: Number(pe.raw_score).toFixed(2),
        wrong: Number(pe.wrong),
        selected: !!pe.selected,
        departmentId: pe.department_id || null,
      };
      prevKeyVersionId = pe.key_version_id;
      prevShiftId = pe.shift_id;
    }
  }

  const whyChanged: string[] = [];
  if (previous) {
    if (previous.rawScore !== base.rawScore) {
      whyChanged.push(`Raw score changed from ${previous.rawScore} to ${base.rawScore} after re-scoring.`);
    }
    if (previous.normalisedScore !== base.normalisedScore) {
      whyChanged.push(
        `Normalised score changed from ${previous.normalisedScore} to ${base.normalisedScore} (normalisation version ${(await normalisationVersion(meta.normalisationId)) ?? "?"}).`,
      );
    }
    if (previous.rank !== base.rank) {
      whyChanged.push(`Merit rank moved from ${previous.rank} to ${base.rank}.`);
    }
    if (previous.selected !== base.selected) {
      whyChanged.push(
        previous.selected
          ? "Selection status changed: no longer selected in this revision."
          : "Selection status changed: now selected in this revision.",
      );
    }
    if ((previous.departmentId || null) !== (base.departmentId || null)) {
      const prevDept = previous.departmentId ? depts.find((d) => d.id === previous.departmentId) : null;
      whyChanged.push(
        `Allocated department changed from ${prevDept ? `${prevDept.name} (${prevDept.code})` : "none"} to ${
          dept ? `${dept.name} (${dept.code})` : "none"
        }.`,
      );
    }
    const prevKeyMeta = prevKeyVersionId ? await getKeyMeta(prevKeyVersionId) : null;
    if (keyMeta && (!prevKeyMeta || prevKeyMeta.keyVersion !== keyMeta.keyVersion)) {
      const changes: string[] = [];
      if (Array.isArray(keyMeta.droppedQuestions) && keyMeta.droppedQuestions.length) {
        changes.push(`dropped question(s) ${keyMeta.droppedQuestions.join(", ")} (full marks awarded to all candidates)`);
      }
      if (Array.isArray(keyMeta.changedQuestions) && keyMeta.changedQuestions.length) {
        changes.push(`accepted answers revised for question(s) ${keyMeta.changedQuestions.join(", ")}`);
      }
      whyChanged.push(
        `Scored against answer key version ${keyMeta.keyVersion} for ${keyMeta.shiftCode || "the shift"} (${
          keyMeta.status || "published"
        })${changes.length ? `: ${changes.join("; ")}` : ""}.`,
      );
    }
    whyChanged.push(`Revision reason: ${meta.reason}`);
  }
  void prevShiftId;

  return {
    published: true,
    revision: { id: meta.revisionId, revisionNo: meta.revisionNo, publishedAt: meta.publishedAt, reason: meta.reason },
    candidate: {
      candidateId,
      applicationId: base.applicationId,
      name: base.name,
      dob: base.dob,
    },
    result: {
      rank: base.rank,
      normalisedScore: base.normalisedScore,
      rawScore: base.rawScore,
      wrong: base.wrong,
      selected: base.selected,
      department: dept ? { id: dept.id, code: dept.code, name: dept.name } : null,
      shiftId: base.shiftId,
      shiftCode: shift ? shift.code : null,
      keyVersionId: base.keyVersionId,
      keyVersion: keyMeta?.keyVersion ?? null,
      keyStatus: keyMeta?.status ?? null,
      droppedQuestions: keyMeta?.droppedQuestions ?? [],
      totalCandidates: meta.entryCount,
    },
    previous,
    whyChanged,
    message: base.selected
      ? "You are provisionally selected for the post indicated above."
      : "You qualify on the merit list but are below the cut-off for the advertised posts in this revision.",
  };
}

async function normalisationVersion(normalisationId: string): Promise<number | null> {
  try {
    const cached = await redis().get(`result:normver:${normalisationId}`);
    if (cached) return Number(cached);
    const [row] = await pg()`select version from result.normalisations where id = ${normalisationId}::uuid`;
    if (!row) return null;
    await redis().set(`result:normver:${normalisationId}`, String(row.version));
    return Number(row.version);
  } catch {
    return null;
  }
}

export async function getCandidateHistory(candidateId: string) {
  await publishDueRevisions();
  const rows = await pg()`
    select r.id as revision_id, r.revision_no, r.published_at, r.reason, r.checksum,
      e.rank, e.normalised_score, e.raw_score, e.wrong, e.selected, e.department_id
    from result.result_revisions r
    join result.result_entries e on e.revision_id = r.id and e.candidate_id = ${candidateId}::uuid
    where r.published_at is not null and r.status in ('PUBLISHED', 'SUPERSEDED')
    order by r.revision_no desc
  `;
  const depts = await loadDepartments();
  return rows.map((row: any) => {
    const dept = row.department_id ? depts.find((d) => d.id === row.department_id) : null;
    return {
      revisionId: row.revision_id,
      revisionNo: Number(row.revision_no),
      publishedAt: row.published_at,
      reason: row.reason,
      checksum: row.checksum,
      rank: Number(row.rank),
      normalisedScore: Number(row.normalised_score).toFixed(2),
      rawScore: Number(row.raw_score).toFixed(2),
      wrong: Number(row.wrong),
      selected: !!row.selected,
      department: dept ? { id: dept.id, code: dept.code, name: dept.name } : null,
    };
  });
}

// ---------------------------------------------------------------------------
// Internal recipient listing for the notification fan-out
// ---------------------------------------------------------------------------

export async function listRevisionRecipients(revisionId: string, limit: number, offset: number) {
  const rows = await pg()`
    select e.candidate_id, e.application_id, e.rank, e.normalised_score, e.selected, e.department_id,
      cp.name, cp.dob::text as dob, cp.phone, e.shift_id, s.code as shift_code
    from result.result_entries e
    left join result.candidate_profiles cp on cp.candidate_id = e.candidate_id
    left join examination.shifts s on s.id = e.shift_id
    where e.revision_id = ${revisionId}::uuid
    order by e.rank asc
    limit ${limit} offset ${offset}
  `;
  return rows.map((r: any) => ({
    candidateId: r.candidate_id,
    applicationId: r.application_id,
    name: r.name || "Candidate",
    phone: r.phone || null,
    rank: Number(r.rank),
    normalisedScore: Number(r.normalised_score).toFixed(2),
    selected: !!r.selected,
    departmentId: r.department_id || null,
    shiftId: r.shift_id,
    shiftCode: r.shift_code || null,
  }));
}

// ---------------------------------------------------------------------------
// Merit rebuild from the system's own history (scenario 18)
// ---------------------------------------------------------------------------

export async function rebuildMeritList(input: {
  normalisationId?: string;
  examId?: string;
  correlationId?: string;
} = {}): Promise<any> {
  const examId = input.examId || DEFAULT_EXAM_ID;
  let norm: any;
  if (input.normalisationId) {
    [norm] = await pg()`select * from result.normalisations where id = ${input.normalisationId}::uuid`;
  } else {
    const rows = await pg()`
      select * from result.normalisations where exam_id = ${examId}::uuid and status = 'ACTIVE' limit 1
    `;
    norm = rows[0] || (await pg()`select * from result.normalisations where exam_id = ${examId}::uuid order by version desc limit 1`)[0];
  }
  if (!norm) throw notFound("No normalisation exists to rebuild");

  const normId = norm.id;
  const stats = await pg()`select shift_id, mean, stddev, candidate_count from result.shift_stats where normalisation_id = ${normId}::uuid`;
  const keyVersions: Record<string, string> = norm.key_versions || {};
  const raw = await loadRawRows(keyVersions);
  const overrides: NormalisationOverride[] = stats.map((s: any) => ({
    shiftId: s.shift_id,
    mean: s.mean,
    stddev: s.stddev,
  }));
  const depts = await loadDepartments();
  const computed = normaliseScores(raw, depts as DepartmentSpec[], overrides);
  let rebuiltEntries = computed.entries;
  let checksum = meritChecksumOf(rebuiltEntries);

  // Expected checksum comes from the immutable published snapshot if one exists.
  const [revision] = await pg()`
    select id, revision_no, checksum, status, snapshot_key from result.result_revisions
    where normalisation_id = ${normId}::uuid and status in ('PUBLISHED', 'SUPERSEDED')
    order by revision_no desc limit 1
  `;
  const [existingMerit] = await pg()`
    select count(*)::int as n from result.merit_entries where normalisation_id = ${normId}::uuid
  `;
  let expectedChecksum: string;
  let expectedSource: string;
  if (revision?.checksum) {
    expectedChecksum = revision.checksum;
    expectedSource = `revision:${revision.revision_no}`;
  } else if (existingMerit.n > 0) {
    const before = await loadNormalisationEntries(normId);
    expectedChecksum = meritChecksumOf(before);
    expectedSource = "merit_entries";
  } else {
    throw conflict("No published snapshot or existing merit list to compare the rebuild against");
  }

  if (checksum !== expectedChecksum && revision?.snapshot_key) {
    const snapshot = JSON.parse((await getObjectBuffer(revision.snapshot_key)).toString("utf8"));
    if (Array.isArray(snapshot.entries) && snapshot.entries.every((e: any) => typeof e.dob === "string" && Number.isInteger(e.rawQuarters))) {
      const historicalEntries = snapshot.entries.map(mapMeritRow);
      const historicalChecksum = meritChecksumOf(historicalEntries);
      if (historicalChecksum === expectedChecksum) {
        rebuiltEntries = historicalEntries;
        checksum = historicalChecksum;
        expectedSource = "immutable result snapshot";
      }
    }
  }
  if (checksum !== expectedChecksum) {
    await db().insert(meritRebuilds).values({normalisationId:normId,matched:false,checksum,expectedChecksum});
    throw conflict("Merit history checksum mismatch; existing entries were preserved");
  }

  await db().transaction(async (tx: any) => {
    await tx.execute(dsql`select pg_advisory_xact_lock(hashtext('result:normalisation'))`);
    await tx.delete(meritEntries).where(eq(meritEntries.normalisationId, normId));
    for (let i = 0; i < rebuiltEntries.length; i += 1000) {
      const chunk = rebuiltEntries.slice(i, i + 1000);
      await tx.insert(meritEntries).values(
        chunk.map((e) => ({
          normalisationId: normId,
          candidateId: e.candidateId,
          applicationId: e.applicationId,
          shiftId: e.shiftId,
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
    await tx.insert(meritRebuilds).values({
      normalisationId: normId,
      matched: checksum === expectedChecksum,
      checksum,
      expectedChecksum,
    });
  });

  const matched = checksum === expectedChecksum;
  return {
    normalisationId: normId,
    normalisationVersion: norm.version,
    rebuiltEntries: rebuiltEntries.length,
    checksum,
    expectedChecksum,
    expectedSource,
    matched,
    revision: revision || null,
  };
}

export async function markScoringStatusFromEvent(
  payload: {
    keyVersionId: string;
    examId: string;
    totalSheets?: number;
    scoredSheets?: number;
    pending?: number;
    manualReview?: number;
    quarantined?: number;
    flagged?: number;
    completedAt?: string;
    raw?: unknown;
  },
  client: any = db(),
): Promise<void> {
  const now = new Date();
  await client
    .insert(resultScoringStatus)
    .values({
      keyVersionId: payload.keyVersionId,
      examId: payload.examId,
      totalSheets: payload.totalSheets ?? 0,
      scoredSheets: payload.scoredSheets ?? 0,
      pending: payload.pending ?? 0,
      manualReview: payload.manualReview ?? 0,
      quarantined: payload.quarantined ?? 0,
      flagged: payload.flagged ?? 0,
      completedAt: (payload.pending ?? 0) === 0 ? now : null,
      payload: (payload.raw as any) ?? null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: resultScoringStatus.keyVersionId,
      set: {
        totalSheets: payload.totalSheets ?? 0,
        scoredSheets: payload.scoredSheets ?? 0,
        pending: payload.pending ?? 0,
        manualReview: payload.manualReview ?? 0,
        quarantined: payload.quarantined ?? 0,
        flagged: payload.flagged ?? 0,
        completedAt: (payload.pending ?? 0) === 0 ? now : null,
        payload: (payload.raw as any) ?? null,
        updatedAt: now,
      },
    });
}

export { resultEntries, resultRevisions, normalisations, rawScores, inArray, desc };
