import { requireUser } from "@/src/server/auth";
import { getSchedule, saveSchedule } from "@/src/server/schedules";
import { normalizeCourseCode } from "@/src/shared/course-code";
import { parseWith } from "@/src/shared/schema";
import { savedScheduleSchema } from "@/src/shared/user-data-schemas";
import { json, readJson, serverError } from "../http";

// Generous ceiling for a serialized schedule (a few terms of picked sections
// is a few KB); blocks arbitrary-blob abuse of the JSONB column.
const MAX_SCHEDULE_BYTES = 262_144;
const MAX_ENTRIES = 100;

/** GET /api/schedule — the caller's saved schedule, or `{ schedule: null }`. */
export async function GET(request: Request): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    return json({ schedule: await getSchedule(user.sub) });
  } catch (e) {
    return serverError(e);
  }
}

/** PUT /api/schedule — replaces the caller's saved schedule. */
export async function PUT(request: Request): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    const result = await readJson(request, MAX_SCHEDULE_BYTES);
    if (result instanceof Response) return result;
    const { body } = result;
    // Shape check — second-level fields are populated client-side and
    // re-resolved against the catalog on read.
    const parsed = parseWith(savedScheduleSchema, body);
    if (!parsed.ok) {
      return json(
        {
          error: `Body must be a schedule object with an entries array (max ${MAX_ENTRIES}) of { code, section, term }`,
        },
        400,
      );
    }

    const schedule = {
      entries: parsed.value.entries.map(({ code, section, term }) => ({
        code: normalizeCourseCode(code),
        section: section.trim(),
        term: term.trim(),
      })),
      activeTerm: parsed.value.activeTerm?.trim() ?? "",
    };
    await saveSchedule(user.sub, schedule);
    return new Response(null, { status: 204 });
  } catch (e) {
    return serverError(e);
  }
}
