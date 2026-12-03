import { requireUser } from "@/src/server/auth";
import { InvalidSessionCursorError, listSessions } from "@/src/server/sessions/store";
import { json, serverError } from "../http";

export async function GET(request: Request): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    const params = new URL(request.url).searchParams;
    const limits = params.getAll("limit");
    const cursors = params.getAll("cursor");
    if (limits.length > 1 || cursors.length > 1) return json({ error: "Pagination parameters must appear once" }, 400);
    const rawLimit = limits[0];
    const limit = rawLimit === undefined ? undefined : Number(rawLimit);
    if (
      rawLimit !== undefined &&
      (!/^[1-9]\d*$/.test(rawLimit) || !Number.isSafeInteger(limit) || (limit !== undefined && limit > 100))
    ) {
      return json({ error: "limit must be an integer from 1 to 100" }, 400);
    }
    const cursor = cursors[0];
    if (cursor !== undefined && !cursor) return json({ error: "cursor must not be empty" }, 400);
    try {
      return json(await listSessions(user.sub, { limit, cursor }));
    } catch (error) {
      if (error instanceof InvalidSessionCursorError) return json({ error: "Invalid session cursor" }, 400);
      throw error;
    }
  } catch (e) {
    return serverError(e);
  }
}
