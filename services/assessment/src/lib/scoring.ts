export const TOTAL_QUESTIONS = 150;
export const CORRECT_QUARTERS = 4; // +1 mark
export const WRONG_QUARTERS = -1; // -0.25 marks
export const DROPPED_QUARTERS = 4; // +1 mark regardless of response

export interface KeyQuestion {
  questionNo: number;
  acceptedAnswers: string[];
  dropped: boolean;
}

export interface ScoreBreakdown {
  rawQuarters: number;
  rawScore: number;
  correct: number;
  wrong: number;
  blank: number;
  dropped: number;
}

export const OPTION_LETTERS = ["A", "B", "C", "D"] as const;

/**
 * Normalises an answer string to 150 single-character slots. Anything not
 * A-D becomes a blank slot ("-"), never a wrong answer.
 */
export function normaliseResponses(responses: unknown, totalQuestions = TOTAL_QUESTIONS): string[] {
  let raw = "";
  if (typeof responses === "string") raw = responses;
  else if (Array.isArray(responses)) raw = responses.map((r) => String(r ?? "")).join("");
  const chars: string[] = [];
  for (let i = 0; i < totalQuestions; i++) {
    const ch = (raw[i] || "").toUpperCase();
    chars.push(ch === "A" || ch === "B" || ch === "C" || ch === "D" ? ch : "-");
  }
  return chars;
}

export function isValidResponseString(responses: unknown): responses is string {
  return typeof responses === "string" && /^[A-D-]+$/.test(responses) && responses.length === TOTAL_QUESTIONS;
}

/**
 * Integer quarter-marks only, so no floating point ever enters the ledger:
 * +4 for a correct answer, -1 for a wrong answer, 0 for a blank, and +4 for
 * every dropped question (whether it was attempted or not).
 */
export function scoreResponses(
  responses: string[] | string | null | undefined,
  questions: KeyQuestion[],
  totalQuestions = TOTAL_QUESTIONS,
): ScoreBreakdown {
  const slots = Array.isArray(responses)
    ? responses.map((r) => String(r ?? "").trim().toUpperCase())
    : normaliseResponses(responses, totalQuestions);
  const byQuestion = new Map<number, KeyQuestion>();
  for (const q of questions) byQuestion.set(q.questionNo, q);

  let rawQuarters = 0;
  let correct = 0;
  let wrong = 0;
  let blank = 0;
  let dropped = 0;

  for (let qNo = 1; qNo <= totalQuestions; qNo++) {
    const question = byQuestion.get(qNo);
    const answer = slots[qNo - 1] || "-";
    if (question?.dropped) {
      dropped += 1;
      rawQuarters += DROPPED_QUARTERS;
      continue;
    }
    if (answer === "-" || answer === "") {
      blank += 1;
      continue;
    }
    if (question && question.acceptedAnswers.map((a) => a.toUpperCase()).includes(answer)) {
      correct += 1;
      rawQuarters += CORRECT_QUARTERS;
    } else {
      wrong += 1;
      rawQuarters += WRONG_QUARTERS;
    }
  }

  return { rawQuarters, rawScore: rawQuarters / 4, correct, wrong, blank, dropped };
}

/** A key is publishable only with all 150 questions defined. */
export function validateKeyQuestions(
  questions: Array<{ questionNo: number; acceptedAnswers: string[]; dropped?: boolean }>,
  totalQuestions = TOTAL_QUESTIONS,
): string[] {
  const errors: string[] = [];
  const seen = new Set<number>();
  for (const q of questions) {
    if (!Number.isInteger(q.questionNo) || q.questionNo < 1 || q.questionNo > totalQuestions) {
      errors.push(`Question number ${q.questionNo} is outside 1..${totalQuestions}`);
      continue;
    }
    if (seen.has(q.questionNo)) errors.push(`Question ${q.questionNo} is defined twice`);
    seen.add(q.questionNo);
    if (!q.dropped) {
      const accepted = (q.acceptedAnswers || []).map((a) => a.toUpperCase());
      if (!accepted.length) errors.push(`Question ${q.questionNo} needs at least one accepted option`);
      for (const a of accepted) {
        if (!["A", "B", "C", "D"].includes(a)) {
          errors.push(`Question ${q.questionNo} has an invalid option "${a}"`);
        }
      }
    }
  }
  if (questions.length !== totalQuestions) {
    errors.push(`Expected ${totalQuestions} questions, received ${questions.length}`);
  }
  return errors;
}
