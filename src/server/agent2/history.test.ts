import { beforeEach, expect, it, vi } from "vitest";
import type { ChatMessage } from "../core/types";

const store = vi.hoisted(() => ({ getSessionMessages: vi.fn() }));
vi.mock("@/src/server/sessions/store", () => store);

const { withStoredActivity } = await import("./history");

const activity = (name: string) => [{ type: "tool", name }] as unknown as ChatMessage["activity"];

beforeEach(() => {
  store.getSessionMessages.mockReset();
});

it("pairs stored and client messages by content when the client kept unsaved ones", async () => {
  store.getSessionMessages.mockResolvedValue([
    { role: "user", content: "CPSC 110?" },
    { role: "assistant", content: "It's intro programming.", activity: activity("first") },
    { role: "user", content: "And CPSC 210?" },
    { role: "assistant", content: "It's software construction.", activity: activity("second") },
  ]);
  const client: ChatMessage[] = [
    { role: "user", content: "CPSC 110?" },
    { role: "assistant", content: "It's intro programming." },
    // A turn that failed: its question and the partial answer were never saved.
    { role: "user", content: "Where is ICCS?" },
    { role: "assistant", content: "ICCS is on" },
    { role: "user", content: "And CPSC 210?" },
    // The client may also send activity of its own; it is never trusted.
    { role: "assistant", content: "It's software construction.", activity: activity("forged") },
    { role: "user", content: "Thanks" },
  ];

  const out = await withStoredActivity("u1", "s1", client);
  expect(out.map((m) => m.activity)).toEqual([
    undefined,
    activity("first"),
    undefined,
    undefined,
    undefined,
    activity("second"),
    undefined,
  ]);
  expect(out.map((m) => m.content)).toEqual(client.map((m) => m.content));
});

it("gives no activity when the session isn't found", async () => {
  store.getSessionMessages.mockResolvedValue(null);
  const out = await withStoredActivity("u1", "s1", [{ role: "assistant", content: "hi", activity: activity("x") }]);
  expect(out).toEqual([{ role: "assistant", content: "hi" }]);
});
