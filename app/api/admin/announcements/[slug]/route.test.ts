import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireUser: vi.fn(), hasAdminRole: vi.fn(), updateAnnouncement: vi.fn() }));

vi.mock("@/src/server/auth", () => ({ requireUser: mocks.requireUser, hasAdminRole: mocks.hasAdminRole }));
vi.mock("@/src/server/announcements/publishing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/server/announcements/publishing")>();
  return { ...actual, updateAnnouncement: mocks.updateAnnouncement };
});
const { PATCH } = await import("./route");

const request = (body: string) =>
  new Request("http://localhost/api/admin/announcements/campus-update", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body,
  });

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ sub: "admin-1", username: "admin" });
  mocks.hasAdminRole.mockReset().mockResolvedValue(true);
  mocks.updateAnnouncement.mockReset().mockResolvedValue({ slug: "campus-update", summary: "Revised" });
});

describe("PATCH /api/admin/announcements/[slug]", () => {
  it("checks authorization before parsing or updating", async () => {
    mocks.requireUser.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect((await PATCH(request("invalid"), { params: Promise.resolve({ slug: "campus-update" }) })).status).toBe(401);
    mocks.hasAdminRole.mockResolvedValueOnce(false);
    expect((await PATCH(request("invalid"), { params: Promise.resolve({ slug: "campus-update" }) })).status).toBe(403);
    expect(mocks.updateAnnouncement).not.toHaveBeenCalled();
  });

  it("updates only validated patch fields for the route slug", async () => {
    const response = await PATCH(request(JSON.stringify({ summary: " Revised " })), {
      params: Promise.resolve({ slug: "campus-update" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.updateAnnouncement).toHaveBeenCalledWith("campus-update", { summary: "Revised" });
  });

  it("rejects empty patches and maps missing slugs", async () => {
    const empty = await PATCH(request("{}"), { params: Promise.resolve({ slug: "campus-update" }) });
    expect(empty.status).toBe(400);
    expect(mocks.updateAnnouncement).not.toHaveBeenCalled();

    const { AnnouncementError } = await import("@/src/server/announcements/publishing");
    mocks.updateAnnouncement.mockRejectedValueOnce(new AnnouncementError("not_found", "Announcement not found"));
    expect(
      (await PATCH(request('{"summary":"Revised"}'), { params: Promise.resolve({ slug: "missing" }) })).status,
    ).toBe(404);
  });
});
