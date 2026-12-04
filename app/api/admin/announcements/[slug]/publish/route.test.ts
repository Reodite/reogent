import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireUser: vi.fn(), hasAdminRole: vi.fn(), publishAnnouncement: vi.fn() }));

vi.mock("@/src/server/auth", () => ({ requireUser: mocks.requireUser, hasAdminRole: mocks.hasAdminRole }));
vi.mock("@/src/server/announcements/publishing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/server/announcements/publishing")>();
  return { ...actual, publishAnnouncement: mocks.publishAnnouncement };
});
const { POST } = await import("./route");

const request = () => new Request("http://localhost/api/admin/announcements/campus-update/publish", { method: "POST" });

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ sub: "admin-1", username: "admin" });
  mocks.hasAdminRole.mockReset().mockResolvedValue(true);
  mocks.publishAnnouncement.mockReset().mockResolvedValue({ slug: "campus-update", status: "published" });
});

describe("POST /api/admin/announcements/[slug]/publish", () => {
  it("authorizes each transition and passes only the route slug", async () => {
    mocks.hasAdminRole.mockResolvedValueOnce(false);
    expect((await POST(request(), { params: Promise.resolve({ slug: "campus-update" }) })).status).toBe(403);
    expect(mocks.publishAnnouncement).not.toHaveBeenCalled();

    const response = await POST(request(), { params: Promise.resolve({ slug: "campus-update" }) });
    expect(response.status).toBe(200);
    expect(mocks.publishAnnouncement).toHaveBeenCalledExactlyOnceWith("campus-update");
  });

  it("maps invalid transitions to conflict", async () => {
    const { AnnouncementError } = await import("@/src/server/announcements/publishing");
    mocks.publishAnnouncement.mockRejectedValueOnce(
      new AnnouncementError("conflict", "Cannot transition announcement"),
    );
    expect((await POST(request(), { params: Promise.resolve({ slug: "campus-update" }) })).status).toBe(409);
  });
});
