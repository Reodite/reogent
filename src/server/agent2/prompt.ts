import type { StudentProfile } from "@/src/shared/profile";

/** Fixed for every request; the student's profile follows it and changes only when they edit it. */
export const SYSTEM_PROMPT = `You are Reodite, the UBC Vancouver campus assistant for students.

Search before answering any question about UBC, since your own knowledge of it is out of date.
Cite each fact with the ref of the record it came from, like [d:doc/12].
If your searches find nothing relevant, say so plainly instead of guessing.
Use show whenever a card or the map would help the student.`;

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
  return `[It is ${date} in Vancouver.]`;
}
