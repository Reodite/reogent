import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE, GET } from "./route";

const mocks = vi.hoisted(() => ({
  verify: vi.fn(),
  getAccount: vi.fn(),
  deleteAccount: vi.fn(),
  hasAccountDeletionReceipt: vi.fn(),
  rateLimit: vi.fn(),
  requireUser: vi.fn(),
  requireDeletionUser: vi.fn(),
}));
vi.mock("jose", () => ({ jwtVerify: mocks.verify, SignJWT: vi.fn() }));
vi.mock("@/src/server/account", () => ({
  getAccount: mocks.getAccount,
  deleteAccount: mocks.deleteAccount,
  hasAccountDeletionReceipt: mocks.hasAccountDeletionReceipt,
}));
vi.mock("@/src/server/rate-limit", () => ({ rateLimitResponse: mocks.rateLimit }));
vi.mock("@/src/server/auth", () => ({
  clearedSessionCookie: () => "reodite_session=; Max-Age=0",
  requireUser: mocks.requireUser,
  requireDeletionUser: mocks.requireDeletionUser,
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("JWT_SECRET", "test-secret");
  vi.stubEnv("AUTH_ENABLED", "true");
  mocks.verify.mockResolvedValue({ payload: { sub: "u1", username: "ada" } });
  mocks.deleteAccount.mockResolvedValue("deleted");
  mocks.hasAccountDeletionReceipt.mockResolvedValue(false);
  mocks.rateLimit.mockReturnValue(null);
  mocks.requireUser.mockResolvedValue({ sub: "u1", username: "ada" });
  mocks.requireDeletionUser.mockImplementation(async (request: Request) =>
    request.headers.get("x-reodite-user") === "u1"
      ? { sub: "u1", username: "ada", tokenDigest: "token-hash", tokenExpiresAt: new Date("2026-12-10T00:00:00Z") }
      : new Response(null, { status: 401 }),
  );
});

describe("DELETE /api/account", () => {
  it("requires an authenticated owner and exact confirmation before deletion", async () => {
    mocks.requireDeletionUser.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect((await DELETE(request())).status).toBe(401);
    const wrongOwner = await DELETE(
      new Request("http://localhost/api/account", {
        method: "DELETE",
        headers: { cookie: "reodite_session=valid", "x-reodite-user": "u2", "content-type": "application/json" },
        body: JSON.stringify({ confirmation: "DELETE" }),
      }),
    );
    expect(wrongOwner.status).toBe(401);
    const invalid = await DELETE(
      new Request("http://localhost/api/account", {
        method: "DELETE",
        headers: { cookie: "reodite_session=valid", "x-reodite-user": "u1", "content-type": "application/json" },
        body: JSON.stringify({ confirmation: "delete" }),
      }),
    );
    expect(invalid.status).toBe(400);
    expect(mocks.deleteAccount).not.toHaveBeenCalled();
  });

  it("rate limits and deletes only the authenticated account, then clears its cookie", async () => {
    const limited = new Response(null, { status: 429 });
    mocks.rateLimit.mockReturnValueOnce(limited);
    const body = JSON.stringify({ confirmation: "DELETE" });
    const makeRequest = () =>
      new Request("http://localhost/api/account", {
        method: "DELETE",
        headers: { cookie: "reodite_session=valid", "x-reodite-user": "u1", "content-type": "application/json" },
        body,
      });
    expect(await DELETE(makeRequest())).toBe(limited);
    expect(mocks.deleteAccount).not.toHaveBeenCalled();

    const response = await DELETE(makeRequest());
    expect(response.status).toBe(204);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.hasAccountDeletionReceipt).toHaveBeenCalledWith("u1", "token-hash");
    expect(mocks.rateLimit).toHaveBeenCalledWith("delete-account:u1", { windowMs: 60_000, maxRequests: 3 });
    expect(mocks.deleteAccount).toHaveBeenCalledExactlyOnceWith("u1", "token-hash", new Date("2026-12-10T00:00:00Z"));
  });

  it("returns 404 for a missing account and hides deletion errors", async () => {
    mocks.deleteAccount.mockResolvedValueOnce("missing");
    const makeRequest = () =>
      new Request("http://localhost/api/account", {
        method: "DELETE",
        headers: { cookie: "reodite_session=valid", "x-reodite-user": "u1", "content-type": "application/json" },
        body: JSON.stringify({ confirmation: "DELETE" }),
      });
    expect((await DELETE(makeRequest())).status).toBe(404);
    mocks.deleteAccount.mockRejectedValueOnce(new Error("private cleanup detail"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await DELETE(makeRequest());
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("private cleanup detail");
    log.mockRestore();
  });

  it("clears the cookie on a matching deletion retry despite the rate limit", async () => {
    mocks.hasAccountDeletionReceipt.mockResolvedValueOnce(true);
    mocks.rateLimit.mockReturnValueOnce(new Response(null, { status: 429 }));
    const response = await DELETE(
      new Request("http://localhost/api/account", {
        method: "DELETE",
        headers: { cookie: "reodite_session=valid", "x-reodite-user": "u1", "content-type": "application/json" },
        body: JSON.stringify({ confirmation: "DELETE" }),
      }),
    );

    expect(response.status).toBe(204);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(mocks.rateLimit).toHaveBeenCalledOnce();
    expect(mocks.deleteAccount).not.toHaveBeenCalled();
  });

  it("returns success when the first deletion response was lost", async () => {
    mocks.hasAccountDeletionReceipt.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const makeRequest = () =>
      new Request("http://localhost/api/account", {
        method: "DELETE",
        headers: { cookie: "reodite_session=valid", "x-reodite-user": "u1", "content-type": "application/json" },
        body: JSON.stringify({ confirmation: "DELETE" }),
      });

    const firstResponse = await DELETE(makeRequest());
    expect(firstResponse.status).toBe(204);
    expect(mocks.deleteAccount).toHaveBeenCalledExactlyOnceWith("u1", "token-hash", new Date("2026-12-10T00:00:00Z"));

    const retryResponse = await DELETE(makeRequest());
    expect(retryResponse.status).toBe(204);
    expect(retryResponse.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(mocks.deleteAccount).toHaveBeenCalledOnce();
  });

  it("keeps missing accounts as 404 when no matching receipt exists", async () => {
    mocks.hasAccountDeletionReceipt.mockResolvedValueOnce(false);
    mocks.deleteAccount.mockResolvedValueOnce("missing");
    const response = await DELETE(
      new Request("http://localhost/api/account", {
        method: "DELETE",
        headers: { cookie: "reodite_session=valid", "x-reodite-user": "u1", "content-type": "application/json" },
        body: JSON.stringify({ confirmation: "DELETE" }),
      }),
    );

    expect(response.status).toBe(404);
    expect(response.headers.has("set-cookie")).toBe(false);
  });
});
afterEach(() => vi.unstubAllEnvs());

const request = (token?: string) =>
  new Request("http://localhost/api/account?userId=u2", {
    headers: token ? { cookie: `reodite_session=${token}`, "x-reodite-user": "u1" } : {},
  });

describe("GET /api/account", () => {
  it("requires authentication before reading account data", async () => {
    mocks.requireUser.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect((await GET(request())).status).toBe(401);
    mocks.requireUser.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect((await GET(request("guest"))).status).toBe(401);
    expect(mocks.getAccount).not.toHaveBeenCalled();
  });

  it("returns only the token owner's details with private cache protection", async () => {
    const details = {
      username: "ada",
      createdAt: "2025-09-01T12:00:00.000Z",
      profile: { preferred_name: "Ada" },
      tokensSpent: 250,
      tokenTrackingStartedAt: "2026-10-01T12:00:00.000Z",
      pulseQuestionsAnswered: 12,
    };
    mocks.getAccount.mockResolvedValue(details);
    const response = await GET(request("valid"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(details);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(mocks.getAccount).toHaveBeenCalledExactlyOnceWith("u1");
  });

  it("returns 404 for an account that no longer exists", async () => {
    mocks.getAccount.mockResolvedValue(null);
    expect((await GET(request("valid"))).status).toBe(404);
  });

  it("does not expose database errors", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getAccount.mockRejectedValue(new Error("private database connection"));
    const response = await GET(request("valid"));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("private database");
    log.mockRestore();
  });
});
