import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  hasAdminRole: vi.fn(),
  updatePulseDraft: vi.fn(),
  deletePulseDraft: vi.fn(),
}));

vi.mock("@/src/server/auth", () => ({ requireUser: mocks.requireUser, hasAdminRole: mocks.hasAdminRole }));
vi.mock("@/src/server/pulse/admin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/src/server/pulse/admin")>()),
  updatePulseDraft: mocks.updatePulseDraft,
  deletePulseDraft: mocks.deletePulseDraft,
}));

const { DELETE, PATCH } = await import("./route");
const context = { params: Promise.resolve({ draftId: "draft-1" }) };
const request = (method: string, body: string) =>
  new Request("http://localhost/api/admin/pulse/drafts/draft-1", {
    method,
    headers: { "content-type": "application/json" },
    body,
  });

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ sub: "admin-1", username: "admin" });
  mocks.hasAdminRole.mockReset().mockResolvedValue(true);
  mocks.updatePulseDraft.mockReset().mockResolvedValue({ id: "draft-1", revision: 1 });
  mocks.deletePulseDraft.mockReset().mockResolvedValue({ id: "draft-1", revision: 1 });
});

describe("/api/admin/pulse/drafts/[draftId]", () => {
  it("authorizes and sends revision-checked normalized edits", async () => {
    const response = await PATCH(
      request("PATCH", JSON.stringify({ revision: 0, title: " Week ", questions: ["", "Second"] })),
      context,
    );
    expect(response.status).toBe(200);
    expect(mocks.updatePulseDraft).toHaveBeenCalledWith("draft-1", 0, { title: "Week", questions: ["", "Second"] });
  });

  it("rejects missing revisions and additional delete fields", async () => {
    expect((await PATCH(request("PATCH", JSON.stringify({ title: null, questions: [] })), context)).status).toBe(400);
    expect((await DELETE(request("DELETE", JSON.stringify({ revision: 0, status: "draft" })), context)).status).toBe(
      400,
    );
    expect(mocks.updatePulseDraft).not.toHaveBeenCalled();
    expect(mocks.deletePulseDraft).not.toHaveBeenCalled();
  });

  it("requires current admin role before parsing mutation bodies", async () => {
    mocks.requireUser.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect((await DELETE(request("DELETE", "invalid"), context)).status).toBe(401);
    mocks.hasAdminRole.mockResolvedValueOnce(false);
    expect((await PATCH(request("PATCH", "invalid"), context)).status).toBe(403);
  });
});
