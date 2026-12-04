import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireUser: vi.fn(), hasAdminRole: vi.fn(), unpublishAnnouncement: vi.fn() }));

vi.mock("@/src/server/auth", () => ({ requireUser: mocks.requireUser, hasAdminRole: mocks.hasAdminRole }));
vi.mock("@/src/server/announcements/publishing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/server/announcements/publishing")>();
  return { ...actual, unpublishAnnouncement: mocks.unpublishAnnouncement };
});
const { POST } = await import("./route");

const request = (body = '{"revision":2}') =>
  new Request("http://localhost/api/admin/announcements/campus-update/unpublish", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ sub: "admin-1", username: "admin" });
  mocks.hasAdminRole.mockReset().mockResolvedValue(true);
  mocks.unpublishAnnouncement.mockReset().mockResolvedValue({ slug: "campus-update", status: "unpublished" });
});

describe("POST /api/admin/announcements/[slug]/unpublish", () => {
  it("authorizes each transition and passes the route slug and revision", async () => {
    mocks.requireUser.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect((await POST(request(), { params: Promise.resolve({ slug: "campus-update" }) })).status).toBe(401);
    const response = await POST(request(), { params: Promise.resolve({ slug: "campus-update" }) });
    expect(response.status).toBe(200);
    expect(mocks.unpublishAnnouncement).toHaveBeenCalledExactlyOnceWith("campus-update", 2);
  });

  it("rejects missing and invalid revisions", async () => {
    expect((await POST(request("{}"), { params: Promise.resolve({ slug: "campus-update" }) })).status).toBe(400);
    expect(
      (await POST(request('{"revision":-1}'), { params: Promise.resolve({ slug: "campus-update" }) })).status,
    ).toBe(400);
    expect(mocks.unpublishAnnouncement).not.toHaveBeenCalled();
  });

  it("maps missing slugs to not found", async () => {
    const { AnnouncementError } = await import("@/src/server/announcements/publishing");
    mocks.unpublishAnnouncement.mockRejectedValueOnce(new AnnouncementError("not_found", "Announcement not found"));
    expect((await POST(request(), { params: Promise.resolve({ slug: "missing" }) })).status).toBe(404);
  });
});
