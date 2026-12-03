import { deleteAccount, getAccount, hasAccountDeletionReceipt } from "@/src/server/account";
import { clearedSessionCookie, requireDeletionUser, requireUser } from "@/src/server/auth";
import { rateLimitResponse } from "@/src/server/rate-limit";
import { json, readJson, serverError } from "../http";

/** Returns only the authenticated user's account details and activity totals. */
export async function GET(request: Request): Promise<Response> {
  try {
    const user = await requireUser(request);
    if (user instanceof Response) return user;
    const account = await getAccount(user.sub);
    return account ? json(account) : json({ error: "Account not found" }, 404);
  } catch (error) {
    return serverError(error);
  }
}

/** Permanently removes the authenticated account and its user-owned data. */
export async function DELETE(request: Request): Promise<Response> {
  try {
    const user = await requireDeletionUser(request);
    if (user instanceof Response) return user;
    const limited = rateLimitResponse(`delete-account:${user.sub}`, { windowMs: 60_000, maxRequests: 3 });
    const result = await readJson(request, 256);
    if (result instanceof Response) return result;
    if (
      !result.body ||
      typeof result.body !== "object" ||
      (result.body as { confirmation?: unknown }).confirmation !== "DELETE"
    ) {
      return json({ error: 'Type "DELETE" to confirm account deletion.' }, 400);
    }
    if (await hasAccountDeletionReceipt(user.sub, user.tokenDigest)) {
      return new Response(null, {
        status: 204,
        headers: { "set-cookie": clearedSessionCookie(), "cache-control": "no-store" },
      });
    }
    if (limited) return limited;
    const deletion = await deleteAccount(user.sub, user.tokenDigest, user.tokenExpiresAt);
    if (deletion === "missing") return json({ error: "Account not found" }, 404);
    return new Response(null, {
      status: 204,
      headers: { "set-cookie": clearedSessionCookie(), "cache-control": "no-store" },
    });
  } catch (error) {
    return serverError(error);
  }
}
