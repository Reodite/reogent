import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  hasAdminRole: vi.fn(),
  listPulseDrafts: vi.fn(),
  createPulseDraft: vi.fn(),
}));

vi.mock("@/src/server/auth", () => ({ requireUser: mocks.requireUser, hasAdminRole: mocks.hasAdminRole }));
vi.mock("@/src/server/pulse/admin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/src/server/pulse/admin")>()),
  listPulseDrafts: mocks.listPulseDrafts,
  createPulseDraft: mocks.createPulseDraft,
}));

const { GET, POST } = await import("./route");
const request = (method: string, body?: string) =>
  new Request("http://localhost/api/admin/pulse/drafts", {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body }),
  });

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ sub: "admin-1", username: "admin" });
  mocks.hasAdminRole.mockReset().mockResolvedValue(true);
  mocks.listPulseDrafts.mockReset().mockResolvedValue([{ id: "draft-1", revision: 0 }]);
  mocks.createPulseDraft.mockReset().mockResolvedValue({ id: "draft-1", revision: 0 });
});

describe("/api/admin/pulse/drafts", () => {
  it("requires a signed-in current admin for list and create", async () => {
    mocks.requireUser.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect((await GET(request("GET"))).status).toBe(401);
    mocks.hasAdminRole.mockResolvedValueOnce(false);
    expect((await POST(request("POST", "{}"))).status).toBe(403);
    expect(mocks.createPulseDraft).not.toHaveBeenCalled();
  });

  it("lists shared drafts and saves incomplete content as a revision-zero draft", async () => {
    expect(await (await GET(request("GET")).then((response) => response.json())).drafts).toEqual([
      { id: "draft-1", revision: 0 },
    ]);
    const response = await POST(request("POST", JSON.stringify({ title: " Week ", questions: [""] })));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ draft: { id: "draft-1", revision: 0 } });
    expect(mocks.createPulseDraft).toHaveBeenCalledWith({ title: "Week", questions: [""] });
  });

  it("rejects invalid draft shapes and oversized bodies", async () => {
    expect((await POST(request("POST", JSON.stringify({ questions: "no" })))).status).toBe(400);
    expect(
      (await POST(request("POST", JSON.stringify({ title: "x", questions: [], status: "published" })))).status,
    ).toBe(400);
    expect((await POST(request("POST", `{"pad":"${"x".repeat(128 * 1024)}"}`))).status).toBe(413);
    expect(mocks.createPulseDraft).not.toHaveBeenCalled();
  });
});
