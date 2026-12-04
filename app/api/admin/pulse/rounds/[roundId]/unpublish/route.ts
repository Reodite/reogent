import { hasAdminRole, requireUser } from "@/src/server/auth";
import { transitionPulseRound } from "@/src/server/pulse/admin";
import { json, readJsonObject } from "../../../../../http";
import { parsePulseRoundId, pulseAdminErrorResponse } from "../../../http";

type Context = { params: Promise<{ roundId: string }> };

export async function POST(request: Request, { params }: Context): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    if (!(await hasAdminRole(user.sub))) return json({ error: "Pulse publishing permission required" }, 403);
    const parsed = await readJsonObject(request, 1024);
    if (parsed instanceof Response) return parsed;
    if (Object.keys(parsed.body).some((key) => key !== "revision")) {
      return json({ error: "Only revision is allowed", fields: ["body"] }, 400);
    }
    const revision = parsed.body.revision;
    if (!Number.isSafeInteger(revision) || (revision as number) < 0) {
      return json({ error: "revision must be a non-negative integer", fields: ["revision"] }, 400);
    }
    const { roundId: rawRoundId } = await params;
    const roundId = parsePulseRoundId(rawRoundId);
    if (roundId instanceof Response) return roundId;
    return json({ round: await transitionPulseRound(roundId, revision as number, "unpublish") });
  } catch (error) {
    return pulseAdminErrorResponse(error);
  }
}
