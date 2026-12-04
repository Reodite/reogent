import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireUser: vi.fn(), hasAdminRole: vi.fn(), publishAnnouncement: vi.fn() }));

vi.mock("@/src/server/auth", () => ({ requireUser: mocks.requireUser, hasAdminRole: mocks.hasAdminRole }));
vi.mock("@/src/server/announcements/publishing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/server/announcements/publishing")>();
  return { ...actual, publishAnnouncement: mocks.publishAnnouncement };
});
const { POST } = await import("./route");

const request = (body = '{"revision":2}') =>
  new Request("http://localhost/api/admin/announcements/campus-update/publish", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ sub: "admin-1", username: "admin" });
  mocks.hasAdminRole.mockReset().mockResolvedValue(true);
  mocks.publishAnnouncement.mockReset().mockResolvedValue({ slug: "campus-update", status: "published" });
});

describe("POST /api/admin/announcements/[slug]/publish", () => {
  it("authorizes each transition and passes the route slug and revision", async () => {
    mocks.hasAdminRole.mockResolvedValueOnce(false);
    expect((await POST(request(), { params: Promise.resolve({ slug: "campus-update" }) })).status).toBe(403);
    expect(mocks.publishAnnouncement).not.toHaveBeenCalled();

    const response = await POST(request(), { params: Promise.resolve({ slug: "campus-update" }) });
    expect(response.status).toBe(200);
    expect(mocks.publishAnnouncement).toHaveBeenCalledExactlyOnceWith("campus-update", 2);
  });

  it("rejects missing and invalid revisions", async () => {
    expect((await POST(request("{}"), { params: Promise.resolve({ slug: "campus-update" }) })).status).toBe(400);
    expect(
      (await POST(request('{"revision":-1}'), { params: Promise.resolve({ slug: "campus-update" }) })).status,
    ).toBe(400);
    expect(mocks.publishAnnouncement).not.toHaveBeenCalled();
  });

  it("maps invalid transitions to conflict", async () => {
    const { AnnouncementError } = await import("@/src/server/announcements/publishing");
    mocks.publishAnnouncement.mockRejectedValueOnce(
      new AnnouncementError("conflict", "Cannot transition announcement"),
    );
    expect((await POST(request(), { params: Promise.resolve({ slug: "campus-update" }) })).status).toBe(409);
  });
});
