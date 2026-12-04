import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireUser: vi.fn(), hasAdminRole: vi.fn(), transitionPulseRound: vi.fn() }));
vi.mock("@/src/server/auth", () => ({ requireUser: mocks.requireUser, hasAdminRole: mocks.hasAdminRole }));
vi.mock("@/src/server/pulse/admin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/src/server/pulse/admin")>()),
  transitionPulseRound: mocks.transitionPulseRound,
}));

const { POST } = await import("./route");
const context = { params: Promise.resolve({ roundId: "7" }) };
const request = (body: string) =>
  new Request("http://localhost/api/admin/pulse/rounds/7/republish", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ sub: "admin-1", username: "admin" });
  mocks.hasAdminRole.mockReset().mockResolvedValue(true);
  mocks.transitionPulseRound.mockReset().mockResolvedValue({ id: 7, status: "active", revision: 2 });
});

describe("POST /api/admin/pulse/rounds/[roundId]/republish", () => {
  it("passes the expected revision and republish action", async () => {
    const response = await POST(request('{"revision":1}'), context);
    expect(response.status).toBe(200);
    expect(mocks.transitionPulseRound).toHaveBeenCalledWith(7, 1, "republish");
  });

  it("rejects invalid revisions and noncanonical IDs", async () => {
    expect((await POST(request('{"revision":-1}'), context)).status).toBe(400);
    expect((await POST(request('{"revision":1}'), { params: Promise.resolve({ roundId: "07" }) })).status).toBe(400);
    expect(mocks.transitionPulseRound).not.toHaveBeenCalled();
  });
});
