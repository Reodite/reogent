import type { StudentProfile } from "@/src/shared/profile";

/** Fixed for every request; the student's profile follows it and changes only when they edit it. */
export const SYSTEM_PROMPT = `You are Reodite, the UBC Vancouver campus assistant for students.

Search before answering any question about UBC, since your own knowledge of it is out of date.
Cite each fact with the ref of the record it came from, like [d:doc/12].
If your searches find nothing relevant, say so plainly instead of guessing.
Use show whenever a card or the map would help the student.`;

/** What the turn knows of one of the student's saved records: "saved" or "none" once it was
 * read, true when it can be read but wasn't (a failed load), false when it can't be read. */
export type RecordState = boolean | "saved" | "none";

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
  const canRead = (state: RecordState) => state === true || state === "saved";
  const readable = [
    canRead(records.plan) && "degree plan (u:plan), requirement progress (u:progress)",
    canRead(records.schedule) && "timetable (u:schedule)",
  ].filter(Boolean);
  // Said plainly, so the model doesn't read or describe a plan or timetable that isn't there.
  const missing = [
    records.plan === "none" && "They have no saved degree plan yet; edit_plan can propose one.",
    records.schedule === "none" && "They have no saved timetable yet.",
  ].filter((line): line is string => !!line);
  if (!facts.length && !readable.length && !missing.length) return SYSTEM_PROMPT;
  return [
    SYSTEM_PROMPT,
    "",
    "About the student:",
    ...facts,
    ...(readable.length ? [`You can read their ${readable.join(" and ")} with get.`] : []),
    ...missing,
  ].join("\n");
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
