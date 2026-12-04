import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  hasAdminRole: vi.fn(),
  deletePulseRound: vi.fn(),
}));

vi.mock("@/src/server/auth", () => ({ requireUser: mocks.requireUser, hasAdminRole: mocks.hasAdminRole }));
vi.mock("@/src/server/pulse/admin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/src/server/pulse/admin")>()),
  deletePulseRound: mocks.deletePulseRound,
}));

const { DELETE } = await import("./route");
const context = (roundId: string) => ({ params: Promise.resolve({ roundId }) });
const request = (body: string) =>
  new Request("http://localhost/api/admin/pulse/rounds/7", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body,
  });

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ sub: "admin-1", username: "admin" });
  mocks.hasAdminRole.mockReset().mockResolvedValue(true);
  mocks.deletePulseRound.mockReset().mockResolvedValue({ id: 7, status: "unpublished", revision: 3 });
});

describe("DELETE /api/admin/pulse/rounds/[roundId]", () => {
  it("requires a current admin and passes the round revision", async () => {
    const response = await DELETE(request('{"revision":3}'), context("7"));
    expect(response.status).toBe(200);
    expect(mocks.deletePulseRound).toHaveBeenCalledWith(7, 3);
  });

  it("rejects noncanonical IDs and extra or missing revision fields", async () => {
    expect((await DELETE(request('{"revision":3}'), context("07"))).status).toBe(400);
    expect((await DELETE(request('{"revision":3}'), context("1e2"))).status).toBe(400);
    expect((await DELETE(request('{"revision":3,"status":"unpublished"}'), context("7"))).status).toBe(400);
    expect((await DELETE(request("{}"), context("7"))).status).toBe(400);
    expect(mocks.deletePulseRound).not.toHaveBeenCalled();
  });

  it("maps active-round deletion to a conflict", async () => {
    const { PulseAdminError } = await import("@/src/server/pulse/admin");
    mocks.deletePulseRound.mockRejectedValueOnce(new PulseAdminError("conflict", "Unpublish this round first"));
    const response = await DELETE(request('{"revision":3}'), context("7"));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Unpublish this round first" });
  });
});
