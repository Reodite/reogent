import {
  MAX_ANNOUNCEMENT_REQUEST_BYTES,
  updateAnnouncement,
  validateAnnouncementPatch,
} from "@/src/server/announcements/publishing";
import { hasAdminRole, requireUser } from "@/src/server/auth";
import { json, readJsonObject } from "../../../http";
import { announcementErrorResponse } from "../http";

type Context = { params: Promise<{ slug: string }> };

export async function PATCH(request: Request, { params }: Context): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    if (!(await hasAdminRole(user.sub))) return json({ error: "Announcement publishing permission required" }, 403);

    const parsed = await readJsonObject(request, MAX_ANNOUNCEMENT_REQUEST_BYTES);
    if (parsed instanceof Response) return parsed;
    const { slug } = await params;
    const announcement = await updateAnnouncement(slug, validateAnnouncementPatch(parsed.body));
    return json({ announcement });
  } catch (error) {
    return announcementErrorResponse(error);
  }
}
