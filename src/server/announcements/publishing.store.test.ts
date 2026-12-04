import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AnnouncementError,
  deleteAnnouncement,
  listAnnouncements,
  publishAnnouncement,
  unpublishAnnouncement,
  updateAnnouncement,
} from "./publishing";

const mocks = vi.hoisted(() => ({
  connectDatabase: vi.fn(),
  find: vi.fn(),
  sort: vi.fn(),
  findOneAndUpdate: vi.fn(),
  findOneAndDelete: vi.fn(),
  exists: vi.fn(),
  findOne: vi.fn(),
}));

vi.mock("@/src/server/db", () => ({ connectDatabase: mocks.connectDatabase }));
vi.mock("@/src/server/db/models", () => ({
  AnnouncementRecord: {
    schema: {},
    find: mocks.find,
    findOneAndUpdate: mocks.findOneAndUpdate,
    findOneAndDelete: mocks.findOneAndDelete,
    exists: mocks.exists,
    findOne: mocks.findOne,
  },
}));

const document = {
  slug: "campus-update",
  title: "Campus update",
  date: "2026-10-13",
  summary: "Summary",
  author: "Reodite",
  content: "Body",
  status: "draft",
  revision: 2,
  createdAt: new Date("2026-10-01T00:00:00Z"),
  updatedAt: new Date("2026-10-02T00:00:00Z"),
  publishedAt: null,
};

beforeEach(() => {
  mocks.connectDatabase.mockReset().mockResolvedValue(undefined);
  mocks.sort.mockReset().mockReturnValue({ lean: async () => [document] });
  mocks.find.mockReset().mockReturnValue({ sort: mocks.sort });
  mocks.findOneAndUpdate.mockReset().mockReturnValue({ lean: async () => document });
  mocks.findOneAndDelete.mockReset().mockReturnValue({ lean: async () => document });
  mocks.exists.mockReset().mockResolvedValue({ _id: document.slug });
  mocks.findOne.mockReset().mockReturnValue({ select: () => ({ lean: async () => null }) });
});

describe("announcement admin reads", () => {
  it("returns admin fields and stable ordering for all statuses", async () => {
    await expect(listAnnouncements()).resolves.toMatchObject([{ slug: document.slug, revision: 2, content: "Body" }]);
    expect(mocks.find).toHaveBeenCalledExactlyOnceWith({});
    expect(mocks.sort).toHaveBeenCalledExactlyOnceWith({ date: -1, slug: 1 });
  });

  it.each(["draft", "published", "unpublished"] as const)("passes the %s status filter", async (status) => {
    await listAnnouncements(status);
    expect(mocks.find).toHaveBeenCalledExactlyOnceWith({ status });
  });

  it("rejects invalid filters before connecting", async () => {
    await expect(listAnnouncements("archived" as never)).rejects.toBeInstanceOf(AnnouncementError);
    expect(mocks.connectDatabase).not.toHaveBeenCalled();
    expect(mocks.find).not.toHaveBeenCalled();
  });
});

describe("announcement revision writes", () => {
  it("increments revision only when the expected revision matches", async () => {
    await updateAnnouncement("campus-update", 2, { summary: "Updated" });
    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { slug: "campus-update", revision: 2 },
      { $set: { summary: "Updated", revision: 3, updatedAt: expect.any(Date) } },
      { returnDocument: "after", runValidators: true },
    );
  });

  it("matches legacy records without a revision only at logical revision zero", async () => {
    await updateAnnouncement("campus-update", 0, { summary: "Updated" });
    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { slug: "campus-update", $or: [{ revision: 0 }, { revision: { $exists: false } }] },
      { $set: { summary: "Updated", revision: 1, updatedAt: expect.any(Date) } },
      { returnDocument: "after", runValidators: true },
    );
  });

  it("distinguishes stale updates from missing records", async () => {
    mocks.findOneAndUpdate
      .mockReturnValueOnce({ lean: async () => null })
      .mockReturnValueOnce({ lean: async () => null });
    await expect(updateAnnouncement("campus-update", 1, { summary: "Stale" })).rejects.toMatchObject({
      code: "conflict",
    });

    mocks.exists.mockResolvedValueOnce(null);
    await expect(updateAnnouncement("missing", 1, { summary: "Edit" })).rejects.toMatchObject({ code: "not_found" });
  });

  it("rejects deletion unless current status is draft or unpublished and revision matches", async () => {
    await deleteAnnouncement("campus-update", 2);
    expect(mocks.findOneAndDelete).toHaveBeenCalledWith({
      slug: "campus-update",
      status: { $in: ["draft", "unpublished"] },
      revision: 2,
    });

    mocks.findOneAndDelete.mockReturnValueOnce({ lean: async () => null });
    mocks.findOne.mockReturnValueOnce({ select: () => ({ lean: async () => ({ status: "published", revision: 2 }) }) });
    await expect(deleteAnnouncement("campus-update", 2)).rejects.toMatchObject({ code: "conflict" });
  });

  it("uses revision predicates and increments revision on publish and unpublish", async () => {
    await publishAnnouncement("campus-update", 2);
    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { slug: "campus-update", status: { $in: ["draft", "unpublished"] }, revision: 2 },
      { $set: { status: "published", publishedAt: expect.any(Date), updatedAt: expect.any(Date), revision: 3 } },
      { returnDocument: "after", runValidators: true },
    );

    await unpublishAnnouncement("campus-update", 3);
    expect(mocks.findOneAndUpdate).toHaveBeenLastCalledWith(
      { slug: "campus-update", status: { $in: ["published"] }, revision: 3 },
      { $set: { status: "unpublished", updatedAt: expect.any(Date), revision: 4 } },
      { returnDocument: "after", runValidators: true },
    );
  });
});
