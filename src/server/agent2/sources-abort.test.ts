// A tool timeout must stop the work, not only the wait: every Meilisearch request a tool call
// makes, however deep in a dataset tool's helpers, carries the call's signal. These run the real
// dataset tools on a real Meilisearch client, with fetch stubbed to answer and to record requests.
import { Meilisearch } from "meilisearch";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { modules } from "../modules";
import { get, run, withSignal } from "./sources";
import { executeTool } from "./tools";

const client = new Meilisearch({ host: "http://meili.invalid:7700", apiKey: "key" });

interface Sent {
  path: string;
  signal: AbortSignal | null | undefined;
}

let sent: Sent[];
let answer: (path: string) => unknown;

beforeEach(() => {
  sent = [];
  answer = () => ({});
  // Answers as fetch does: a request whose signal has aborted rejects before it is sent.
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    init?.signal?.throwIfAborted();
    const path = new URL(String(url)).pathname;
    sent.push({ path, signal: init?.signal });
    return new Response(JSON.stringify(answer(path)), { status: 200 });
  });
});

afterEach(() => vi.restoreAllMocks());

it("gives a client that sends the signal with every request, and leaves stand-ins alone", async () => {
  const controller = new AbortController();
  const bound = withSignal(client, controller.signal);
  expect(bound).toBeInstanceOf(Meilisearch);
  expect(bound.config.host).toBe(client.config.host);
  await bound.index("poi").getDocument("a");
  await bound.index("poi").search("cafe", { limit: 1 }, { signal: new AbortController().signal });
  await bound.multiSearch({ queries: [{ indexUid: "poi", q: "cafe" }] });
  await bound.index("courses").getSettings();
  expect(sent.map((r) => r.signal)).toEqual(Array(4).fill(controller.signal));
  // The shared client is untouched.
  await client.index("poi").getDocument("a");
  expect(sent.at(-1)?.signal).toBeUndefined();

  expect(withSignal(client)).toBe(client);
  const stub = { index: () => ({}) } as unknown as Meilisearch;
  expect(withSignal(stub, controller.signal)).toBe(stub);

  // Aborted, the next request never leaves.
  controller.abort(new Error("tool timed out"));
  await expect(bound.index("poi").getDocument("b")).rejects.toThrow();
  expect(sent).toHaveLength(5);
});

it("hands a dataset tool the signal and a client that sends it", async () => {
  const tool = modules.flatMap((m) => m.tools).find((t) => t.spec.name === "find_building");
  if (!tool) throw new Error("find_building is missing");
  const execute = vi.spyOn(tool, "execute");
  answer = () => ({ code: "ICCS", name: "ICICS", aliases: [] });
  const controller = new AbortController();
  await run("find_building", { query: "ICCS" }, client, controller.signal).catch(() => undefined);
  expect(execute).toHaveBeenCalledTimes(1);
  const [, search, signal] = execute.mock.calls[0];
  expect(signal).toBe(controller.signal);
  expect(search).not.toBe(client);
  expect(sent.length).toBeGreaterThan(0);
  expect(sent.every((r) => r.signal === controller.signal)).toBe(true);
});

it("sends the signal with a document read through get, by doc and by page", async () => {
  const controller = new AbortController();
  // The answers fail the tools' checks; only the requests matter here.
  await get("d:doc/documents:support.ubc.ca:0123456789abcdef01234567", undefined, client, controller.signal).catch(
    () => undefined,
  );
  await get("d:page/abc123", undefined, client, controller.signal).catch(() => undefined);
  await get("g:arts-ba", undefined, client, controller.signal).catch(() => undefined);
  await get("k:winter-break", undefined, client, controller.signal).catch(() => undefined);
  expect(sent.map((r) => r.path)).toEqual([
    expect.stringMatching(/^\/indexes\/documents\/documents\//),
    "/indexes/pages/documents/abc123",
    "/indexes/admission_programs/documents/arts-ba",
    "/indexes/key_dates/documents/winter-break",
  ]);
  expect(sent.every((r) => r.signal === controller.signal)).toBe(true);

  // A read cut off in flight fails as a network error; the call reports the abort instead, not
  // a failed request or a missing record.
  for (const ref of ["d:page/abc123", "k:winter-break"]) {
    const cut = new AbortController();
    vi.mocked(fetch).mockImplementationOnce(async () => {
      cut.abort(new Error("tool timed out"));
      throw new DOMException("aborted", "AbortError");
    });
    expect((await executeTool("get", { ref }, client, {}, cut.signal)).result).toEqual({ error: "tool timed out" });
  }
});

it("starts no lookup after a show of 25 refs times out", async () => {
  const controller = new AbortController();
  // The first lookup is where the timeout lands; it was sent, and then it is cancelled.
  vi.mocked(fetch).mockImplementationOnce(async (url, init) => {
    sent.push({ path: new URL(String(url)).pathname, signal: init?.signal });
    controller.abort(new Error("tool timed out"));
    throw new DOMException("aborted", "AbortError");
  });
  // 25 places share one card that reads them one by one.
  const places = Array.from({ length: 25 }, (_, i) => `p:place-${i}`);
  const out = await executeTool("show", { refs: places }, client, {}, controller.signal);
  expect(out).toMatchObject({ error: true, result: { error: "tool timed out" } });
  expect(sent).toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(1);

  // 25 refs over five cards that render at once: still one request, and every other lookup stops.
  const mixed = new AbortController();
  sent = [];
  vi.mocked(fetch).mockClear();
  vi.mocked(fetch).mockImplementationOnce(async (url, init) => {
    sent.push({ path: new URL(String(url)).pathname, signal: init?.signal });
    mixed.abort(new Error("tool timed out"));
    throw new DOMException("aborted", "AbortError");
  });
  const refs = ["p", "z", "s", "k", "g"].flatMap((prefix) => Array.from({ length: 5 }, (_, i) => `${prefix}:x-${i}`));
  expect(refs).toHaveLength(25);
  const outMixed = await executeTool("show", { refs }, client, {}, mixed.signal);
  expect(outMixed.result).toEqual({ error: "tool timed out" });
  expect(sent).toHaveLength(1);
  // Lookups that reached fetch after the abort were refused before sending.
  for (const [, init] of vi.mocked(fetch).mock.calls.slice(1)) expect(init?.signal?.aborted).toBe(true);
});

it("sends the signal with the lookups behind the student's plan progress", async () => {
  const controller = new AbortController();
  answer = () => ({ results: [] });
  const plan = {
    major: "fory-forest-operations-major",
    minor: null,
    checkedRequirements: [],
    years: [
      { id: "1", label: "Year 1", terms: [{ season: "w1", kind: "study", blocks: [{ id: "b", code: "CPSC 110" }] }] },
    ],
  };
  const out = await executeTool(
    "get",
    { ref: "u:progress" },
    client,
    { records: { plan: async () => plan }, studyYear: 2, now: new Date("2026-12-05T20:00:00Z") },
    controller.signal,
  );
  expect(out.error).toBeUndefined();
  expect(sent.map((r) => r.path)).toEqual(["/indexes/courses/documents/fetch"]);
  expect(sent[0].signal).toBe(controller.signal);
});
