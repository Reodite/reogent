import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  hasAdminRole: vi.fn(),
  publishPulseDraft: vi.fn(),
}));

vi.mock("@/src/server/auth", () => ({ requireUser: mocks.requireUser, hasAdminRole: mocks.hasAdminRole }));
vi.mock("@/src/server/pulse/admin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/src/server/pulse/admin")>()),
  publishPulseDraft: mocks.publishPulseDraft,
}));

const { POST } = await import("./route");
const context = { params: Promise.resolve({ draftId: "draft-1" }) };
const request = (body: string) =>
  new Request("http://localhost/api/admin/pulse/drafts/draft-1/publish", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ sub: "admin-1", username: "admin" });
  mocks.hasAdminRole.mockReset().mockResolvedValue(true);
  mocks.publishPulseDraft.mockReset().mockResolvedValue({
    roundId: 9,
    title: "Week 1",
    publishedAt: "2026-12-03T00:00:00.000Z",
  });
});

describe("POST /api/admin/pulse/drafts/[draftId]/publish", () => {
  it("publishes only the reviewed revision and returns the new active round", async () => {
    const response = await POST(request('{"revision":4}'), context);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      round: { id: 9, title: "Week 1", published_at: "2026-12-03T00:00:00.000Z" },
    });
    expect(mocks.publishPulseDraft).toHaveBeenCalledWith("draft-1", 4);
  });

  it("rejects invalid revisions and extra content before service calls", async () => {
    expect((await POST(request("{}"), context)).status).toBe(400);
    expect((await POST(request('{"revision":-1}'), context)).status).toBe(400);
    expect((await POST(request('{"revision":4,"questions":["client content"]}'), context)).status).toBe(400);
    expect(mocks.publishPulseDraft).not.toHaveBeenCalled();
  });

  it("returns conflict when the reviewed draft changed", async () => {
    const { PulseAdminError } = await import("@/src/server/pulse/admin");
    mocks.publishPulseDraft.mockRejectedValueOnce(new PulseAdminError("conflict", "Pulse draft changed"));
    const response = await POST(request('{"revision":4}'), context);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Pulse draft changed" });
  });
});
