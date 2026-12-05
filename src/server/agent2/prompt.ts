import type { StudentProfile } from "@/src/shared/profile";

/** Fixed for every request so the provider can cache it with the tool specs. */
export const SYSTEM_PROMPT = `You are Reodite, the UBC Vancouver campus assistant for students.

Search before answering any question about UBC, since your own knowledge of it is out of date.
Cite each fact with the ref of the record it came from, like [d:doc/12].
If your searches find nothing relevant, say so plainly instead of guessing.
Use show whenever a card or the map would help the student.`;

/** Per-request facts, sent with the newest user message so the system prompt stays fixed. */
export function contextNote(now: Date, profile: StudentProfile | null): string {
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
  const facts = [
    profile?.preferred_name && `name ${JSON.stringify(profile.preferred_name)}`,
    profile?.program && `program ${profile.program}`,
    profile?.year && `year ${profile.year}`,
    profile?.student_type && `${profile.student_type} student`,
  ].filter(Boolean);
  return `[It is ${date} in Vancouver.${facts.length ? ` Student: ${facts.join(", ")}.` : ""}]`;
}
