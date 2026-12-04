import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  hasAdminRole: vi.fn(),
  createAnnouncement: vi.fn(),
}));

vi.mock("@/src/server/auth", () => ({ requireUser: mocks.requireUser, hasAdminRole: mocks.hasAdminRole }));
vi.mock("@/src/server/announcements/publishing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/server/announcements/publishing")>();
  return { ...actual, createAnnouncement: mocks.createAnnouncement };
});
const { POST } = await import("./route");

const validBody = {
  slug: "campus-update",
  title: "A campus update",
  date: "2026-10-13",
  summary: "A short description.",
  author: "Reodite team",
  content: "## Details",
};
const request = (body: string, contentType = "application/json") =>
  new Request("http://localhost/api/admin/announcements", {
    method: "POST",
    headers: { "content-type": contentType },
    body,
  });

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ sub: "admin-1", username: "admin" });
  mocks.hasAdminRole.mockReset().mockResolvedValue(true);
  mocks.createAnnouncement.mockReset().mockResolvedValue({ ...validBody, status: "draft" });
});

describe("POST /api/admin/announcements", () => {
  it("checks session and current admin role before parsing or writing", async () => {
    mocks.requireUser.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect((await POST(request("not-json"))).status).toBe(401);
    expect(mocks.hasAdminRole).not.toHaveBeenCalled();

    mocks.hasAdminRole.mockResolvedValueOnce(false);
    expect((await POST(request("not-json"))).status).toBe(403);
    expect(mocks.createAnnouncement).not.toHaveBeenCalled();
  });

  it("creates a draft with no-store response headers", async () => {
    const response = await POST(request(JSON.stringify(validBody)));
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ announcement: { ...validBody, status: "draft" } });
    expect(mocks.createAnnouncement).toHaveBeenCalledWith(validBody);
  });

  it("rejects invalid content types, malformed bodies, and oversized bodies before persistence", async () => {
    expect((await POST(request("{}", "text/plain"))).status).toBe(415);
    expect((await POST(request("{"))).status).toBe(400);
    expect((await POST(request(JSON.stringify({ ...validBody, status: "published" })))).status).toBe(400);
    const { MAX_ANNOUNCEMENT_REQUEST_BYTES } = await import("@/src/server/announcements/publishing");
    expect((await POST(request(`{"content":"${"x".repeat(MAX_ANNOUNCEMENT_REQUEST_BYTES)}"}`))).status).toBe(413);
    expect(mocks.createAnnouncement).not.toHaveBeenCalled();
  });

  it("maps duplicate conflicts and hides unexpected persistence errors", async () => {
    const { AnnouncementError } = await import("@/src/server/announcements/publishing");
    mocks.createAnnouncement.mockRejectedValueOnce(new AnnouncementError("conflict", "Duplicate slug", ["slug"]));
    const conflict = await POST(request(JSON.stringify(validBody)));
    expect(conflict.status).toBe(409);

    mocks.createAnnouncement.mockRejectedValueOnce(new Error("database details"));
    const failure = await POST(request(JSON.stringify(validBody)));
    expect(failure.status).toBe(500);
    expect(await failure.json()).toEqual({ error: "Internal server error" });
  });
});
