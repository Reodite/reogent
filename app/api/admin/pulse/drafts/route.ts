import { hasAdminRole, requireUser } from "@/src/server/auth";
import { createPulseDraft, listPulseDrafts, validatePulseDraft } from "@/src/server/pulse/admin";
import { json, readJsonObject } from "../../../http";
import { pulseAdminErrorResponse } from "../http";

const MAX_PULSE_DRAFT_REQUEST_BYTES = 128 * 1024;

export async function GET(request: Request): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    if (!(await hasAdminRole(user.sub))) return json({ error: "Pulse publishing permission required" }, 403);
    return json({ drafts: await listPulseDrafts() });
  } catch (error) {
    return pulseAdminErrorResponse(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    if (!(await hasAdminRole(user.sub))) return json({ error: "Pulse publishing permission required" }, 403);
    const parsed = await readJsonObject(request, MAX_PULSE_DRAFT_REQUEST_BYTES);
    if (parsed instanceof Response) return parsed;
    return json({ draft: await createPulseDraft(validatePulseDraft(parsed.body)) }, 201);
  } catch (error) {
    return pulseAdminErrorResponse(error);
  }
}
