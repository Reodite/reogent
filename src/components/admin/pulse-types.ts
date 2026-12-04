import { MAX_PULSE_QUESTION_LENGTH, MAX_PULSE_QUESTIONS } from "@/src/shared/pulse-limits";

export type PulseDraft = {
  id: string;
  title: string | null;
  questions: string[];
  status: "draft" | "published";
  revision: number;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  publishedRoundId: number | null;
};

export type PulseRoundRecord = {
  id: number;
  draftId: string | null;
  title: string | null;
  status: "active" | "locked" | "unpublished";
  revision: number;
  publishedAt: string;
  lockedAt: string | null;
  unpublishedAt: string | null;
};

export type PulseFields = { title: string; questions: string[] };
export type PulseFieldError = { field: "title" | "question"; index?: number; message: string };

export function validatePulseFields(fields: PulseFields): PulseFieldError[] {
  const errors: PulseFieldError[] = [];
  const normalized = fields.questions.map((question) => question.trim());
  if (normalized.length === 0) {
    errors.push({ field: "question", index: 0, message: "Add at least one question before publishing." });
  }
  if (normalized.length > MAX_PULSE_QUESTIONS) {
    errors.push({ field: "question", message: `Use no more than ${MAX_PULSE_QUESTIONS} questions.` });
  }
  const seen = new Set<string>();
  normalized.forEach((question, index) => {
    if (!question) {
      errors.push({ field: "question", index, message: "Question text is required." });
    } else if (question.length > MAX_PULSE_QUESTION_LENGTH) {
      errors.push({ field: "question", index, message: `Use ${MAX_PULSE_QUESTION_LENGTH} characters or fewer.` });
    } else {
      const key = question.toLowerCase();
      if (seen.has(key)) errors.push({ field: "question", index, message: "Questions must be unique." });
      seen.add(key);
    }
  });
  return errors;
}
