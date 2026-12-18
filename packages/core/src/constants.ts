export const ROLES = [
  "CANDIDATE",
  "EXAM_ADMIN",
  "FINANCE",
  "SCANNING_OPERATOR",
  "REVIEWER",
  "SUBJECT_EXPERT",
  "RESULT_ADMIN",
  "DEPARTMENT",
  "HELPDESK",
] as const;

export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  CANDIDATE: "Candidate",
  EXAM_ADMIN: "Examination administrator",
  FINANCE: "Finance officer",
  SCANNING_OPERATOR: "Scanning operator",
  REVIEWER: "Answer sheet reviewer",
  SUBJECT_EXPERT: "Subject expert",
  RESULT_ADMIN: "Result administrator",
  DEPARTMENT: "Recruiting department",
  HELPDESK: "Helpdesk operator",
};

/** Admin roles can read operational dashboards. */
export const STAFF_ROLES: Role[] = [
  "EXAM_ADMIN",
  "FINANCE",
  "SCANNING_OPERATOR",
  "REVIEWER",
  "SUBJECT_EXPERT",
  "RESULT_ADMIN",
  "HELPDESK",
];

export const DEFAULT_EXAM_ID =
  process.env.EXAM_ID || "11111111-1111-4111-8111-111111111111";

export const EXAM_NAME = "SSRB Combined Recruitment Examination 2026";
export const BOARD_NAME = "Saptagiri State Recruitment Board";
export const POSTS = 3200;
export const APPLICANTS_TARGET = 900_000;

export const EXAM_FEE_PAISE = 50_000; // ₹500
export const OBJECTION_FEE_PAISE = 10_000; // ₹100

export const QUESTIONS_PER_PAPER = 150;
export const SHIFTS = ["SHIFT-1", "SHIFT-2", "SHIFT-3"] as const;
export const DISTRICTS = 30;
export const CENTRES = 450;

export const SERVICE_NAMES = [
  "gateway",
  "application",
  "payment",
  "examination",
  "assessment",
  "result",
  "notification",
  "worker",
  "payment-sim",
  "vendor-sim",
  "hub-sim",
] as const;

export type ServiceName = (typeof SERVICE_NAMES)[number];
