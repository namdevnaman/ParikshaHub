import {
  addOutbox,
  applicationOutbox,
  applicationPreferences,
  applications,
  candidates,
  db,
  pg,
  users,
} from "@ph/db";
import { eq } from "drizzle-orm";
import {
  DEFAULT_EXAM_ID,
  EXAM_FEE_PAISE,
  makeEvent,
  notFound,
  type EventEnvelope,
  type Role,
} from "@ph/core";

export interface Preference {
  districtId: string;
  districtName: string;
  priority: number;
}

export function applicationNumber(next: string | number): string {
  return `SSRB26-${String(next).padStart(7, "0")}`;
}

export async function nextApplicationNo(): Promise<string> {
  const rows = await pg()`select nextval('application.application_no_seq')::text as n`;
  return applicationNumber(rows[0].n);
}

export async function loadCandidateForUser(userId: string) {
  const rows = await db()
    .select()
    .from(candidates)
    .where(eq(candidates.userId, userId))
    .limit(1);
  return rows[0] || null;
}

export async function loadApplication(applicationId: string) {
  const rows = await db()
    .select()
    .from(applications)
    .where(eq(applications.id, applicationId))
    .limit(1);
  return rows[0] || null;
}

export async function loadPreferences(applicationId: string): Promise<Preference[]> {
  const rows = await db()
    .select({
      districtId: applicationPreferences.districtId,
      districtName: applicationPreferences.districtName,
      priority: applicationPreferences.priority,
    })
    .from(applicationPreferences)
    .where(eq(applicationPreferences.applicationId, applicationId));
  return rows.sort((a, b) => a.priority - b.priority);
}

export interface ApplicationEventPayload {
  applicationId: string;
  candidateId: string;
  candidateName: string;
  dob: string;
  phone: string | null;
  email: string;
  photoKey: string | null;
  examId: string;
  applicationNo: string;
  submittedAt: string;
  preferences: Preference[];
  accessibility: boolean;
  needsScribe: boolean;
  waiverRequested: boolean;
  waiverCategory: string | null;
  confirmedAt?: string;
}

export async function buildApplicationEventPayload(
  tx: any,
  applicationId: string,
): Promise<ApplicationEventPayload | null> {
  const appRows = await tx
    .select()
    .from(applications)
    .where(eq(applications.id, applicationId))
    .limit(1);
  const app = appRows[0];
  if (!app) return null;
  const candidateRows = await tx
    .select()
    .from(candidates)
    .where(eq(candidates.id, app.candidateId))
    .limit(1);
  const candidate = candidateRows[0];
  if (!candidate) return null;
  const userRows = await tx.select().from(users).where(eq(users.id, candidate.userId)).limit(1);
  const user = userRows[0];
  const prefRows = await tx
    .select()
    .from(applicationPreferences)
    .where(eq(applicationPreferences.applicationId, applicationId));
  const preferences = prefRows
    .map((p: any) => ({
      districtId: p.districtId,
      districtName: p.districtName,
      priority: p.priority,
    }))
    .sort((a: Preference, b: Preference) => a.priority - b.priority);
  return {
    applicationId: app.id,
    candidateId: candidate.id,
    candidateName: candidate.fullName,
    dob: candidate.dob,
    phone: candidate.phone,
    email: user?.email || "",
    photoKey: app.photoKey || candidate.photoKey,
    examId: app.examId,
    applicationNo: app.applicationNo,
    submittedAt: (app.submittedAt || new Date()).toISOString(),
    preferences,
    accessibility: app.accessibility,
    needsScribe: app.needsScribe,
    waiverRequested: app.waiverRequested,
    waiverCategory: app.waiverCategory,
  };
}

export async function enqueueSubmitted(
  tx: any,
  applicationId: string,
  correlationId: string,
): Promise<EventEnvelope | null> {
  const payload = await buildApplicationEventPayload(tx, applicationId);
  if (!payload) return null;
  const event = makeEvent("application.submitted", payload, {
    producer: "application",
    correlationId,
  });
  await addOutbox(tx, applicationOutbox, event);
  return event;
}

export async function enqueueConfirmed(
  tx: any,
  applicationId: string,
  correlationId: string,
): Promise<EventEnvelope | null> {
  const payload = await buildApplicationEventPayload(tx, applicationId);
  if (!payload) return null;
  payload.confirmedAt = new Date().toISOString();
  const event = makeEvent("application.confirmed", payload, {
    producer: "application",
    correlationId,
  });
  await addOutbox(tx, applicationOutbox, event);
  return event;
}

export const EXAM_FEE = EXAM_FEE_PAISE;
export const EXAM = DEFAULT_EXAM_ID;

export function assertCandidate(auth: { candidateId?: string } | undefined): string {
  if (!auth?.candidateId) throw notFound("Candidate profile not found");
  return auth.candidateId;
}

export function isStaff(role: Role | undefined): boolean {
  return !!role && role !== "CANDIDATE" && role !== "DEPARTMENT";
}
