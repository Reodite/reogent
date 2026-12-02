import { requireUser } from "@/src/server/auth";
import { rateLimitResponse } from "@/src/server/rate-limit";
import { CODE_PATTERN, getGroupForMember, joinGroup, leaveGroup } from "@/src/server/sharer/store";
import { json, serverError } from "../../../http";

type Ctx = { params: Promise<{ code: string }> };

/** GET /api/sharer/groups/[code] — reads a group the caller already belongs to. */
export async function GET(request: Request, { params }: Ctx): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    const { code } = await params;
    if (!CODE_PATTERN.test(code)) return json({ error: "Invalid group code" }, 400);

    const group = await getGroupForMember(user.sub, code);
    if (!group) return json({ error: "Not a member of this group" }, 404);
    return json({ group });
  } catch (e) {
    return serverError(e);
  }
}

/** POST /api/sharer/groups/[code] — joins the caller to the group. */
export async function POST(request: Request, { params }: Ctx): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    const { code } = await params;
    if (!CODE_PATTERN.test(code)) return json({ error: "Invalid group code" }, 400);

    const limited = rateLimitResponse(`join-group:${user.sub}`, { windowMs: 60_000, maxRequests: 10 });
    if (limited) return limited;
    const group = await joinGroup(user.sub, code);
    if (group.reason === "unknown-group") return json({ error: "Unknown group" }, 404);
    if (group.reason === "group-limit") return json({ error: "You can belong to at most 50 groups" }, 409);
    if (group.reason === "member-limit") return json({ error: "This group already has 20 members" }, 409);
    return json({ group: group.group });
  } catch (e) {
    return serverError(e);
  }
}

/** DELETE /api/sharer/groups/[code] — the caller leaves the group. */
export async function DELETE(request: Request, { params }: Ctx): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    const { code } = await params;
    if (!CODE_PATTERN.test(code)) return json({ error: "Invalid group code" }, 400);

    const left = await leaveGroup(user.sub, code);
    if (!left) return json({ error: "Not a member of this group" }, 404);
    return new Response(null, { status: 204 });
  } catch (e) {
    return serverError(e);
  }
}
