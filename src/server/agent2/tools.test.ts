// The tools sit between the model and the dataset modules; these tests drive them with a
// stub module and a fake search client instead of Meilisearch.
import { beforeEach, expect, it, vi } from "vitest";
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

const { executeTool } = await import("./tools");

beforeEach(() => {
  costs.execute.mockReset().mockResolvedValue({});
});

// The cost searcher defaults the cohort year to new Date(), ignoring the caller's clock.
it("reads a tuition year from the clock the caller pins, not the system clock", async () => {
  await executeTool(
    "search",
    { query: "Bachelor of Science", type: "cost", filter: "student:international" },
    {} as SearchClient,
    { now: new Date("2031-12-05T20:00:00Z") },
  );

  expect(costs.execute).toHaveBeenCalledWith(expect.objectContaining({ cohort_year: 2031 }), expect.anything());
});
