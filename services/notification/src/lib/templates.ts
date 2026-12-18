import { env } from "@ph/core";

export type TemplateData = Record<string, unknown>;

function firstName(value: unknown): string {
  const full = String(value || "Candidate").trim();
  return full.split(/\s+/)[0] || "Candidate";
}

/**
 * SMS/WhatsApp copy. Kept short and plain so it reads well on a feature phone.
 * Every template is deterministic so retries and audits see the same text.
 */
export function buildMessage(
  template: string,
  data: TemplateData,
): { title: string; message: string } {
  const name = firstName(data.name);
  const portal = env().PUBLIC_ORIGIN;
  switch (template) {
    case "result_published": {
      const selected = !!data.selected;
      return {
        title: "Result published",
        message: `${name}, your SSRB 2026 result is live (Revision ${data.revisionNo ?? 1}). Rank ${data.rank ?? "-"}, normalised score ${data.normalisedScore ?? "-"}. ${
          selected ? "You are on the selection list." : "You are not on the selection list."
        } Details: ${portal}/results`,
      };
    }
    case "result_revised": {
      const selected = !!data.selected;
      return {
        title: "Result revised",
        message: `${name}, your SSRB 2026 result has been revised (Revision ${data.revisionNo ?? "new"}). Rank ${data.rank ?? "-"}, normalised score ${data.normalisedScore ?? "-"}. ${
          selected ? "You are on the selection list." : "You are not on the selection list."
        }${data.reason ? ` Reason: ${String(data.reason).slice(0, 120)}.` : ""} Details: ${portal}/results`,
      };
    }
    case "admit_card": {
      return {
        title: "Admit card ready",
        message: `${name}, your admit card (v${data.version ?? 1}) is ready. Roll no ${data.rollNumber ?? "-"}, exam on ${data.examDate ?? "-"} at ${data.reportingTime ?? "-"}. Download it from ${portal}/admit-card`,
      };
    }
    case "admit_card_revoked": {
      return {
        title: "Admit card withdrawn",
        message: `${name}, your admit card has been withdrawn${data.reason ? ` (${String(data.reason).replace(/_/g, " ")})` : ""}. Open ${portal}/admit-card for your current status.`,
      };
    }
    default:
      return {
        title: String(data.title || "Update from SSRB"),
        message: String(data.message || `${name}, you have a new update from the board. Open ${portal}/dashboard`),
      };
  }
}
