import { Router, raw } from "express";
import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { z } from "zod";
import {
  addOutbox,
  applicationOutbox,
  applicationPreferences,
  applicationStatusHistory,
  applications,
  candidates,
  db,
  getTrace,
  paymentProjection,
  pg,
  users,
} from "@ph/db";
import {
  ApiError,
  APPLICANTS_TARGET,
  BOARD_NAME,
  DEFAULT_EXAM_ID,
  EXAM_FEE_PAISE,
  EXAM_NAME,
  POSTS,
  STAFF_ROLES,
  allowRate,
  asyncHandler,
  badRequest,
  conflict,
  isDemo,
  makeEvent,
  newId,
  notFound,
  pageParams,
  putObject,
  requireRole,
  requireService,
  setAuthCookie,
  clearAuthCookie,
  signToken,
  type Role,
} from "@ph/core";
import {
  assertCandidate,
  buildApplicationEventPayload,
  enqueueSubmitted,
  loadApplication,
  loadCandidateForUser,
  loadPreferences,
  nextApplicationNo,
} from "./lib";

export const router: Router = Router();

const dob = z.iso.date().refine((value) => value <= new Date().toISOString().slice(0, 10), "Date of birth cannot be in the future");

const registerSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(8).max(100),
  name: z.string().trim().min(2).max(120),
  dob,
  phone: z.preprocess(
    (value) => typeof value === "string" && !value.trim() ? undefined : value,
    z.string().trim().min(8).max(20).optional(),
  ),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

// One-click demo sign-in (DEMO_MODE only): the login screen lists every demo
// user and a click signs straight in. Allowlist mirrors scripts/seed.ts.
const DEMO_EMAILS = new Set([
  "admin@pariksha.local",
  "result@pariksha.local",
  "finance@pariksha.local",
  "scan@pariksha.local",
  "reviewer@pariksha.local",
  "expert@pariksha.local",
  "helpdesk@pariksha.local",
  "dept@pariksha.local",
  "dept-finance@pariksha.local",
  "candidate@pariksha.local",
]);
const demoLoginSchema = z.object({ email: z.string().email().max(200) });

export function isDemoEmail(email: string): boolean {
  const e = email.trim().toLowerCase();
  return DEMO_EMAILS.has(e) || /^cand\d{3,}@pariksha\.local$/.test(e);
}

const patchSchema = z.object({
  personal: z
    .object({
      fatherName: z.string().max(120).optional(),
      gender: z.string().max(30).optional(),
      category: z.string().max(30).optional(),
      education: z.string().max(200).optional(),
      address: z.string().max(500).optional(),
    })
    .optional(),
  accessibility: z.boolean().optional(),
  needsScribe: z.boolean().optional(),
  waiverRequested: z.boolean().optional(),
  waiverCategory: z.string().max(40).nullable().optional(),
});

const preferenceSchema = z.object({
  preferences: z
    .array(
      z.object({
        districtId: z.string().uuid(),
        districtName: z.string().min(2).max(120),
      }),
    )
    .length(3),
});

function authUser(user: typeof users.$inferSelect, candidateId?: string) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    candidateId,
    departmentId: user.departmentId,
  };
}

async function candidateContext(candidateId: string) {
  const rows = await db()
    .select({
      candidate: candidates,
      user: users,
      application: applications,
    })
    .from(candidates)
    .innerJoin(users, eq(users.id, candidates.userId))
    .leftJoin(
      applications,
      and(
        eq(applications.candidateId, candidates.id),
        eq(applications.examId, DEFAULT_EXAM_ID),
      ),
    )
    .where(eq(candidates.id, candidateId))
    .limit(1);
  const row = rows[0];
  if (!row) throw notFound("Candidate not found");
  const preferences = row.application ? await loadPreferences(row.application.id) : [];
  return { ...row, preferences };
}

router.post(
  "/api/app/auth/register",
  asyncHandler(async (req, res) => {
    const body = registerSchema.parse(req.body);
    const email = body.email.trim().toLowerCase();
    const existing = await db().select({ id: users.id }).from(users).where(eq(users.email, email));
    if (existing.length) throw conflict("An account with that email already exists");

    const passwordHash = await bcrypt.hash(body.password, 10);
    const applicationNo = await nextApplicationNo();

    const result = await db().transaction(async (tx) => {
      const [user] = await tx
        .insert(users)
        .values({
          email,
          passwordHash,
          name: body.name.trim(),
          role: "CANDIDATE",
          phone: body.phone,
        })
        .returning();
      const [candidate] = await tx
        .insert(candidates)
        .values({
          userId: user.id,
          fullName: body.name.trim(),
          dob: body.dob,
          phone: body.phone,
        })
        .returning();
      const [application] = await tx
        .insert(applications)
        .values({
          candidateId: candidate.id,
          examId: DEFAULT_EXAM_ID,
          applicationNo,
          status: "DRAFT",
        })
        .returning();
      await tx.insert(applicationStatusHistory).values({
        applicationId: application.id,
        status: "DRAFT",
        note: "Application created",
      });
      return { user, candidate, application };
    });

    const token = signToken({
      sub: result.user.id,
      role: result.user.role as Role,
      name: result.user.name,
      email: result.user.email,
      candidateId: result.candidate.id,
    });
    setAuthCookie(res, token);
    res.status(201).json({
      token,
      user: authUser(result.user, result.candidate.id),
      application: result.application,
    });
  }),
);

router.post(
  "/api/app/auth/login",
  asyncHandler(async (req, res) => {
    const body = loginSchema.parse(req.body);
    const rate = await allowRate(
      `login:${req.ip}:${body.email.toLowerCase()}`,
      10,
      60_000,
    );
    if (!rate.allowed) {
      throw new ApiError(429, "RATE_LIMITED", "Too many sign-in attempts. Try again in a minute.");
    }
    const rows = await db()
      .select()
      .from(users)
      .where(eq(users.email, body.email.trim().toLowerCase()))
      .limit(1);
    const user = rows[0];
    if (!user || !(await bcrypt.compare(body.password, user.passwordHash))) {
      throw new ApiError(401, "INVALID_CREDENTIALS", "Email or password is incorrect");
    }
    const candidate = await loadCandidateForUser(user.id);
    await db().update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    const token = signToken({
      sub: user.id,
      role: user.role as Role,
      name: user.name,
      email: user.email,
      candidateId: candidate?.id,
      departmentId: user.departmentId || undefined,
    });
    setAuthCookie(res, token);
    res.json({
      token,
      user: authUser(user, candidate?.id),
    });
  }),
);

router.post(
  "/api/app/auth/demo-login",
  asyncHandler(async (req, res) => {
    if (!isDemo()) {
      throw new ApiError(404, "NOT_FOUND", "Demo sign-in is disabled");
    }
    const body = demoLoginSchema.parse(req.body);
    const email = body.email.trim().toLowerCase();
    if (!isDemoEmail(email)) {
      throw new ApiError(403, "FORBIDDEN", "Not a demo user");
    }
    const rows = await db().select().from(users).where(eq(users.email, email)).limit(1);
    const user = rows[0];
    if (!user) throw notFound("Demo user not found — run pnpm db:seed");
    const candidate = await loadCandidateForUser(user.id);
    await db().update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    const token = signToken({
      sub: user.id,
      role: user.role as Role,
      name: user.name,
      email: user.email,
      candidateId: candidate?.id,
      departmentId: user.departmentId || undefined,
    });
    setAuthCookie(res, token);
    res.json({ token, user: authUser(user, candidate?.id) });
  }),
);

router.post("/api/app/auth/logout", (_req, res) => {
  clearAuthCookie(res);
  res.json({ ok: true });
});

router.get(
  "/api/app/auth/me",
  requireRole("CANDIDATE", "DEPARTMENT", ...STAFF_ROLES),
  asyncHandler(async (req, res) => {
    const auth = req.auth!;
    const rows = await db().select().from(users).where(eq(users.id, auth.sub)).limit(1);
    const user = rows[0];
    if (!user) throw notFound("User not found");
    if (user.role === "CANDIDATE" && auth.candidateId) {
      const context = await candidateContext(auth.candidateId);
      const projection = context.application
        ? (
            await db()
              .select()
              .from(paymentProjection)
              .where(eq(paymentProjection.applicationId, context.application.id))
              .limit(1)
          )[0]
        : null;
      res.json({
        user: authUser(user, context.candidate.id),
        candidate: context.candidate,
        application: context.application,
        preferences: context.preferences,
        payment: projection || null,
      });
      return;
    }
    res.json({ user: authUser(user) });
  }),
);

router.get(
  "/api/app/applications/me",
  requireRole("CANDIDATE"),
  asyncHandler(async (req, res) => {
    const candidateId = assertCandidate(req.auth);
    const context = await candidateContext(candidateId);
    const history = context.application
      ? await db()
          .select()
          .from(applicationStatusHistory)
          .where(eq(applicationStatusHistory.applicationId, context.application.id))
          .orderBy(desc(applicationStatusHistory.at))
      : [];
    const projection = context.application
      ? (
          await db()
            .select()
            .from(paymentProjection)
            .where(eq(paymentProjection.applicationId, context.application.id))
            .limit(1)
        )[0]
      : null;
    res.json({
      application: context.application,
      preferences: context.preferences,
      payment: projection || null,
      history,
    });
  }),
);

router.post(
  "/api/app/applications",
  requireRole("CANDIDATE"),
  asyncHandler(async (req, res) => {
    const candidateId = assertCandidate(req.auth);
    const existing = await db()
      .select()
      .from(applications)
      .where(
        and(eq(applications.candidateId, candidateId), eq(applications.examId, DEFAULT_EXAM_ID)),
      )
      .limit(1);
    if (existing.length) {
      res.json({ application: existing[0] });
      return;
    }
    const applicationNo = await nextApplicationNo();
    const [application] = await db()
      .insert(applications)
      .values({
        candidateId,
        examId: DEFAULT_EXAM_ID,
        applicationNo,
        status: "DRAFT",
      })
      .returning();
    await db().insert(applicationStatusHistory).values({
      applicationId: application.id,
      status: "DRAFT",
      note: "Application created",
    });
    res.status(201).json({ application });
  }),
);

router.patch(
  "/api/app/applications/:id",
  requireRole("CANDIDATE"),
  asyncHandler(async (req, res) => {
    const body = patchSchema.parse(req.body);
    const app = await requireOwnedApplication(req.params.id, req.auth!.candidateId);
    if (app.status !== "DRAFT") {
      throw conflict("Application details are locked after submission", { status: app.status });
    }
    if (body.waiverRequested && !body.waiverCategory) {
      throw badRequest("Choose a fee-waiver category");
    }
    const personal = body.personal
      ? { ...(app.personal as Record<string, unknown>), ...body.personal }
      : app.personal;
    const [updated] = await db()
      .update(applications)
      .set({
        personal: personal as any,
        accessibility: body.accessibility ?? app.accessibility,
        needsScribe: body.needsScribe ?? app.needsScribe,
        waiverRequested: body.waiverRequested ?? app.waiverRequested,
        waiverCategory:
          body.waiverCategory !== undefined ? body.waiverCategory : app.waiverCategory,
        waiverStatus: body.waiverRequested ? "PENDING" : "NONE",
        updatedAt: new Date(),
      })
      .where(and(eq(applications.id, app.id), eq(applications.status, "DRAFT")))
      .returning();
    if (!updated) throw conflict("Application was submitted concurrently");
    res.json({ application: updated });
  }),
);

router.put(
  "/api/app/applications/:id/preferences",
  requireRole("CANDIDATE"),
  asyncHandler(async (req, res) => {
    const body = preferenceSchema.parse(req.body);
    const app = await requireOwnedApplication(req.params.id, req.auth!.candidateId);
    if (app.status !== "DRAFT") throw conflict("Preferences are locked after submission");
    const unique = new Set(body.preferences.map((p) => p.districtId));
    if (unique.size !== 3) throw badRequest("Choose three different districts");
    await db().transaction(async (tx) => {
      await tx
        .delete(applicationPreferences)
        .where(eq(applicationPreferences.applicationId, app.id));
      await tx.insert(applicationPreferences).values(
        body.preferences.map((p, index) => ({
          applicationId: app.id,
          districtId: p.districtId,
          districtName: p.districtName,
          priority: index + 1,
        })),
      );
    });
    res.json({ preferences: await loadPreferences(app.id) });
  }),
);

router.put(
  "/api/app/applications/:id/photo",
  requireRole("CANDIDATE"),
  raw({ type: () => true, limit: "5mb" }),
  asyncHandler(async (req, res) => {
    const app = await requireOwnedApplication(req.params.id, req.auth!.candidateId);
    if (app.status === "CANCELLED") throw conflict("Application is cancelled");
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || !body.length) {
      throw badRequest("Send a PNG or JPEG image in the request body");
    }
    const isPng =
      body.length >= 45 &&
      body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) &&
      body.readUInt32BE(8) === 13 &&
      body.toString("ascii", 12, 16) === "IHDR" &&
      body.readUInt32BE(16) > 0 &&
      body.readUInt32BE(20) > 0 &&
      body.toString("ascii", body.length - 8, body.length - 4) === "IEND";
    const isJpeg =
      body.length >= 4 &&
      body[0] === 0xff &&
      body[1] === 0xd8 &&
      body[2] === 0xff &&
      body[body.length - 2] === 0xff &&
      body[body.length - 1] === 0xd9;
    if (!isPng && !isJpeg) throw badRequest("Only PNG or JPEG photographs are accepted");
    const key = `photos/${app.candidateId}/${newId()}.${isPng ? "png" : "jpg"}`;
    await putObject(key, body, isPng ? "image/png" : "image/jpeg");
    await db().transaction(async (tx) => {
      await tx
        .update(applications)
        .set({ photoKey: key, updatedAt: new Date() })
        .where(eq(applications.id, app.id));
      await tx
        .update(candidates)
        .set({ photoKey: key })
        .where(eq(candidates.id, app.candidateId));
      const event = makeEvent(
        "candidate.photo.updated",
        {
          candidateId: app.candidateId,
          applicationId: app.id,
          photoKey: key,
          updatedAt: new Date().toISOString(),
        },
        { producer: "application", correlationId: req.correlationId },
      );
      await addOutbox(tx, applicationOutbox, event);
    });
    res.json({ photoKey: key });
  }),
);

router.post(
  "/api/app/applications/:id/submit",
  requireRole("CANDIDATE"),
  asyncHandler(async (req, res) => {
    const app = await requireOwnedApplication(req.params.id, req.auth!.candidateId);
    if (app.status !== "DRAFT") throw conflict("Application is already submitted");
    const preferences = await loadPreferences(app.id);
    if (preferences.length !== 3) throw badRequest("Choose three district preferences");
    if (!app.photoKey) throw badRequest("Upload a photograph before submitting");
    const personal = (app.personal || {}) as Record<string, unknown>;
    if (!personal.education) throw badRequest("Add your educational qualification");
    if (!personal.address) throw badRequest("Add your correspondence address");
    if (app.waiverRequested && !app.waiverCategory) {
      throw badRequest("Choose a fee-waiver category");
    }
    const submittedAt = new Date();
    await db().transaction(async (tx) => {
      const [updated] = await tx
        .update(applications)
        .set({ status: "PAYMENT_PENDING", submittedAt, updatedAt: submittedAt })
        .where(and(eq(applications.id, app.id), eq(applications.status, "DRAFT")))
        .returning();
      if (!updated) throw conflict("Application was already submitted");
      await tx.insert(applicationStatusHistory).values({
        applicationId: app.id,
        status: "PAYMENT_PENDING",
        note: app.waiverRequested
          ? "Submitted; fee waiver requested"
          : "Submitted; exam fee due",
      });
      await tx
        .insert(paymentProjection)
        .values({
          applicationId: app.id,
          status: "PENDING",
          amountPaise: app.waiverRequested ? 0 : EXAM_FEE_PAISE,
        })
        .onConflictDoUpdate({
          target: paymentProjection.applicationId,
          set: { status: "PENDING", amountPaise: app.waiverRequested ? 0 : EXAM_FEE_PAISE },
        });
      await enqueueSubmitted(tx, app.id, req.correlationId);
    });
    res.json({ ok: true, status: "PAYMENT_PENDING" });
  }),
);

router.get(
  "/api/app/applications/:id/history",
  requireRole("CANDIDATE", ...STAFF_ROLES),
  asyncHandler(async (req, res) => {
    const app = await loadApplication(req.params.id);
    if (!app) throw notFound("Application not found");
    assertCanReadApplication(req.auth!, app.candidateId);
    const history = await db()
      .select()
      .from(applicationStatusHistory)
      .where(eq(applicationStatusHistory.applicationId, app.id))
      .orderBy(desc(applicationStatusHistory.at));
    res.json({ history });
  }),
);

router.get(
  "/api/app/admin/applications",
  requireRole(...STAFF_ROLES),
  asyncHandler(async (req, res) => {
    const { limit, offset } = pageParams(req, 50, 200);
    const status = req.query.status ? String(req.query.status) : null;
    const q = req.query.q ? `%${String(req.query.q)}%` : null;
    const conditions: any[] = [];
    if (status) conditions.push(eq(applications.status, status as any));
    if (q) {
      conditions.push(
        or(ilike(applications.applicationNo, q), ilike(candidates.fullName, q))!,
      );
    }
    const where = conditions.length ? and(...conditions) : undefined;
    const rows = await db()
      .select({
        id: applications.id,
        applicationNo: applications.applicationNo,
        status: applications.status,
        candidateId: applications.candidateId,
        candidateName: candidates.fullName,
        email: users.email,
        submittedAt: applications.submittedAt,
        accessibility: applications.accessibility,
        needsScribe: applications.needsScribe,
        waiverStatus: applications.waiverStatus,
      })
      .from(applications)
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .innerJoin(users, eq(users.id, candidates.userId))
      .where(where)
      .orderBy(desc(applications.createdAt))
      .limit(limit)
      .offset(offset);
    const countRows = await db()
      .select({ n: sql<number>`count(*)::int` })
      .from(applications)
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .where(where);
    res.json({ applications: rows, total: countRows[0]?.n || 0, limit, offset });
  }),
);

router.get(
  "/api/app/admin/applications/:id",
  requireRole(...STAFF_ROLES),
  asyncHandler(async (req, res) => {
    const rows = await db()
      .select({ application: applications, candidate: candidates, user: users })
      .from(applications)
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .innerJoin(users, eq(users.id, candidates.userId))
      .where(eq(applications.id, req.params.id))
      .limit(1);
    const row = rows[0];
    if (!row) throw notFound("Application not found");
    const [preferences, history, payment] = await Promise.all([
      loadPreferences(row.application.id),
      db()
        .select()
        .from(applicationStatusHistory)
        .where(eq(applicationStatusHistory.applicationId, row.application.id))
        .orderBy(desc(applicationStatusHistory.at)),
      db()
        .select()
        .from(paymentProjection)
        .where(eq(paymentProjection.applicationId, row.application.id))
        .limit(1),
    ]);
    res.json({
      application: row.application,
      candidate: row.candidate,
      user: { id: row.user.id, email: row.user.email, name: row.user.name },
      preferences,
      history,
      payment: payment[0] || null,
    });
  }),
);

router.get(
  "/api/app/admin/candidates/:candidateId",
  requireRole("EXAM_ADMIN", "HELPDESK", "FINANCE"),
  asyncHandler(async (req, res) => {
    const context = await candidateContext(req.params.candidateId);
    const history = context.application
      ? await db()
          .select()
          .from(applicationStatusHistory)
          .where(eq(applicationStatusHistory.applicationId, context.application.id))
          .orderBy(desc(applicationStatusHistory.at))
      : [];
    const payment = context.application
      ? await db()
          .select()
          .from(paymentProjection)
          .where(eq(paymentProjection.applicationId, context.application.id))
          .limit(1)
      : [];
    res.json({ ...context, history, payment: payment[0] || null });
  }),
);

router.get(
  "/api/app/admin/stats",
  requireRole(...STAFF_ROLES),
  asyncHandler(async (_req, res) => {
    const byStatus = await db()
      .select({ status: applications.status, count: sql<number>`count(*)::int` })
      .from(applications)
      .groupBy(applications.status);
    const totals = Object.fromEntries(byStatus.map((r) => [r.status, r.count]));
    const [recent] = await db()
      .select({ n: sql<number>`count(*)::int` })
      .from(applications)
      .where(sql`${applications.submittedAt} > now() - interval '1 day'`);
    res.json({
      totals,
      submitted:
        (totals.SUBMITTED || 0) +
        (totals.PAYMENT_PENDING || 0) +
        (totals.CONFIRMED || 0) +
        (totals.ALLOCATED || 0),
      last24h: recent?.n || 0,
      posts: POSTS,
      applicantsTarget: APPLICANTS_TARGET,
    });
  }),
);

router.get(
  "/api/app/admin/traces/:correlationId",
  requireRole("EXAM_ADMIN", "RESULT_ADMIN", "HELPDESK"),
  asyncHandler(async (req, res) => {
    res.json({ correlationId: req.params.correlationId, events: await getTrace(req.params.correlationId) });
  }),
);

router.get(
  "/api/app/admin/outbox",
  requireRole("EXAM_ADMIN", "RESULT_ADMIN"),
  asyncHandler(async (_req, res) => {
    const rows = await pg()`select id, type, version, correlation_id, created_at, published_at
      from application.outbox order by created_at desc limit 100`;
    res.json({ outbox: rows });
  }),
);

router.get(
  "/api/app/internal/candidates/:candidateId",
  requireService,
  asyncHandler(async (req, res) => {
    const context = await candidateContext(req.params.candidateId);
    res.json({
      candidateId: context.candidate.id,
      applicationId: context.application?.id || null,
      name: context.candidate.fullName,
      email: context.user.email,
      phone: context.candidate.phone || context.user.phone,
      dob: context.candidate.dob,
    });
  }),
);

router.get(
  "/api/app/public/stats",
  asyncHandler(async (_req, res) => {
    const [row] = await db()
      .select({ n: sql<number>`count(*)::int` })
      .from(applications)
      .where(inArray(applications.status, ["SUBMITTED", "PAYMENT_PENDING", "CONFIRMED", "ALLOCATED"]));
    res.json({
      board: BOARD_NAME,
      exam: EXAM_NAME,
      examId: DEFAULT_EXAM_ID,
      applicants: row?.n || 0,
      applicantsTarget: APPLICANTS_TARGET,
      posts: POSTS,
      feePaise: EXAM_FEE_PAISE,
      serverTime: new Date().toISOString(),
    });
  }),
);

async function requireOwnedApplication(id: string, candidateId: string | undefined) {
  const app = await loadApplication(id);
  if (!app) throw notFound("Application not found");
  if (!candidateId || app.candidateId !== candidateId) {
    throw new ApiError(403, "FORBIDDEN", "This application belongs to another candidate");
  }
  return app;
}

function assertCanReadApplication(auth: { candidateId?: string; role: Role }, candidateId: string) {
  if (auth.role !== "CANDIDATE") return;
  if (auth.candidateId !== candidateId) {
    throw new ApiError(403, "FORBIDDEN", "This application belongs to another candidate");
  }
}

export { buildApplicationEventPayload };
