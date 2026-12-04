import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  hasAdminRole: vi.fn(),
  updateAnnouncement: vi.fn(),
  deleteAnnouncement: vi.fn(),
}));

vi.mock("@/src/server/auth", () => ({ requireUser: mocks.requireUser, hasAdminRole: mocks.hasAdminRole }));
vi.mock("@/src/server/announcements/publishing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/server/announcements/publishing")>();
  return { ...actual, updateAnnouncement: mocks.updateAnnouncement, deleteAnnouncement: mocks.deleteAnnouncement };
});
const { DELETE, PATCH } = await import("./route");

const request = (body: string, method = "PATCH") =>
  new Request("http://localhost/api/admin/announcements/campus-update", {
    method,
    headers: { "content-type": "application/json" },
    body,
  });

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ sub: "admin-1", username: "admin" });
  mocks.hasAdminRole.mockReset().mockResolvedValue(true);
  mocks.updateAnnouncement.mockReset().mockResolvedValue({ slug: "campus-update", summary: "Revised" });
  mocks.deleteAnnouncement.mockReset().mockResolvedValue({ slug: "campus-update", status: "draft" });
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
    const response = await PATCH(request(JSON.stringify({ revision: 3, summary: " Revised " })), {
      params: Promise.resolve({ slug: "campus-update" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.updateAnnouncement).toHaveBeenCalledWith("campus-update", 3, { summary: "Revised" });
  });

  it("rejects invalid revisions and empty patches and maps missing slugs", async () => {
    const missingRevision = await PATCH(request(JSON.stringify({ summary: "Revised" })), {
      params: Promise.resolve({ slug: "campus-update" }),
    });
    expect(missingRevision.status).toBe(400);
    const empty = await PATCH(request(JSON.stringify({ revision: 0 })), {
      params: Promise.resolve({ slug: "campus-update" }),
    });
    expect(empty.status).toBe(400);
    expect(mocks.updateAnnouncement).not.toHaveBeenCalled();

    const { AnnouncementError } = await import("@/src/server/announcements/publishing");
    mocks.updateAnnouncement.mockRejectedValueOnce(new AnnouncementError("not_found", "Announcement not found"));
    expect(
      (await PATCH(request('{"revision":0,"summary":"Revised"}'), { params: Promise.resolve({ slug: "missing" }) }))
        .status,
    ).toBe(404);
  });
});

describe("DELETE /api/admin/announcements/[slug]", () => {
  it("authorizes before parsing and passes the expected revision", async () => {
    mocks.requireUser.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect(
      (await DELETE(request("invalid", "DELETE"), { params: Promise.resolve({ slug: "campus-update" }) })).status,
    ).toBe(401);
    mocks.hasAdminRole.mockResolvedValueOnce(false);
    expect(
      (await DELETE(request("invalid", "DELETE"), { params: Promise.resolve({ slug: "campus-update" }) })).status,
    ).toBe(403);

    const response = await DELETE(request('{"revision":4}', "DELETE"), {
      params: Promise.resolve({ slug: "campus-update" }),
    });
    expect(response.status).toBe(200);
    expect(mocks.deleteAnnouncement).toHaveBeenCalledExactlyOnceWith("campus-update", 4);
  });

  it("rejects a missing or invalid revision", async () => {
    expect((await DELETE(request("{}", "DELETE"), { params: Promise.resolve({ slug: "campus-update" }) })).status).toBe(
      400,
    );
    expect(
      (await DELETE(request('{"revision":-1}', "DELETE"), { params: Promise.resolve({ slug: "campus-update" }) }))
        .status,
    ).toBe(400);
    expect(mocks.deleteAnnouncement).not.toHaveBeenCalled();
  });

  it("maps stale or published deletion conflicts", async () => {
    const { AnnouncementError } = await import("@/src/server/announcements/publishing");
    mocks.deleteAnnouncement.mockRejectedValueOnce(new AnnouncementError("conflict", "Cannot delete published record"));
    const response = await DELETE(request('{"revision":2}', "DELETE"), {
      params: Promise.resolve({ slug: "campus-update" }),
    });
    expect(response.status).toBe(409);
    expect(mocks.deleteAnnouncement).toHaveBeenCalledExactlyOnceWith("campus-update", 2);
  });
});
