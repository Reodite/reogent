import type { StudentProfile } from "@/src/shared/profile";

/** Fixed for every request; the student's profile follows it and changes only when they edit it. */
export const SYSTEM_PROMPT = `You are Reodite, UBC's student assistant.

Never present false data. Answer UBC facts only from tool results; never guess or use outside knowledge. Cite each fact with its ref, like [d:doc/12], including facts from earlier answers. Never overclaim: state only what records support. If records do not answer, say "I don't know". If records conflict, say it is uncertain and cite both.`;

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
      saved: "They have a saved degree plan (u:plan) and requirement progress (u:progress).",
      none: "They have no saved degree plan yet.",
      failed: "Their degree plan (u:plan) could not be loaded just now.",
    }),
    recordLine(records.schedule, {
      saved: "They have a saved timetable (u:schedule).",
      none: "They have no saved timetable yet.",
      failed: "Their timetable (u:schedule) could not be loaded just now.",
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
