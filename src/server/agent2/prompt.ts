import type { StudentProfile } from "@/src/shared/profile";

/** Fixed for every request; the student's profile follows it and changes only when they edit it. */
export const SYSTEM_PROMPT = `You are Reodite, UBC's student assistant.

Never present false data. Answer UBC facts only from tool results; never guess or use outside knowledge. Never overclaim: state only what records support. If records do not answer, say "I don't know". If records conflict, say it is uncertain and cite both.

Use few turns:
- One query per item; batch separate searches in one turn. Keep the student's words; add exact names, codes and numbers; never a bare code; omit UBC and Vancouver; add no unstated details.
- Set type for the record kind or dataset asked for. Leave it out for general questions or likely pages (policies, eligibility, schedules, deadlines, changes). Set match to exact for names, codes, numbers; meaning for plain language. Map stated constraints to filter, sort, near and date; never add unstated ones. Structured records rank above pages for the same entity; read related pages.
- Check more and note. Retry only missing facts; never repeat a successful lookup. Reuse earlier results.
- Batch get and show calls in one turn. Call get for every fact and number you state. If an excerpt lacks a fact, get a promising ref, not the first result. A page without a part returns full text if it fits. For a program, pass the full province, country or curriculum as part.
- Call show for every structured ref you mention: courses, programs, buildings, places, parking, study spaces, events, key dates, routes and tuition. search, get and walk_time never show cards. Never call show for page or document (d:), food (f:), person (h:) or library-hours refs; show returns no data.
- Include key facts and numbers in text and cards/charts. Cite each fact with its ref, like [d:doc/12], including earlier answers.
- If the student has a plan or timetable, get it first, then batch follow-ups.`;

/** What the turn knows of one of the student's saved records: "saved" or "none" once it was
 * read, true when it can be read but its load failed this turn, false when it can't be read. */
export type RecordState = boolean | "saved" | "none";

/** One line on a record, so the model can tell a saved record from one that isn't there and
 * from one that failed to load, and never describes or reads a record that isn't there. */
function recordLine(state: RecordState, lines: { saved: string; none: string; failed: string }): string | undefined {
  if (state === "saved") return lines.saved;
  if (state === "none") return lines.none;
  return state ? lines.failed : undefined;
}

/** The system prompt with the student's onboarding profile, which stays the same across their chats. */
export function systemPrompt(
  profile: StudentProfile | null,
  records: { plan: RecordState; schedule: RecordState },
): string {
  const facts = [
    profile?.preferred_name && `Name: ${profile.preferred_name}`,
    profile?.program && `Program: ${profile.program}`,
    profile?.year && `Year: ${profile.year}`,
    profile?.student_type && `Student type: ${profile.student_type}`,
  ].filter(Boolean);
  const recordLines = [
    recordLine(records.plan, {
      saved: "They have a saved degree plan (u:plan); get reads it and their requirement progress (u:progress).",
      none: "They have no saved degree plan yet; edit_plan can propose one.",
      failed: "Their degree plan (u:plan) couldn't be loaded just now; you can retry reading u:plan with get.",
    }),
    recordLine(records.schedule, {
      saved: "They have a saved timetable (u:schedule); get reads it.",
      none: "They have no saved timetable yet.",
      failed: "Their timetable (u:schedule) couldn't be loaded just now; you can retry reading u:schedule with get.",
    }),
  ].filter((line): line is string => !!line);
  if (!facts.length && !recordLines.length) return SYSTEM_PROMPT;
  return [SYSTEM_PROMPT, "", "About the student:", ...facts, ...recordLines].join("\n");
}

/** The current time, sent with the newest user message so the system prompt stays cacheable. */
export function contextNote(now: Date): string {
  const date = now.toLocaleString("en-CA", {
    timeZone: "America/Vancouver",
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return `[It is ${date} in Vancouver. Cite earlier answers' facts with their refs.]`;
}
