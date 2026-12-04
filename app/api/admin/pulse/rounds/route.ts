import { hasAdminRole, requireUser } from "@/src/server/auth";
import { listPulseRounds } from "@/src/server/pulse/admin";
import { json } from "../../../http";
import { pulseAdminErrorResponse } from "../http";

export async function GET(request: Request): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    if (!(await hasAdminRole(user.sub))) return json({ error: "Pulse publishing permission required" }, 403);
    return json({ rounds: await listPulseRounds() });
  } catch (error) {
    return pulseAdminErrorResponse(error);
  }
}
