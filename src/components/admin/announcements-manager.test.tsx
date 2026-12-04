// @vitest-environment happy-dom
import { writeAnnouncementRecoveryCopy } from "@/src/lib/announcement-recovery";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnnouncementsManager } from "./announcements-manager";

const auth = vi.hoisted(() => ({
  userId: "admin-1",
  getUserId: vi.fn(async () => "admin-1"),
  refresh: vi.fn(),
}));
vi.mock("@/src/components/auth/app-auth", () => ({
  useAppAuth: () => ({ user: { userId: auth.userId }, getUserId: auth.getUserId, refresh: auth.refresh }),
}));
vi.mock("next/link", async () => {
  const React = await import("react");
  return {
    default: ({ href, children, ...props }: React.ComponentProps<"a">) =>
      React.createElement("a", { href, ...props }, children),
  };
});

type ServerRecord = {
  slug: string;
  title: string;
  date: string;
  summary: string;
  author: string;
  content: string;
  status: "draft" | "published" | "unpublished";
  revision: number;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
};

const record = (overrides: Partial<ServerRecord> = {}): ServerRecord => ({
  slug: "campus-update",
  title: "A campus update",
  date: "2026-10-13",
  summary: "Initial summary",
  author: "Reodite team",
  content: "## Details",
  status: "draft",
  revision: 0,
  createdAt: "2026-10-13T00:00:00.000Z",
  updatedAt: "2026-10-13T00:00:00.000Z",
  publishedAt: null,
  ...overrides,
});

let serverRecords: ServerRecord[] = [];
let fetchMock: ReturnType<typeof vi.fn>;
const storage = new Map<string, string>();
const localStorageMock: Storage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => void storage.set(key, String(value)),
  removeItem: (key) => void storage.delete(key),
  clear: () => void storage.clear(),
  key: (index) => Array.from(storage.keys())[index] ?? null,
  get length() {
    return storage.size;
  },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "cache-control": "no-store" } });
}

beforeEach(() => {
  Object.defineProperty(window, "localStorage", { value: localStorageMock, configurable: true });
  storage.clear();
  auth.userId = "admin-1";
  auth.getUserId.mockReset().mockResolvedValue("admin-1");
  auth.refresh.mockReset();
  serverRecords = [];
  fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    if (url.startsWith("/api/admin/announcements") && method === "GET") {
      const status = new URL(url, "http://localhost").searchParams.get("status");
      const announcements = status ? serverRecords.filter((item) => item.status === status) : serverRecords;
      return jsonResponse({ announcements });
    }
    if (url === "/api/admin/announcements" && method === "POST") {
      const body = JSON.parse(String(init.body));
      const created = record({ ...body, revision: 0 });
      serverRecords = [created, ...serverRecords];
      return jsonResponse({ announcement: created }, 201);
    }
    const match = url.match(/^\/api\/admin\/announcements\/([^/]+)(?:\/(publish|unpublish))?$/);
    if (!match) return jsonResponse({ error: "Not found" }, 404);
    const slug = decodeURIComponent(match[1]);
    const action = match[2];
    const index = serverRecords.findIndex((item) => item.slug === slug);
    if (index < 0) return jsonResponse({ error: "Announcement not found" }, 404);
    const current = serverRecords[index];
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (method === "PATCH") {
      if (body.revision !== current.revision) return jsonResponse({ error: "stale" }, 409);
      const saved = record({ ...current, ...body, revision: current.revision + 1 });
      serverRecords[index] = saved;
      return jsonResponse({ announcement: saved });
    }
    if (method === "POST" && action) {
      const status = action === "publish" ? "published" : "unpublished";
      const updated = record({ ...current, status, revision: current.revision + 1 });
      serverRecords[index] = updated;
      return jsonResponse({ announcement: updated });
    }
    if (method === "DELETE") {
      if (current.status === "published" || body.revision !== current.revision) {
        return jsonResponse({ error: "conflict" }, 409);
      }
      serverRecords = serverRecords.filter((item) => item.slug !== slug);
      return jsonResponse({ announcement: current });
    }
    return jsonResponse({ error: "Unsupported method" }, 405);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  storage.clear();
  vi.unstubAllGlobals();
});

describe("AnnouncementsManager", () => {
  it("lists and filters records by server status", async () => {
    serverRecords = [
      record(),
      record({ slug: "published-update", title: "An older published update", status: "published" }),
    ];
    const view = render(<AnnouncementsManager />);

    expect(await view.findByRole("button", { name: /A campus update/ })).toBeTruthy();
    fireEvent.change(view.getByLabelText("Filter by status"), { target: { value: "published" } });
    expect(await view.findByRole("button", { name: /published-update/ })).toBeTruthy();
    await waitFor(() => expect(view.queryByRole("button", { name: /A campus update/ })).toBeNull());
  });

  it("shows an empty state with a create action", async () => {
    const view = render(<AnnouncementsManager />);
    expect(await view.findByRole("heading", { name: "No announcements in this view" })).toBeTruthy();
    expect(view.getByRole("button", { name: "Create announcement" })).toBeTruthy();
  });

  it("offers retry after a list request fails", async () => {
    fetchMock.mockImplementationOnce(async () => jsonResponse({ error: "unavailable" }, 500));
    const view = render(<AnnouncementsManager />);
    expect(await view.findByRole("alert")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    expect(await view.findByRole("heading", { name: "No announcements in this view" })).toBeTruthy();
  });

  it("creates an announcement draft through the admin API", async () => {
    const view = render(<AnnouncementsManager />);
    fireEvent.click(await view.findByRole("button", { name: "New announcement" }));
    fireEvent.change(view.getByLabelText("Title"), { target: { value: "New campus update" } });
    fireEvent.change(view.getByLabelText("Date"), { target: { value: "2026-12-05" } });
    fireEvent.change(view.getByLabelText("Slug"), { target: { value: "new-campus-update" } });
    fireEvent.change(view.getByLabelText("Summary"), { target: { value: "A new summary" } });
    fireEvent.change(view.getByLabelText("Author"), { target: { value: "Reodite team" } });
    fireEvent.change(view.getByLabelText("Markdown content"), { target: { value: "## New details" } });
    fireEvent.click(view.getByRole("button", { name: "Save draft" }));

    await view.findByText("Announcement draft created.");
    const createCall = fetchMock.mock.calls.find(
      ([url, init]) => String(url) === "/api/admin/announcements" && init?.method === "POST",
    );
    expect(new Headers(createCall?.[1]?.headers).get("X-Reodite-User")).toBe("admin-1");
    expect(JSON.parse(String(createCall?.[1]?.body))).toEqual({
      slug: "new-campus-update",
      title: "New campus update",
      date: "2026-12-05",
      summary: "A new summary",
      author: "Reodite team",
      content: "## New details",
    });
  });

  it("preserves validation input and associates API errors with the affected field", async () => {
    const fetchServer = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (String(input) === "/api/admin/announcements" && init.method === "POST") {
        return jsonResponse({ error: "Duplicate slug", fields: ["slug already exists"] }, 409);
      }
      return fetchServer ? fetchServer(input, init) : jsonResponse({ announcements: serverRecords });
    });
    const view = render(<AnnouncementsManager />);
    fireEvent.click(await view.findByRole("button", { name: "New announcement" }));
    fireEvent.change(view.getByLabelText("Title"), { target: { value: "Taken title" } });
    fireEvent.change(view.getByLabelText("Date"), { target: { value: "2026-12-05" } });
    fireEvent.change(view.getByLabelText("Slug"), { target: { value: "taken-slug" } });
    fireEvent.change(view.getByLabelText("Summary"), { target: { value: "Summary" } });
    fireEvent.change(view.getByLabelText("Author"), { target: { value: "Reodite team" } });
    fireEvent.change(view.getByLabelText("Markdown content"), { target: { value: "Body" } });
    fireEvent.click(view.getByRole("button", { name: "Save draft" }));

    const slug = view.getByLabelText("Slug");
    await view.findByText("Duplicate slug");
    expect(slug.getAttribute("aria-invalid")).toBe("true");
    expect(slug.getAttribute("aria-describedby")).toBe("announcement-slug-error");
    expect((slug as HTMLInputElement).value).toBe("taken-slug");
  });

  it("saves edits with a revision precondition and excludes the immutable slug", async () => {
    serverRecords = [record({ revision: 4 })];
    const view = render(<AnnouncementsManager />);
    fireEvent.click(await view.findByRole("button", { name: /A campus update/ }));
    fireEvent.change(view.getByLabelText("Summary"), { target: { value: "Locally edited" } });
    fireEvent.click(view.getByRole("button", { name: "Save draft" }));

    await view.findByText("Announcement changes saved.");
    const patchCall = fetchMock.mock.calls.find(
      ([url, init]) => String(url).endsWith("/campus-update") && init?.method === "PATCH",
    );
    expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({
      title: "A campus update",
      date: "2026-10-13",
      summary: "Locally edited",
      author: "Reodite team",
      content: "## Details",
      revision: 4,
    });
  });

  it("requires a deliberate server-version reload after a stale edit", async () => {
    serverRecords = [record({ revision: 2 })];
    const view = render(<AnnouncementsManager />);
    fireEvent.click(await view.findByRole("button", { name: /A campus update/ }));
    fireEvent.change(view.getByLabelText("Summary"), { target: { value: "Local version" } });
    serverRecords[0] = record({ revision: 3, summary: "Server version" });
    fireEvent.click(view.getByRole("button", { name: "Save draft" }));

    await view.findByRole("button", { name: "Load latest server version" });
    expect((view.getByLabelText("Summary") as HTMLTextAreaElement).value).toBe("Local version");
    expect((view.getByRole("button", { name: "Save draft" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(view.getByRole("button", { name: "Load latest server version" }));
    expect((view.getByLabelText("Summary") as HTMLTextAreaElement).value).toBe("Server version");
    expect((view.getByRole("button", { name: "Save draft" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps newer typing and a recovery copy when a save completes", async () => {
    serverRecords = [record({ revision: 4 })];
    let resolvePatch: ((response: Response) => void) | undefined;
    const fetchServer = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (String(input).endsWith("/campus-update") && init.method === "PATCH") {
        return new Promise<Response>((resolve) => {
          resolvePatch = resolve;
        });
      }
      return fetchServer ? fetchServer(input, init) : jsonResponse({ announcements: serverRecords });
    });
    const view = render(<AnnouncementsManager />);
    fireEvent.click(await view.findByRole("button", { name: /A campus update/ }));
    const summary = view.getByLabelText("Summary") as HTMLTextAreaElement;
    fireEvent.change(summary, { target: { value: "Submitted value" } });
    fireEvent.click(view.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(resolvePatch).toBeTypeOf("function"));
    fireEvent.change(summary, { target: { value: "Typed while saving" } });
    resolvePatch?.(jsonResponse({ announcement: record({ revision: 5, summary: "Submitted value" }) }));

    await waitFor(() =>
      expect((view.getByLabelText("Summary") as HTMLTextAreaElement).value).toBe("Typed while saving"),
    );
    await view.findByText("Announcement changes saved.");
    expect((view.getByRole("button", { name: "Save draft" }) as HTMLButtonElement).disabled).toBe(false);
    expect(
      window.localStorage.getItem("reodite.admin.announcement-recovery.v1:admin-1:announcement%3Acampus-update"),
    ).not.toBeNull();
  });

  it("moves newer create-form edits to the saved announcement recovery key", async () => {
    let resolveCreate: ((response: Response) => void) | undefined;
    const fetchServer = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (String(input) === "/api/admin/announcements" && init.method === "POST") {
        return new Promise<Response>((resolve) => {
          resolveCreate = resolve;
        });
      }
      return fetchServer ? fetchServer(input, init) : jsonResponse({ announcements: serverRecords });
    });
    const view = render(<AnnouncementsManager />);
    fireEvent.click(await view.findByRole("button", { name: "New announcement" }));
    fireEvent.change(view.getByLabelText("Title"), { target: { value: "Create race" } });
    fireEvent.change(view.getByLabelText("Date"), { target: { value: "2026-12-05" } });
    fireEvent.change(view.getByLabelText("Slug"), { target: { value: "create-race" } });
    fireEvent.change(view.getByLabelText("Summary"), { target: { value: "Submitted" } });
    fireEvent.change(view.getByLabelText("Author"), { target: { value: "Reodite team" } });
    fireEvent.change(view.getByLabelText("Markdown content"), { target: { value: "Body" } });
    fireEvent.click(view.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(resolveCreate).toBeTypeOf("function"));
    fireEvent.change(view.getByLabelText("Summary"), { target: { value: "Typed while creating" } });
    resolveCreate?.(
      jsonResponse({ announcement: record({ slug: "create-race", title: "Create race", summary: "Submitted" }) }, 201),
    );

    await view.findByText("Announcement draft created.");
    expect((view.getByLabelText("Summary") as HTMLTextAreaElement).value).toBe("Typed while creating");
    expect(storage.has("reodite.admin.announcement-recovery.v1:admin-1:announcement%3Acreate-race")).toBe(true);
    expect(storage.has("reodite.admin.announcement-recovery.v1:admin-1:new-announcement")).toBe(false);
  });

  it("restores matching local edits once without prompting and confirms discarding unsaved edits", async () => {
    serverRecords = [record({ revision: 3 })];
    writeAnnouncementRecoveryCopy("admin-1", "announcement:campus-update", 3, {
      ...record(),
      summary: "Recovered summary",
    });
    const view = render(<AnnouncementsManager />);
    fireEvent.click(await view.findByRole("button", { name: /A campus update/ }));
    expect((view.getByLabelText("Summary") as HTMLTextAreaElement).value).toBe("Recovered summary");
    expect(view.queryByText(/Local edits are available/)).toBeNull();
    expect(view.queryByRole("button", { name: "Restore local edits" })).toBeNull();
    expect(view.getByText("Unsaved changes")).toBeTruthy();
    expect(storage.has("reodite.admin.announcement-recovery.v1:admin-1:announcement%3Acampus-update")).toBe(false);

    fireEvent.click(view.getByRole("button", { name: "Back to announcement list" }));
    const dialog = view.getByRole("dialog", { name: "Discard unsaved changes?" });
    expect(dialog).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    expect(view.getByLabelText("Summary")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Back to announcement list" }));
    fireEvent.click(view.getByRole("button", { name: "Discard changes" }));
    expect(view.getByRole("button", { name: "New announcement" })).toBeTruthy();
    expect(storage.get("reodite.admin.announcement-recovery.v1:admin-1:announcement%3Acampus-update")).toBeUndefined();
  });

  it("saves automatically restored values against the loaded server revision", async () => {
    serverRecords = [record({ revision: 6 })];
    writeAnnouncementRecoveryCopy("admin-1", "announcement:campus-update", 6, {
      ...record(),
      summary: "Recovered summary",
    });
    const view = render(<AnnouncementsManager />);
    fireEvent.click(await view.findByRole("button", { name: /A campus update/ }));
    fireEvent.click(view.getByRole("button", { name: "Save draft" }));

    await view.findByText("Announcement changes saved.");
    const patchCall = fetchMock.mock.calls.find(
      ([url, init]) => String(url).endsWith("/campus-update") && init?.method === "PATCH",
    );
    expect(JSON.parse(String(patchCall?.[1]?.body))).toMatchObject({
      summary: "Recovered summary",
      revision: 6,
    });
  });

  it("keeps server fields when the recovery copy belongs to an older revision", async () => {
    serverRecords = [record({ revision: 4, summary: "Current server summary" })];
    writeAnnouncementRecoveryCopy("admin-1", "announcement:campus-update", 3, {
      ...record(),
      summary: "Stale local summary",
    });
    const view = render(<AnnouncementsManager />);
    fireEvent.click(await view.findByRole("button", { name: /A campus update/ }));

    expect((view.getByLabelText("Summary") as HTMLTextAreaElement).value).toBe("Current server summary");
    expect(storage.has("reodite.admin.announcement-recovery.v1:admin-1:announcement%3Acampus-update")).toBe(false);
  });

  it("does not restore the same local copy again after reopening an announcement", async () => {
    serverRecords = [record({ revision: 3 })];
    writeAnnouncementRecoveryCopy("admin-1", "announcement:campus-update", 3, {
      ...record(),
      summary: "Recovered once",
    });
    const view = render(<AnnouncementsManager />);
    fireEvent.click(await view.findByRole("button", { name: /A campus update/ }));
    expect((view.getByLabelText("Summary") as HTMLTextAreaElement).value).toBe("Recovered once");
    fireEvent.click(view.getByRole("button", { name: "Back to announcement list" }));
    fireEvent.click(view.getByRole("button", { name: "Discard changes" }));
    fireEvent.click(view.getByRole("button", { name: /A campus update/ }));

    expect((view.getByLabelText("Summary") as HTMLTextAreaElement).value).toBe("Initial summary");
  });

  it("keeps the editor usable when browser storage is unavailable", async () => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("storage blocked");
      },
    });
    const view = render(<AnnouncementsManager />);
    fireEvent.click(await view.findByRole("button", { name: "New announcement" }));
    fireEvent.change(view.getByLabelText("Title"), { target: { value: "Still editable" } });

    await view.findByText("Could not save local recovery in this browser. Your edits remain here.");
    expect((view.getByLabelText("Title") as HTMLInputElement).value).toBe("Still editable");
  });

  it("shows safe Markdown in the preview tab and returns to the form without losing input", async () => {
    const view = render(<AnnouncementsManager />);
    fireEvent.click(await view.findByRole("button", { name: "New announcement" }));
    const editor = view.getByRole("region", { name: "New announcement editor" });
    const fields = Array.from(editor.querySelectorAll("label")).map((label) => label.textContent?.trim());
    expect(fields).toEqual(["Title", "Slug", "Date", "Author", "Summary", "Markdown content"]);
    const tablist = view.getByRole("tablist", { name: "Announcement editor view" });
    expect(tablist.className).toContain("lg:hidden");
    expect(view.container.querySelector("#announcement-form-panel")?.className).toContain("lg:block");
    const formPanel = view.container.querySelector("#announcement-form-panel");
    expect(formPanel).not.toBeNull();
    expect(tablist.compareDocumentPosition(formPanel!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.change(view.getByLabelText("Markdown content"), {
      target: { value: "## Preview heading\n\n<script>bad()</script>" },
    });
    fireEvent.click(view.getByRole("tab", { name: "Preview" }));

    expect(view.getByRole("heading", { name: "Preview heading" })).toBeTruthy();
    expect(view.container.querySelector("script")).toBeNull();
    const previewPanel = view.getByRole("tabpanel", { name: "Preview" });
    expect(previewPanel.className).toContain("block");
    expect(previewPanel.getAttribute("aria-hidden")).toBeNull();
    const hiddenFormPanel = view.container.querySelector("#announcement-form-panel");
    expect(hiddenFormPanel?.className).toContain("hidden");
    expect(hiddenFormPanel?.getAttribute("aria-hidden")).toBeNull();
    fireEvent.click(view.getByRole("tab", { name: "Form" }));
    expect((view.getByLabelText("Markdown content") as HTMLTextAreaElement).value).toBe(
      "## Preview heading\n\n<script>bad()</script>",
    );
  });

  it("supports arrow-key movement between narrow form and preview tabs", async () => {
    const view = render(<AnnouncementsManager />);
    fireEvent.click(await view.findByRole("button", { name: "New announcement" }));
    const formTab = view.getByRole("tab", { name: "Form" });
    formTab.focus();
    fireEvent.keyDown(formTab, { key: "ArrowRight" });

    const previewTab = view.getByRole("tab", { name: "Preview" });
    expect(previewTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(previewTab);
    fireEvent.keyDown(previewTab, { key: "Home" });
    expect(formTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(formTab);
  });

  it("unpublishes, then requires confirmation before permanent deletion", async () => {
    serverRecords = [record({ status: "published", revision: 7, publishedAt: "2026-10-13T00:00:00.000Z" })];
    const view = render(<AnnouncementsManager />);
    fireEvent.click(await view.findByRole("button", { name: "Unpublish" }));

    await view.findByRole("button", { name: "Republish" });
    expect(serverRecords[0]).toMatchObject({ status: "unpublished", revision: 8 });
    fireEvent.click(view.getByRole("button", { name: "Delete" }));
    expect(view.getByRole("dialog", { name: "Delete announcement?" })).toBeTruthy();
    expect(serverRecords).toHaveLength(1);

    fireEvent.click(view.getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(serverRecords).toHaveLength(0));
    const deleteCall = fetchMock.mock.calls.find(
      ([url, init]) => String(url).endsWith("/campus-update") && init?.method === "DELETE",
    );
    expect(JSON.parse(String(deleteCall?.[1]?.body))).toEqual({ revision: 8 });
    await view.findByText("Announcement permanently deleted.");
    expect(view.queryByRole("dialog")).toBeNull();
  });
});
