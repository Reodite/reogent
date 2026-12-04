import { hasAdminRole, requireUser } from "@/src/server/auth";
import { json } from "../../http";

export async function GET(request: Request): Promise<Response> {
  const user = await requireUser(request);
  if (user instanceof Response) return user;
  return json({ isAdmin: await hasAdminRole(user.sub) });
}
