import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireUser: vi.fn(), hasAdminRole: vi.fn(), listPulseRounds: vi.fn() }));
vi.mock("@/src/server/auth", () => ({ requireUser: mocks.requireUser, hasAdminRole: mocks.hasAdminRole }));
vi.mock("@/src/server/pulse/admin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/src/server/pulse/admin")>()),
  listPulseRounds: mocks.listPulseRounds,
}));

const { GET } = await import("./route");

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ sub: "admin-1", username: "admin" });
  mocks.hasAdminRole.mockReset().mockResolvedValue(true);
  mocks.listPulseRounds.mockReset().mockResolvedValue([{ id: 7, status: "active", revision: 0 }]);
});

describe("GET /api/admin/pulse/rounds", () => {
  it("lists all round states for current admins only", async () => {
    mocks.hasAdminRole.mockResolvedValueOnce(false);
    expect((await GET(new Request("http://localhost/api/admin/pulse/rounds"))).status).toBe(403);
    const response = await GET(new Request("http://localhost/api/admin/pulse/rounds"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ rounds: [{ id: 7, status: "active", revision: 0 }] });
    expect(mocks.listPulseRounds).toHaveBeenCalledOnce();
  });
});
