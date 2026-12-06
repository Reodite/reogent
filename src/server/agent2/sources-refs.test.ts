// Refs that search hands out must read back through get and show, and search arguments the
// model gets wrong fall back to defaults. Stub dataset tools stand in for Meilisearch.
import { beforeEach, expect, it, vi } from "vitest";
import type { SearchClient } from "../core/types";

const stubs = vi.hoisted(() => ({ costs: vi.fn(), hours: vi.fn(), widget: vi.fn() }));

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
  );
});

it("takes the tuition year in Vancouver time", async () => {
  // 2027-01-01 03:00 UTC is still New Year's Eve 2026 in Vancouver.
  await executeTool("search", { query: "Bachelor of Arts", type: "cost", filter: "student:domestic" }, client, {
    now: new Date("2027-01-01T03:00:00Z"),
  });
  expect(stubs.costs).toHaveBeenCalledWith(expect.objectContaining({ cohort_year: 2026 }), client);
});
