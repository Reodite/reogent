import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireUser: vi.fn(), hasAdminRole: vi.fn() }));

vi.mock("@/src/server/auth", () => ({ requireUser: mocks.requireUser, hasAdminRole: mocks.hasAdminRole }));
const { GET } = await import("./route");

const request = () =>
  new Request("http://localhost/api/auth/admin-access", {
    headers: { cookie: "reodite_session=token", "x-reodite-user": "user-1" },
  });

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ sub: "user-1", username: "alice" });
  mocks.hasAdminRole.mockReset().mockResolvedValue(false);
});

describe("GET /api/auth/admin-access", () => {
  it("returns the current database role result without caching", async () => {
    mocks.hasAdminRole.mockResolvedValueOnce(true);
    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ isAdmin: true });
    expect(mocks.hasAdminRole).toHaveBeenCalledExactlyOnceWith("user-1");
  });

  it("returns false for non-admin users", async () => {
    const response = await GET(request());
    await expect(response.json()).resolves.toEqual({ isAdmin: false });
  });

  it("returns the auth failure without looking up a role", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "Not signed in" }), { status: 401 });
    mocks.requireUser.mockResolvedValueOnce(unauthorized);

    expect(await GET(request())).toBe(unauthorized);
    expect(mocks.hasAdminRole).not.toHaveBeenCalled();
  });

  it("does not turn a failed role lookup into admin access", async () => {
    mocks.hasAdminRole.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(GET(request())).rejects.toThrow("database unavailable");
  });
});
