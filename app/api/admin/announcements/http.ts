import { AnnouncementError } from "@/src/server/announcements/publishing";
import { json, serverError } from "../../http";

export function announcementErrorResponse(error: unknown): Response {
  if (error instanceof AnnouncementError) {
    const status = error.code === "validation" ? 400 : error.code === "conflict" ? 409 : 404;
    return json({ error: error.message, ...(error.fields ? { fields: error.fields } : {}) }, status);
  }
  return serverError(error);
}
