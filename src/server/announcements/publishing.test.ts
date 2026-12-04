import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AnnouncementError,
  listAnnouncements,
  MAX_ANNOUNCEMENT_CONTENT_BYTES,
  MAX_ANNOUNCEMENT_REQUEST_BYTES,
  validateAnnouncementCreate,
  validateAnnouncementPatch,
} from "./publishing";

const mocks = vi.hoisted(() => ({ connectDatabase: vi.fn(), find: vi.fn() }));
vi.mock("@/src/server/db", () => ({ connectDatabase: mocks.connectDatabase }));
vi.mock("@/src/server/db/models", () => ({ AnnouncementRecord: { schema: {}, find: mocks.find } }));

const announcement = {
  slug: "campus-update",
  title: "A campus update",
  date: "2026-10-13",
  summary: "A short description.",
  author: "Reodite team",
  content: "## Details",
};

function expectValidationError(action: () => unknown, field: string) {
  try {
    action();
    throw new Error("Expected validation to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(AnnouncementError);
    expect(error).toMatchObject({ code: "validation", fields: expect.arrayContaining([field]) });
  }
}

beforeEach(() => {
  mocks.connectDatabase.mockReset().mockResolvedValue(undefined);
  mocks.find.mockReset().mockReturnValue({
    sort: () => ({
      lean: async () => [
        {
          ...announcement,
          status: "draft",
          revision: 2,
          createdAt: new Date("2026-10-01T00:00:00Z"),
          updatedAt: new Date("2026-10-02T00:00:00Z"),
          publishedAt: null,
        },
      ],
    }),
  });
});

describe("announcement validation", () => {
  it("requires all create fields and normalizes without mutating input", () => {
    const input = { ...announcement, title: " A campus update ", content: "  ## Details  " };
    expect(validateAnnouncementCreate(input)).toEqual({
      ...announcement,
      title: "A campus update",
      content: "## Details",
    });
    expect(input.title).toBe(" A campus update ");
    expect(input.content).toBe("  ## Details  ");
    expectValidationError(() => validateAnnouncementCreate({ title: announcement.title }), "slug is required");
  });

  it("rejects unknown, server-owned, and mutable slug fields", () => {
    expectValidationError(
      () => validateAnnouncementCreate({ ...announcement, status: "published" }),
      "status is not allowed",
    );
    expectValidationError(() => validateAnnouncementPatch({ slug: "new-slug" }), "slug is not allowed");
    expectValidationError(() => validateAnnouncementPatch({ actorId: "admin-1" }), "actorId is not allowed");
  });

  it.each(["Uppercase", "two--hyphens", "-leading", "trailing-", "with space"])(
    "rejects non-canonical slug %s",
    (slug) =>
      expectValidationError(
        () => validateAnnouncementCreate({ ...announcement, slug }),
        "slug must be lowercase letters, numbers, and hyphens",
      ),
  );

  it.each(["2026-02-30", "2026-2-03", "2026-13-01"])("rejects invalid calendar date %s", (date) => {
    expectValidationError(
      () => validateAnnouncementCreate({ ...announcement, date }),
      "date must be a valid YYYY-MM-DD calendar date",
    );
  });

  it("checks raw UTF-8 content bytes at the exact boundary", () => {
    expect(MAX_ANNOUNCEMENT_REQUEST_BYTES).toBe(64 * 1024);
    expect(
      validateAnnouncementCreate({ ...announcement, content: "é".repeat(MAX_ANNOUNCEMENT_CONTENT_BYTES / 2) }).content,
    ).toHaveLength(MAX_ANNOUNCEMENT_CONTENT_BYTES / 2);
    expectValidationError(
      () =>
        validateAnnouncementCreate({ ...announcement, content: ` ${"é".repeat(MAX_ANNOUNCEMENT_CONTENT_BYTES / 2)}` }),
      `content must not exceed ${MAX_ANNOUNCEMENT_CONTENT_BYTES} UTF-8 bytes`,
    );
  });

  it("accepts only non-empty editable patches", () => {
    expect(validateAnnouncementPatch({ summary: " Revised " })).toEqual({ summary: "Revised" });
    expectValidationError(() => validateAnnouncementPatch({}), "At least one editable field is required");
    expectValidationError(() => validateAnnouncementPatch({ summary: "  " }), "summary must be a non-empty string");
  });
});

describe("listAnnouncements", () => {
  it("lists all statuses with a stable date and slug order", async () => {
    const result = await listAnnouncements();
    expect(mocks.find).toHaveBeenCalledExactlyOnceWith({});
    expect(result[0]).toMatchObject({ slug: announcement.slug, status: "draft", revision: 2 });
  });

  it.each(["draft", "published", "unpublished"] as const)("filters %s records", async (status) => {
    await listAnnouncements(status);
    expect(mocks.find).toHaveBeenCalledExactlyOnceWith({ status });
  });

  it("rejects unsupported filters before connecting to MongoDB", async () => {
    await expect(listAnnouncements("archived" as never)).rejects.toMatchObject({
      code: "validation",
      fields: ["status"],
    });
    expect(mocks.connectDatabase).not.toHaveBeenCalled();
    expect(mocks.find).not.toHaveBeenCalled();
  });

  it.each([
    ["all", true],
    ["draft", true],
    ["published", true],
    ["unpublished", true],
    ["archived", false],
    ["", false],
  ])("classifies announcement status filter %j", async (value, expected) => {
    const { isAnnouncementStatusFilter } = await import("./publishing");
    expect(isAnnouncementStatusFilter(value)).toBe(expected);
  });
});
