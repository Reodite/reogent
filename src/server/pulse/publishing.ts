import { publishRound } from "./store";

export const MAX_PULSE_QUESTIONS = 64;
export const MAX_PULSE_QUESTION_LENGTH = 280;
export const MAX_PULSE_PUBLISH_BYTES = 32 * 1024;

export interface PulseRoundInput {
  title: string | null;
  questions: string[];
}

export type PulseValidationResult = { ok: true; value: PulseRoundInput } | { ok: false; errors: string[] };

export function validatePulseRound(raw: unknown): PulseValidationResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ["Body must be an object"] };
  }

  const input = raw as Record<string, unknown>;
  const errors: string[] = [];
  for (const key of Object.keys(input)) {
    if (key !== "title" && key !== "questions") errors.push(`${key} is not allowed`);
  }

  if (input.title !== undefined && input.title !== null && typeof input.title !== "string") {
    errors.push("title must be a string or null");
  }
  if (!Array.isArray(input.questions)) {
    errors.push("questions must be an array");
  } else if (input.questions.length === 0) {
    errors.push("questions must not be empty");
  } else if (input.questions.length > MAX_PULSE_QUESTIONS) {
    return {
      ok: false,
      errors: [...errors, `questions must contain no more than ${MAX_PULSE_QUESTIONS} items`],
    };
  }

  if (!Array.isArray(input.questions)) return { ok: false, errors };

  const seen = new Set<string>();
  const questions: string[] = [];
  input.questions.forEach((question, index) => {
    if (typeof question !== "string" || question.trim() === "") {
      errors.push(`questions[${index}] must be a non-empty string`);
      return;
    }
    const text = question.trim();
    if (text.length > MAX_PULSE_QUESTION_LENGTH) {
      errors.push(`questions[${index}] exceeds ${MAX_PULSE_QUESTION_LENGTH} characters`);
      return;
    }
    const key = text.toLowerCase();
    if (seen.has(key)) {
      errors.push(`questions[${index}] duplicates an earlier question`);
      return;
    }
    seen.add(key);
    questions.push(text);
  });

  if (errors.length) return { ok: false, errors };
  const title = typeof input.title === "string" ? input.title.trim() || null : null;
  return { ok: true, value: { title, questions } };
}

export async function publishPulseRound(input: PulseRoundInput) {
  return publishRound(input);
}
