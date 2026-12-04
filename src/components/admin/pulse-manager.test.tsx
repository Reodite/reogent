// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PulseManager } from "./pulse-manager";
import type { PulseDraft, PulseRoundRecord } from "./pulse-types";

const auth = vi.hoisted(() => ({ getUserId: vi.fn(async () => "admin-1"), refresh: vi.fn() }));
vi.mock("@/src/components/auth/app-auth", () => ({
  useAppAuth: () => ({ user: { userId: "admin-1" }, getUserId: auth.getUserId, refresh: auth.refresh }),
}));
vi.mock("next/link", async () => {
  const React = await import("react");
  return {
    default: ({ href, children, prefetch: _prefetch, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean }) =>
      React.createElement("a", { href, ...props }, children),
  };
});

let serverDrafts: PulseDraft[] = [];
let serverRounds: PulseRoundRecord[] = [];
let nextRoundId = 10;
let failDraftListOnce = false;
let publishFailureOnce = false;
let fetchMock: ReturnType<typeof vi.fn>;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "cache-control": "no-store" } });
}

function draft(overrides: Partial<PulseDraft> = {}): PulseDraft {
  return {
    id: "draft-1",
    title: "Candidate round",
    questions: ["First question"],
    status: "draft",
    revision: 0,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    publishedAt: null,
    publishedRoundId: null,
    ...overrides,
  };
}

function round(overrides: Partial<PulseRoundRecord> = {}): PulseRoundRecord {
  return {
    id: 10,
    draftId: "draft-1",
    title: "Candidate round",
    status: "active",
    revision: 0,
    publishedAt: "2026-12-01T00:00:00.000Z",
    lockedAt: null,
    unpublishedAt: null,
    ...overrides,
  };
}

function bodyFrom(init: RequestInit): Record<string, unknown> {
  return init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
}

async function fakeServer(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const path = String(input);
  const method = init.method ?? "GET";
  const body = bodyFrom(init);
  if (path === "/api/admin/pulse/drafts" && method === "GET") {
    if (failDraftListOnce) {
      failDraftListOnce = false;
      return jsonResponse({ error: "offline" }, 503);
    }
    return jsonResponse({ drafts: serverDrafts });
  }
  if (path === "/api/admin/pulse/rounds" && method === "GET") return jsonResponse({ rounds: serverRounds });
  if (path === "/api/admin/pulse/drafts" && method === "POST") {
    const saved = draft({
      ...body,
      id: `draft-${serverDrafts.length + 1}`,
      status: "draft",
      revision: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      publishedAt: null,
      publishedRoundId: null,
    } as Partial<PulseDraft>);
    serverDrafts = [saved, ...serverDrafts];
    return jsonResponse({ draft: saved }, 201);
  }

  const draftMatch = path.match(/^\/api\/admin\/pulse\/drafts\/([^/]+)(?:\/(publish))?$/);
  if (draftMatch) {
    const draftId = decodeURIComponent(draftMatch[1]!);
    const currentIndex = serverDrafts.findIndex((item) => item.id === draftId);
    const current = serverDrafts[currentIndex];
    if (!current) return jsonResponse({ error: "Pulse draft not found" }, 404);
    if (draftMatch[2] === "publish" && method === "POST") {
      if (body.revision !== current.revision || current.status !== "draft") {
        return jsonResponse({ error: "Pulse draft changed" }, 409);
      }
      if (publishFailureOnce) {
        publishFailureOnce = false;
        return jsonResponse({ error: "Temporary publication failure" }, 500);
      }
      if (current.questions.length === 0 || current.questions.some((question) => !question.trim())) {
        return jsonResponse({ error: "Invalid Pulse draft", fields: ["questions[0] must be non-empty"] }, 400);
      }
      const publishedAt = new Date().toISOString();
      const publishedRoundId = nextRoundId++;
      const published = {
        ...current,
        status: "published" as const,
        revision: current.revision + 1,
        publishedAt,
        publishedRoundId,
      };
      serverDrafts[currentIndex] = published;
      serverRounds = [round({ id: publishedRoundId, draftId, title: current.title, publishedAt }), ...serverRounds];
      return jsonResponse({ round: { id: publishedRoundId, title: current.title, published_at: publishedAt } }, 201);
    }
    if (draftMatch[2] === undefined && method === "PATCH") {
      if (body.revision !== current.revision || current.status !== "draft") {
        return jsonResponse({ error: "Pulse draft changed" }, 409);
      }
      const saved = draft({
        ...current,
        title: typeof body.title === "string" ? body.title : null,
        questions: body.questions as string[],
        revision: current.revision + 1,
        updatedAt: new Date().toISOString(),
      });
      serverDrafts[currentIndex] = saved;
      return jsonResponse({ draft: saved });
    }
    if (draftMatch[2] === undefined && method === "DELETE") {
      if (body.revision !== current.revision || current.status !== "draft") {
        return jsonResponse({ error: "Pulse draft changed" }, 409);
      }
      serverDrafts = serverDrafts.filter((item) => item.id !== draftId);
      return jsonResponse({ draft: current });
    }
  }

  const roundMatch = path.match(/^\/api\/admin\/pulse\/rounds\/(\d+)(?:\/(unpublish|republish))?$/);
  if (roundMatch) {
    const roundId = Number(roundMatch[1]);
    const currentIndex = serverRounds.findIndex((item) => item.id === roundId);
    const current = serverRounds[currentIndex];
    if (!current) return jsonResponse({ error: "Pulse round not found" }, 404);
    if (body.revision !== current.revision) return jsonResponse({ error: "Pulse round changed" }, 409);
    if (roundMatch[2] === "unpublish" && (method === "POST" || method === "GET")) {
      if (current.status !== "active" && current.status !== "locked")
        return jsonResponse({ error: "Pulse round changed" }, 409);
      const updated = { ...current, status: "unpublished" as const, revision: current.revision + 1 };
      serverRounds[currentIndex] = updated;
      return jsonResponse({ round: updated });
    }
    if (roundMatch[2] === "republish" && method === "POST") {
      if (current.status !== "unpublished") return jsonResponse({ error: "Pulse round changed" }, 409);
      const updated = { ...current, status: "active" as const, revision: current.revision + 1 };
      serverRounds[currentIndex] = updated;
      return jsonResponse({ round: updated });
    }
    if (roundMatch[2] === undefined && method === "DELETE") {
      if (current.status !== "unpublished") return jsonResponse({ error: "Pulse round must be unpublished" }, 409);
      serverRounds = serverRounds.filter((item) => item.id !== roundId);
      if (current.draftId) serverDrafts = serverDrafts.filter((item) => item.id !== current.draftId);
      return jsonResponse({ round: current });
    }
  }
  return jsonResponse({ error: "Not found" }, 404);
}

beforeEach(() => {
  serverDrafts = [];
  serverRounds = [];
  nextRoundId = 10;
  failDraftListOnce = false;
  publishFailureOnce = false;
  auth.getUserId.mockReset().mockResolvedValue("admin-1");
  auth.refresh.mockReset();
  fetchMock = vi.fn(fakeServer);
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PulseManager", () => {
  it("saves incomplete questions as a shared draft without publishing", async () => {
    render(<PulseManager />);
    const newDraftButton = document.getElementById("pulse-new-draft");
    if (!(newDraftButton instanceof HTMLButtonElement)) throw new Error("New draft button not found");
    fireEvent.click(newDraftButton);
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    await screen.findByText("Shared Pulse draft created.");
    expect(serverDrafts[0]).toMatchObject({ title: null, questions: [""], status: "draft", revision: 0 });
    expect(serverRounds).toHaveLength(0);
  });

  it("saves, reorders, reviews, publishes, unpublishes, republishes, and deletes with confirmations", async () => {
    render(<PulseManager />);
    expect(await screen.findByRole("heading", { name: "No shared drafts yet" })).toBeTruthy();
    expect(screen.getByText("No rounds have been published.")).toBeTruthy();

    const newDraftButton = document.getElementById("pulse-new-draft");
    if (!(newDraftButton instanceof HTMLButtonElement)) throw new Error("New draft button not found");
    fireEvent.click(newDraftButton);
    fireEvent.change(screen.getByLabelText("Title (optional)"), { target: { value: "  Week 1  " } });
    fireEvent.change(screen.getByLabelText("Question 1"), { target: { value: " Second statement " } });
    fireEvent.click(screen.getByRole("button", { name: "Add question" }));
    fireEvent.change(screen.getByLabelText("Question 2"), { target: { value: "First statement" } });
    fireEvent.click(screen.getByRole("button", { name: "Move question 2 up" }));
    expect((screen.getByLabelText("Question 1") as HTMLTextAreaElement).value).toBe("First statement");
    expect((screen.getByLabelText("Question 2") as HTMLTextAreaElement).value).toBe(" Second statement ");

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await screen.findByText("Shared Pulse draft created.");
    expect(serverDrafts[0]).toMatchObject({
      title: "Week 1",
      questions: ["First statement", " Second statement "],
      revision: 0,
    });
    const createCall = fetchMock.mock.calls.find(
      ([path, init]) => String(path) === "/api/admin/pulse/drafts" && init?.method === "POST",
    );
    expect(new Headers(createCall?.[1]?.headers).get("X-Reodite-User")).toBe("admin-1");

    fireEvent.click(screen.getByRole("button", { name: "Review & publish" }));
    expect(await screen.findByRole("dialog", { name: "Review Pulse round" })).toBeTruthy();
    expect(screen.getByText("Publishing will create the first active round.")).toBeTruthy();
    const ordered = screen.getByRole("list", { name: "Reviewed question order" });
    expect(
      within(ordered)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["First statement", "Second statement"]);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(serverDrafts[0]?.status).toBe("draft");

    fireEvent.click(screen.getByRole("button", { name: "Review & publish" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm publication" }));
    await screen.findByText("Pulse round published. Existing active rounds remain active.");
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("pulse-new-draft")));
    expect(serverRounds).toHaveLength(1);
    expect(serverDrafts[0]).toMatchObject({ status: "published", publishedRoundId: 10 });
    expect(screen.getByText("Active")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Unpublish round 10" }));
    const unpublishDialog = await screen.findByRole("dialog", { name: "Unpublish Pulse round?" });
    expect(unpublishDialog.textContent).toContain("votes and round identity will be retained");
    fireEvent.click(within(unpublishDialog).getByRole("button", { name: "Cancel" }));
    expect(serverRounds[0]?.status).toBe("active");
    fireEvent.click(screen.getByRole("button", { name: "Unpublish round 10" }));
    fireEvent.click(await screen.findByRole("button", { name: "Unpublish round" }));
    await screen.findByRole("button", { name: "Republish round 10" });
    expect(serverRounds[0]).toMatchObject({ id: 10, status: "unpublished", revision: 1 });

    fireEvent.click(screen.getByRole("button", { name: "Republish round 10" }));
    const republishDialog = await screen.findByRole("dialog", { name: "Republish Pulse round?" });
    expect(republishDialog.textContent).toContain("existing votes and identity");
    fireEvent.click(within(republishDialog).getByRole("button", { name: "Republish round" }));
    await screen.findByRole("button", { name: "Unpublish round 10" });
    expect(serverRounds[0]).toMatchObject({ id: 10, status: "active", revision: 2 });

    fireEvent.click(screen.getByRole("button", { name: "Unpublish round 10" }));
    fireEvent.click(await screen.findByRole("button", { name: "Unpublish round" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete round 10" }));
    const deleteDialog = await screen.findByRole("dialog", { name: "Delete unpublished round?" });
    expect(deleteDialog.textContent).toContain("questions and votes");
    expect(serverRounds).toHaveLength(1);
    fireEvent.click(within(deleteDialog).getByRole("button", { name: "Delete permanently" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Delete round 10" })).toBeNull());
    expect(serverRounds).toHaveLength(0);
    expect(serverDrafts).toHaveLength(0);
    expect(screen.getByRole("heading", { name: "No shared drafts yet" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("pulse-new-draft")));
  });

  it("preserves local text through stale save and requires a fresh review after a publish conflict", async () => {
    serverDrafts = [draft({ revision: 2 })];
    serverRounds = [round({ id: 4, title: "Existing active round" })];
    render(<PulseManager />);
    const editAction = await screen.findByRole("button", { name: "Edit draft Candidate round" });
    const draftRow = editAction.closest("li");
    expect(draftRow?.querySelectorAll("button[aria-label='Edit draft Candidate round']")).toHaveLength(1);
    expect(draftRow?.querySelector("button[aria-label='Delete draft Candidate round']")).toBeTruthy();
    fireEvent.click(editAction);
    fireEvent.change(screen.getByLabelText("Question 1"), { target: { value: "Local question" } });
    serverDrafts[0] = draft({ revision: 3, questions: ["Server question"] });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    await screen.findByRole("button", { name: "Load latest server version" });
    expect((screen.getByLabelText("Question 1") as HTMLTextAreaElement).value).toBe("Local question");
    fireEvent.click(screen.getByRole("button", { name: "Load latest server version" }));
    expect((screen.getByLabelText("Question 1") as HTMLTextAreaElement).value).toBe("Server question");

    fireEvent.click(screen.getByRole("button", { name: "Review & publish" }));
    const reviewDialog = await screen.findByRole("dialog", { name: "Review Pulse round" });
    expect(reviewDialog.textContent).toContain("Server question");
    expect(reviewDialog.textContent).toContain("1 existing round stays active");
    serverDrafts[0] = draft({ revision: 4, questions: ["Changed during review"] });
    fireEvent.click(within(reviewDialog).getByRole("button", { name: "Confirm publication" }));

    await screen.findByRole("button", { name: "Load latest server version" });
    expect((screen.getByLabelText("Question 1") as HTMLTextAreaElement).value).toBe("Server question");
    fireEvent.click(screen.getByRole("button", { name: "Load latest server version" }));
    expect((screen.getByLabelText("Question 1") as HTMLTextAreaElement).value).toBe("Changed during review");
    fireEvent.click(screen.getByRole("button", { name: "Review & publish" }));
    const freshReview = await screen.findByRole("dialog", { name: "Review Pulse round" });
    expect(freshReview.textContent).toContain("Changed during review");
    fireEvent.click(within(freshReview).getByRole("button", { name: "Confirm publication" }));
    await screen.findByText("Pulse round published. Existing active rounds remain active.");
    expect(serverDrafts[0]?.status).toBe("published");
  });

  it("surfaces validation errors without mutating the shared draft", async () => {
    serverDrafts = [draft({ questions: ["Same", " same "] })];
    render(<PulseManager />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit draft Candidate round" }));
    fireEvent.click(screen.getByRole("button", { name: "Review & publish" }));

    expect(await screen.findByText("Questions must be unique.")).toBeTruthy();
    expect(serverDrafts[0]?.status).toBe("draft");
    expect(serverDrafts[0]?.questions).toEqual(["Same", " same "]);
    expect(fetchMock.mock.calls.some(([path]) => String(path).endsWith("/publish"))).toBe(false);
  });

  it("keeps the shared draft after a publish failure and confirms draft deletion", async () => {
    serverDrafts = [draft()];
    publishFailureOnce = true;
    render(<PulseManager />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit draft Candidate round" }));
    fireEvent.click(screen.getByRole("button", { name: "Review & publish" }));
    const reviewDialog = await screen.findByRole("dialog", { name: "Review Pulse round" });
    fireEvent.click(within(reviewDialog).getByRole("button", { name: "Confirm publication" }));
    expect(await within(reviewDialog).findByRole("alert")).toBeTruthy();
    expect(serverDrafts[0]).toMatchObject({ status: "draft", revision: 0 });
    expect(serverRounds).toHaveLength(0);
    fireEvent.click(within(reviewDialog).getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to Pulse" }));

    fireEvent.click(screen.getByRole("button", { name: "Delete draft Candidate round" }));
    const deleteDialog = await screen.findByRole("dialog", { name: "Delete shared draft?" });
    expect(serverDrafts).toHaveLength(1);
    fireEvent.click(within(deleteDialog).getByRole("button", { name: "Delete permanently" }));
    await screen.findByText("Pulse draft permanently deleted.");
    expect(serverDrafts).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("pulse-new-draft")));
  });

  it("distinguishes load failure and recovers on retry", async () => {
    failDraftListOnce = true;
    render(<PulseManager />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "No shared drafts yet" })).toBeTruthy();
  });
});
