import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ connectDatabase: vi.fn(), find: vi.fn(), findOne: vi.fn() }));

vi.mock("@/src/server/db", () => ({ connectDatabase: mocks.connectDatabase }));
vi.mock("@/src/server/db/models", () => ({
  AnnouncementRecord: { find: mocks.find, findOne: mocks.findOne },
}));

const { getAnnouncement, getAnnouncements } = await import("./announcements");

function query(result: unknown) {
  const chain = {
    select: vi.fn(() => chain),
    sort: vi.fn(() => chain),
    lean: vi.fn().mockResolvedValue(result),
  };
  return chain;
}

beforeEach(() => {
  mocks.connectDatabase.mockReset().mockResolvedValue(undefined);
  mocks.find.mockReset();
  mocks.findOne.mockReset();
});

describe("published announcement reads", () => {
  it("projects public fields and orders published records", async () => {
    const records = [
      { slug: "newer", title: "Newer", date: "2026-10-13", summary: "Summary", author: "Team", content: "Body" },
    ];
    const chain = query(records);
    mocks.find.mockReturnValue(chain);

    await expect(getAnnouncements()).resolves.toEqual(records);
    expect(mocks.connectDatabase).toHaveBeenCalledOnce();
    expect(mocks.find).toHaveBeenCalledExactlyOnceWith({ status: "published" });
    expect(chain.select).toHaveBeenCalledExactlyOnceWith({
      _id: 0,
      slug: 1,
      title: 1,
      date: 1,
      summary: 1,
      author: 1,
      content: 1,
    });
    expect(chain.sort).toHaveBeenCalledExactlyOnceWith({ date: -1, slug: 1 });
  });

  it.each(["../secret", "..", "a/b", "Uppercase", "", "%2e%2e"])(
    "rejects noncanonical lookup %s before connecting",
    async (slug) => {
      await expect(getAnnouncement(slug)).resolves.toBeUndefined();
      expect(mocks.connectDatabase).not.toHaveBeenCalled();
      expect(mocks.findOne).not.toHaveBeenCalled();
    },
  );

  it("queries detail records by slug and published status", async () => {
    const record = {
      slug: "campus-update",
      title: "Update",
      date: "2026-10-13",
      summary: "Summary",
      author: "Team",
      content: "Body",
    };
    const chain = query(record);
    mocks.findOne.mockReturnValue(chain);

    await expect(getAnnouncement("campus-update")).resolves.toEqual(record);
    expect(mocks.findOne).toHaveBeenCalledExactlyOnceWith({ slug: "campus-update", status: "published" });
    expect(chain.select).toHaveBeenCalledOnce();
  });

  it("surfaces database failures instead of returning an empty feed", async () => {
    mocks.find.mockImplementation(() => {
      throw new Error("database unavailable");
    });
    await expect(getAnnouncements()).rejects.toThrow("database unavailable");
  });
});
