// Refs that search hands out must read back through get and show, and search arguments the
// model gets wrong fall back to defaults. Stub dataset tools stand in for Meilisearch.
import { beforeEach, expect, it, vi } from "vitest";
import type { SearchClient } from "../core/types";

const stubs = vi.hoisted(() => ({
  costs: vi.fn(),
  hours: vi.fn(),
  widget: vi.fn(),
  course: vi.fn(),
  courses: vi.fn(),
}));

vi.mock("@/src/server/modules", () => {
  const tool = (name: string, execute: unknown) => ({
    spec: { name, description: "", inputSchema: { json: {} } },
    execute,
  });
  return {
    modules: [
      {
        name: "stub",
        indices: [],
        tools: [
          tool("get_costs", stubs.costs),
          tool("get_library_hours", stubs.hours),
          tool("show_widget", stubs.widget),
          tool("get_course", stubs.course),
          tool("find_courses", stubs.courses),
        ],
      },
    ],
  };
});

const { executeTool } = await import("./tools");
const { costId, parseCostId } = await import("./sources");

const client = {} as SearchClient;

const branch = (title: string, date = "2026-12-07") => ({
  title,
  source_url: "https://example.invalid/library",
  facts: { address_text: "1961 East Mall" },
  scheduled: { date, status: "open", opens: "08:00", closes: "22:00", hours_text: "8am - 10pm" },
});

beforeEach(() => {
  stubs.costs.mockReset().mockResolvedValue({ total: 1 });
  stubs.widget.mockReset().mockResolvedValue({ ok: true });
  stubs.course.mockReset().mockResolvedValue({ code: "CPSC_V 110", title: "Computation", grade_avg: 75 });
  // A catalogue of 100 courses, cut at the limit the way find_courses cuts at 50.
  stubs.courses.mockReset().mockImplementation(async (input: { limit: number }) => ({
    courses: Array.from({ length: Math.min(input.limit, 50) }, (_, i) => ({ code: `CPSC_V ${100 + i}`, title: "x" })),
  }));
  stubs.hours.mockReset().mockImplementation(async (input: { date?: string }) => ({
    branches: [branch("Koerner Library", input.date), branch("Woodward Library", input.date), branch("Law Library")],
  }));
});

it("uses the default limit and offset when the model passes ones that aren't numbers", async () => {
  const out = await executeTool("search", { query: "library", type: "hours", limit: "lots", offset: "next" }, client);
  expect(out.error).toBeUndefined();
  expect((out.result.results as unknown[]).length).toBe(3);

  const clamped = await executeTool("search", { query: "library", type: "hours", limit: 500, offset: -4 }, client);
  expect((clamped.result.results as unknown[]).length).toBe(3);
});

it("reads library hours back by the ref search gave them", async () => {
  const found = await executeTool("search", { query: "Koerner", type: "hours" }, client);
  const first = (found.result.results as { ref: string }[])[0];

  const read = await executeTool("get", { ref: first.ref }, client);
  expect(read.error).toBeUndefined();
  expect(read.result).toMatchObject({ ref: first.ref, title: "Koerner Library", hours: "8am - 10pm" });

  const otherDay = await executeTool("get", { ref: first.ref, part: "2026-12-24" }, client);
  expect(otherDay.result).toMatchObject({ title: "Koerner Library", date: "2026-12-24" });

  // Hours have no card; show says so instead of failing on a place lookup.
  const shown = await executeTool("show", { refs: [first.ref] }, client);
  expect(stubs.widget).not.toHaveBeenCalled();
  expect(String((shown.result.not_shown as string[])[0])).toContain("library hours have no card");
});

it("builds cost refs that survive a missing student type and a query with separators", async () => {
  const out = await executeTool(
    "search",
    { query: "Science | Arts, combined", type: "cost", filter: "kind:tuition year:2027" },
    client,
    { now: new Date("2026-12-05T20:00:00Z") },
  );
  const ref = (out.result.results as { ref: string }[])[0].ref;
  expect(ref).not.toContain("undefined");
  expect(parseCostId(ref.slice(2))).toEqual({ kind: "tuition", query: "Science | Arts, combined", year: 2027 });

  // Without a student type there is no tuition card to show.
  const shown = await executeTool("show", { refs: [ref] }, client);
  expect(stubs.widget).not.toHaveBeenCalled();
  expect(shown.result.shown).toBe(0);

  const full = `t:${costId({ kind: "tuition", query: "Science | Arts", student: "international", year: 2026 })}`;
  await executeTool("show", { refs: [full] }, client);
  expect(stubs.widget).toHaveBeenCalledWith(
    { type: "tuition", program_slug: "Science | Arts", student_type: "international", cohort_year: 2026 },
    client,
    undefined,
  );
});

it("takes the tuition year in Vancouver time", async () => {
  // 2027-01-01 03:00 UTC is still New Year's Eve 2026 in Vancouver.
  await executeTool("search", { query: "Bachelor of Arts", type: "cost", filter: "student:domestic" }, client, {
    now: new Date("2027-01-01T03:00:00Z"),
  });
  expect(stubs.costs).toHaveBeenCalledWith(expect.objectContaining({ cohort_year: 2026 }), client, undefined);
});

it("refuses ref ids that aren't document ids before they reach Meilisearch", async () => {
  const getDocument = vi.fn(async () => ({ title: "secret" }));
  const meili = { index: () => ({ getDocument }) } as unknown as SearchClient;
  for (const r of ["k:../../../keys", "p:?limit=100", "h:a/b", "d:page/../../keys", "g:../keys", "z:1%2F2"]) {
    const out = await executeTool("get", { ref: r }, meili);
    expect(out.error, r).toBe(true);
    expect(String(out.result.error)).toContain("not a ref search gave out");
  }
  expect(getDocument).not.toHaveBeenCalled();

  await executeTool("get", { ref: "k:key-date_42" }, meili);
  expect(getDocument).toHaveBeenCalledWith("key-date_42");
});

it("reads a part named after # in the ref, as show does", async () => {
  const out = await executeTool("get", { ref: "c:CPSC 110#grades" }, client);
  expect(out.error).toBeUndefined();
  expect(stubs.course).toHaveBeenCalledWith({ course_code: "CPSC 110", include_grades: true }, client, undefined);
  expect(out.result).toMatchObject({ ref: "c:CPSC 110", part: "grades", grade_avg: 75 });
});

it("pages through course search and says where the 50-course cap stops it", async () => {
  const first = await executeTool("search", { query: "cpsc", type: "course" }, client);
  expect(stubs.courses).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 6 }), client, undefined);
  expect(first.result).toMatchObject({ more: "offset 5" });

  const last = await executeTool("search", { query: "cpsc", type: "course", offset: 45 }, client);
  expect((last.result.results as unknown[]).length).toBe(5);
  expect(last.result.more).toBeUndefined();
  expect(String(last.result.note)).toContain("first 50 matches");

  stubs.courses.mockClear();
  const past = await executeTool("search", { query: "cpsc", type: "course", offset: 60 }, client);
  expect(stubs.courses).not.toHaveBeenCalled();
  expect(String(past.result.note)).toContain("past the end");
});

it("answers search arguments of the wrong type with a clear error", async () => {
  for (const input of [
    { query: "x", type: "course", filter: { subject: "CPSC" } },
    { query: "x", type: "place", near: 12 },
    { query: "x", type: "event", date: ["2026-12-01"] },
  ]) {
    const out = await executeTool("search", input, client);
    expect(out.error).toBe(true);
    expect(String(out.result.error)).toContain("must be text");
  }
  for (const type of ["constructor", "toString", "__proto__"]) {
    const out = await executeTool("search", { query: "x", type }, client);
    expect(out.result.error).toMatch(/^Unknown type/);
  }
});

it("shows refs passed as one string and says why records without cards aren't shown", async () => {
  const one = await executeTool("show", { refs: "c:CPSC 110" }, client);
  expect(one.result.shown).toBe(1);
  expect(stubs.widget).toHaveBeenCalledWith({ type: "course", course: "CPSC 110" }, client, undefined);

  const none = await executeTool("show", { refs: ["f:12", "h:abc", "d:doc/7"] }, client);
  expect(none.result.not_shown).toEqual([
    "f:12: food records have no card; give the details in the answer.",
    "h:abc: person records have no card; give the details in the answer.",
    "d:doc/7: page records have no card; give the details in the answer and cite the page.",
  ]);
});

it("lists edit_plan among the tools for a signed-in student", async () => {
  const anon = await executeTool("nope", {}, client);
  expect(anon.result.error).toBe("Unknown tool nope. Tools: search, get, walk_time, show.");
  const student = await executeTool("nope", {}, client, { records: { plan: async () => null } });
  expect(student.result.error).toBe("Unknown tool nope. Tools: search, get, walk_time, show, edit_plan.");
});

it("shows at most 25 refs per call and names the rest in not_shown", async () => {
  // Every course ref goes to its own grade card, so the card count is the ref count.
  const refs = Array.from({ length: 40 }, (_, i) => `c:CPSC ${100 + i}#grades`);
  const out = await executeTool("show", { refs: refs.join(", ") }, client);
  expect(out.result.shown).toBe(25);
  expect(stubs.widget).toHaveBeenCalledTimes(25);
  const notShown = out.result.not_shown as string[];
  expect(notShown).toHaveLength(15);
  expect(notShown[0]).toBe(
    "c:CPSC 125#grades: show takes at most 25 refs per call; show it in another call if the student needs it.",
  );

  stubs.widget.mockClear();
  const many = await executeTool("show", { refs: Array.from({ length: 500 }, (_, i) => `e:${i}`) }, client);
  // The first 25 events share one list card.
  expect(stubs.widget).toHaveBeenCalledTimes(1);
  expect((stubs.widget.mock.calls[0][0] as { event_ids: string[] }).event_ids).toHaveLength(25);
  expect(many.result.not_shown).toHaveLength(26);
  expect((many.result.not_shown as string[]).at(-1)).toBe("450 more refs past the 25-ref limit were not shown.");
});

it("stops a tool's lookups once its signal aborts", async () => {
  const aborted = AbortSignal.abort(new Error("tool timed out"));
  for (const [name, input] of [
    ["search", { query: "cpsc", type: "course" }],
    ["get", { ref: "c:CPSC 110" }],
    ["show", { refs: ["c:CPSC 110"] }],
    ["walk_time", { from: "ICCS", to: "DMP" }],
  ] as const) {
    const out = await executeTool(name, input, client, {}, aborted);
    expect(out).toMatchObject({ error: true, result: { error: "tool timed out" } });
  }
  expect(stubs.courses).not.toHaveBeenCalled();
  expect(stubs.course).not.toHaveBeenCalled();
  expect(stubs.widget).not.toHaveBeenCalled();

  // An abort while the cards render ends the call with its reason instead of a partial result.
  const controller = new AbortController();
  stubs.widget.mockImplementation(async () => {
    controller.abort(new Error("tool timed out"));
    return { ok: true };
  });
  const out = await executeTool("show", { refs: ["c:CPSC 110#grades", "c:CPSC 110"] }, client, {}, controller.signal);
  expect(out.result).toEqual({ error: "tool timed out" });

  // Page search hands the signal to Meilisearch, which cancels the request itself.
  const pages = new AbortController();
  const multiSearch = vi.fn(async () => ({ hits: [] }));
  await executeTool(
    "search",
    { query: "fees", type: "page" },
    { multiSearch } as unknown as SearchClient,
    {},
    pages.signal,
  );
  expect(multiSearch).toHaveBeenCalledWith(expect.anything(), { signal: pages.signal });
});
