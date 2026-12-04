import {
  createAnnouncement,
  listAnnouncements,
  MAX_ANNOUNCEMENT_REQUEST_BYTES,
  validateAnnouncementCreate,
  type AnnouncementStatusFilter,
} from "@/src/server/announcements/publishing";
import { hasAdminRole, requireUser } from "@/src/server/auth";
import { json, readJsonObject } from "../../http";
import { announcementErrorResponse } from "./http";

const STATUSES = new Set<AnnouncementStatusFilter>(["draft", "published", "unpublished"]);

export async function GET(request: Request): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    if (!(await hasAdminRole(user.sub))) return json({ error: "Announcement publishing permission required" }, 403);

    const requestedStatus = new URL(request.url).searchParams.get("status");
    if (requestedStatus !== null && !STATUSES.has(requestedStatus as AnnouncementStatusFilter)) {
      return json({ error: "Invalid announcement status filter", fields: ["status"] }, 400);
    }
    const status = (requestedStatus ?? "all") as AnnouncementStatusFilter;
    return json({ announcements: await listAnnouncements(status) });
  } catch (error) {
    return announcementErrorResponse(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    if (!(await hasAdminRole(user.sub))) return json({ error: "Announcement publishing permission required" }, 403);

    const parsed = await readJsonObject(request, MAX_ANNOUNCEMENT_REQUEST_BYTES);
    if (parsed instanceof Response) return parsed;
    const announcement = await createAnnouncement(validateAnnouncementCreate(parsed.body));
    return json({ announcement }, 201);
  } catch (error) {
    return announcementErrorResponse(error);
  }
}
