import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearAnnouncementRecoveryCopy,
  readAnnouncementRecoveryCopy,
  writeAnnouncementRecoveryCopy,
  type AnnouncementRecoveryFields,
} from "./announcement-recovery";

const fields: AnnouncementRecoveryFields = {
  slug: "campus-update",
  title: "A campus update",
  date: "2026-10-13",
  summary: "Summary",
  author: "Reodite",
  content: "## Details",
};

const storage = new Map<string, string>();
const localStorageMock = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};

afterEach(() => {
  storage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("announcement recovery copies", () => {
  it("scopes valid copies to the signed-in account and editor", () => {
    vi.stubGlobal("window", { localStorage: localStorageMock });
    const copy = writeAnnouncementRecoveryCopy("account-1", "campus-update", 3, fields);

    expect(copy).toMatchObject({ accountId: "account-1", editorKey: "campus-update", baseRevision: 3, fields });
    expect(readAnnouncementRecoveryCopy("account-1", "campus-update")).toEqual(copy);
    expect(readAnnouncementRecoveryCopy("account-2", "campus-update")).toBeNull();
    expect(readAnnouncementRecoveryCopy("account-1", "another-slug")).toBeNull();
  });

  it("rejects malformed and unsupported recovery data", () => {
    vi.stubGlobal("window", { localStorage: localStorageMock });
    storage.set(
      "reodite.admin.announcement-recovery.v1:account-1:campus-update",
      JSON.stringify({ version: 2, accountId: "account-1", editorKey: "campus-update" }),
    );
    expect(readAnnouncementRecoveryCopy("account-1", "campus-update")).toBeNull();

    storage.set("reodite.admin.announcement-recovery.v1:account-1:campus-update", "not-json");
    expect(readAnnouncementRecoveryCopy("account-1", "campus-update")).toBeNull();
  });

  it("clears only the exact copy submitted by a completed save", () => {
    vi.stubGlobal("window", { localStorage: localStorageMock });
    const submitted = writeAnnouncementRecoveryCopy("account-1", "campus-update", 3, fields);
    const newer = writeAnnouncementRecoveryCopy("account-1", "campus-update", 3, { ...fields, summary: "Newer" });

    expect(clearAnnouncementRecoveryCopy("account-1", "campus-update", submitted?.copyId)).toBe(false);
    expect(readAnnouncementRecoveryCopy("account-1", "campus-update")).toEqual(newer);
    expect(clearAnnouncementRecoveryCopy("account-1", "campus-update", newer?.copyId)).toBe(true);
    expect(readAnnouncementRecoveryCopy("account-1", "campus-update")).toBeNull();
  });

  it("keeps editing available when browser storage fails", () => {
    vi.stubGlobal("window", {
      get localStorage() {
        throw new Error("storage blocked");
      },
    });
    expect(writeAnnouncementRecoveryCopy("account-1", "new", null, fields)).toBeNull();
    expect(readAnnouncementRecoveryCopy("account-1", "new")).toBeNull();
    expect(clearAnnouncementRecoveryCopy("account-1", "new")).toBe(false);
  });
});
