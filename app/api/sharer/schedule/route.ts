import { requireUser } from "@/src/server/auth";
import { getPerson, savePerson } from "@/src/server/sharer/store";
import { parseWith } from "@/src/shared/schema";
import { sharerPersonDataSchema } from "@/src/shared/user-data-schemas";
import { json, readJsonObject, serverError } from "../../http";

// A full Workday schedule serializes to a few KB; the cap blocks abuse of
// the JSONB column rather than any real schedule.
const MAX_SCHEDULE_BYTES = 262_144;

/** GET /api/sharer/schedule — the caller's person record, or `{ person: null }`. */
export async function GET(request: Request): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    return json({ person: await getPerson(user.sub) });
  } catch (e) {
    return serverError(e);
  }
}

/** PUT /api/sharer/schedule — replaces the caller's person record. */
export async function PUT(request: Request): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    const result = await readJsonObject(request, MAX_SCHEDULE_BYTES);
    if (result instanceof Response) return result;
    const parsed = parseWith(sharerPersonDataSchema, result.body);
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    const handle = parsed.value.handle.trim();
    if (!handle) return json({ error: "handle must be a 1-64 character string" }, 400);

    const person = await savePerson(user.sub, {
      handle,
      avatar: parsed.value.avatar,
      schedule: parsed.value.schedule,
    });
    return json({ person });
  } catch (e) {
    return serverError(e);
  }
}
