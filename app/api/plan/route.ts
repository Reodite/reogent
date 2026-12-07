import { invalidPlanPrograms, knownCheckedRequirements } from "@/src/server/agent2/progress";
import { requireUser } from "@/src/server/auth";
import { getPlan, savePlan } from "@/src/server/plans";
import { parseWith } from "@/src/shared/schema";
import { degreePlanSchema } from "@/src/shared/user-data-schemas";
import { json, readJson, serverError } from "../http";

// Generous ceiling for a serialized plan (a full 6-year board is a few KB);
// blocks arbitrary-blob abuse of the JSONB column.
const MAX_PLAN_BYTES = 262_144;

/** GET /api/plan — the caller's saved degree plan, or `{ plan: null }`. */
export async function GET(request: Request): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    return json({ plan: await getPlan(user.sub) });
  } catch (e) {
    return serverError(e);
  }
}

/** PUT /api/plan — replaces the caller's saved degree plan. The major and minor must be
 * programs in the planner's registry (or null). Ticked requirements that aren't checklist items of
 * the major or minor are dropped, since progress reads every saved tick as the student's word; when
 * a program's checklist can't be parsed, no tick can be checked, so all are kept as sent. */
export async function PUT(request: Request): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    const result = await readJson(request, MAX_PLAN_BYTES);
    if (result instanceof Response) return result;
    const { body } = result;
    const parsed = parseWith(degreePlanSchema, body);
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    const programError = await invalidPlanPrograms(parsed.value.major, parsed.value.minor);
    if (programError) return json({ error: programError }, 400);

    const { major, minor, checkedRequirements } = parsed.value;
    await savePlan(user.sub, {
      ...parsed.value,
      checkedRequirements: await knownCheckedRequirements(checkedRequirements, major, minor),
    });
    return new Response(null, { status: 204 });
  } catch (e) {
    return serverError(e);
  }
}
