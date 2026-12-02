import { parseWith } from "./schema";
import { studentProfileSchema } from "./user-data-schemas";

// The per-user student profile: optional defaults the agent uses for tuition,
// cost, and program tools instead of asking. Stored in one MongoDB document per user.

export type StudentType = "domestic" | "international";
/** Explicit appearance preference, initialized from the device when unset. */
export type ThemeMode = "light" | "dark";

/** Student details and preferences for onboarding, Account, and database storage. */
export interface StudentProfile {
  preferred_name?: string;
  program?: string;
  /** Year of study, an integer from 1 to 10. */
  year?: number;
  student_type?: StudentType;
  theme?: ThemeMode;
  onboarding_completed?: boolean;
}

/** The signed-in user's identity, saved student profile, and recorded activity. */
export interface AccountDetails {
  username: string;
  displayName?: string | null;
  email?: string | null;
  createdAt: string | null;
  profile: StudentProfile | null;
  tokensSpent: number;
  tokenTrackingStartedAt: string;
  pulseQuestionsAnswered: number;
}

/** Validates an untrusted profile. Rejects unknown keys, invalid field types or
 * lengths, years outside 1–10, and unsupported student types or themes.
 * Trims names and programs and omits blank strings. */
export function parseProfile(body: unknown): { ok: true; value: StudentProfile } | { ok: false; error: string } {
  const parsed = parseWith(studentProfileSchema, body);
  if (!parsed.ok) {
    const errors: Record<string, string> = {
      "value must be an object": "Body must be an object",
      "value.student_type must be domestic or international": "student_type must be domestic or international",
      "value.theme must be light or dark": "theme must be light or dark",
      "value.onboarding_completed must be a boolean": "onboarding_completed must be a boolean",
    };
    if (parsed.error.startsWith("value.year ")) {
      return { ok: false, error: "year must be an integer from 1 to 10" };
    }
    const unknownField = parsed.error.match(/^value\.(.+) is not allowed$/u)?.[1];
    if (unknownField) return { ok: false, error: `Unknown field: ${unknownField}` };
    const field = parsed.error.match(/^value\.(preferred_name|program) must be/u)?.[1];
    const message = field
      ? `${field} must be a string of at most ${field === "program" ? 120 : 64} characters`
      : (errors[parsed.error] ?? parsed.error.replace(/^value\./u, ""));
    return { ok: false, error: message };
  }
  const value = parsed.value;
  const preferredName = value.preferred_name?.trim();
  const program = value.program?.trim();
  return {
    ok: true,
    value: {
      ...(preferredName ? { preferred_name: preferredName } : {}),
      ...(program ? { program } : {}),
      ...(value.year !== undefined ? { year: value.year } : {}),
      ...(value.student_type !== undefined ? { student_type: value.student_type } : {}),
      ...(value.theme !== undefined ? { theme: value.theme } : {}),
      ...(value.onboarding_completed !== undefined ? { onboarding_completed: value.onboarding_completed } : {}),
    },
  };
}
