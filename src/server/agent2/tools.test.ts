// The tools sit between the model and the dataset modules; these tests drive them with a
// stub module and a fake search client instead of Meilisearch.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SearchClient } from "../core/types";

const costs = vi.hoisted(() => ({ execute: vi.fn() }));

vi.mock("@/src/server/modules", () => ({
  modules: [
    {
      name: "costs",
      indices: [],
      tools: [
        {
          spec: { name: "get_costs", description: "", inputSchema: { json: {} } },
          execute: costs.execute,
        },
      ],
    },
  ],
}));

const { executeTool, TOOL_SPECS } = await import("./tools");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-02-01T00:00:00Z"));
  costs.execute.mockReset().mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

// The cost searcher defaults the cohort year to new Date(), so the caller's clock never
// reaches it. Both clocks are pinned here, and to different years, so the two paths can't
// agree by accident.
it("reads a tuition year from the clock the caller pins, not the system clock", async () => {
  await executeTool(
    "search",
    { query: "Bachelor of Science", type: "cost", filter: "student:international" },
    {} as SearchClient,
    { now: new Date("2031-12-05T20:00:00Z") },
  );

  expect(costs.execute.mock.calls[0]?.[0]).toMatchObject({ cohort_year: 2031 });
});

it("offers search a match option and tells the model to weight one", () => {
  const spec = TOOL_SPECS.find((t) => t.name === "search");
  expect(spec?.description).toContain("Pages match by keyword or meaning; set match to weight one.");
  expect(spec?.description).toContain("Map stated constraints to filter, sort, near and date.");
  expect(spec?.description).toContain("Check note and more.");
  if (!spec) throw new Error("search tool is missing");
  const props = (spec.inputSchema.json as { properties: Record<string, { enum?: string[] }> }).properties;
  expect(props.match.enum).toEqual(["exact", "meaning"]);
});
