import { unpublishAnnouncement } from "@/src/server/announcements/publishing";
import { hasAdminRole, requireUser } from "@/src/server/auth";
import { json } from "../../../../http";
import { announcementErrorResponse } from "../../http";

type Context = { params: Promise<{ slug: string }> };

export async function POST(request: Request, { params }: Context): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    if (!(await hasAdminRole(user.sub))) return json({ error: "Announcement publishing permission required" }, 403);

    const { slug } = await params;
    const announcement = await unpublishAnnouncement(slug);
    return json({ announcement });
  } catch (error) {
    return announcementErrorResponse(error);
  }
}
