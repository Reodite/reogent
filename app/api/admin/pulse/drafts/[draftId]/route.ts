import { hasAdminRole, requireUser } from "@/src/server/auth";
import { deletePulseDraft, updatePulseDraft, validatePulseDraft } from "@/src/server/pulse/admin";
import { json, readJsonObject } from "../../../../http";
import { pulseAdminErrorResponse } from "../../http";

const MAX_PULSE_DRAFT_REQUEST_BYTES = 128 * 1024;
type Context = { params: Promise<{ draftId: string }> };

function revisionFrom(body: Record<string, unknown>): number | Response {
  const revision = body.revision;
  if (!Number.isSafeInteger(revision) || (revision as number) < 0) {
    return json({ error: "revision must be a non-negative integer", fields: ["revision"] }, 400);
  }
  return revision as number;
}

export async function PATCH(request: Request, { params }: Context): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    if (!(await hasAdminRole(user.sub))) return json({ error: "Pulse publishing permission required" }, 403);
    const parsed = await readJsonObject(request, MAX_PULSE_DRAFT_REQUEST_BYTES);
    if (parsed instanceof Response) return parsed;
    const body = { ...parsed.body };
    const revision = revisionFrom(body);
    if (revision instanceof Response) return revision;
    delete body.revision;
    const { draftId } = await params;
    return json({ draft: await updatePulseDraft(draftId, revision, validatePulseDraft(body)) });
  } catch (error) {
    return pulseAdminErrorResponse(error);
  }
}

export async function DELETE(request: Request, { params }: Context): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    if (!(await hasAdminRole(user.sub))) return json({ error: "Pulse publishing permission required" }, 403);
    const parsed = await readJsonObject(request, 1024);
    if (parsed instanceof Response) return parsed;
    if (Object.keys(parsed.body).some((key) => key !== "revision")) {
      return json({ error: "Only revision is allowed", fields: ["body"] }, 400);
    }
    const revision = revisionFrom(parsed.body);
    if (revision instanceof Response) return revision;
    const { draftId } = await params;
    return json({ draft: await deletePulseDraft(draftId, revision) });
  } catch (error) {
    return pulseAdminErrorResponse(error);
  }
}
