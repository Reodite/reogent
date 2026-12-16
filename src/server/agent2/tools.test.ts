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

const { createPartShowAligner, executeTool, TOOL_SPECS } = await import("./tools");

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
  expect(spec?.description).toContain(
    "Pages match by keyword or meaning; set match to exact for names, codes and numbers, meaning for plain language, or weight one.",
  );
  expect(spec?.description).toContain(
    "Map stated constraints to filter, sort, near and date; never add unstated constraints.",
  );
  expect(spec?.description).toContain("Check note and more.");
  if (!spec) throw new Error("search tool is missing");
  const props = (spec.inputSchema.json as { properties: Record<string, { enum?: string[] }> }).properties;
  expect(props.match.enum).toEqual(["exact", "meaning"]);
});

it("keeps keyword query guidance in the search description and dedicated views in show", () => {
  const search = TOOL_SPECS.find((t) => t.name === "search");
  const get = TOOL_SPECS.find((t) => t.name === "get");
  const show = TOOL_SPECS.find((t) => t.name === "show");
  if (!search || !get || !show) throw new Error("tools are missing");
  expect(search.description).toContain("Write a short keyword query, not a sentence");
  expect(search.description).toContain("do not reduce a question to only a code or name");
  expect(search.description).toContain("omit filler words and UBC and Vancouver; add no unstated details");
  const props = (search.inputSchema.json as { properties: Record<string, { description?: string }> }).properties;
  expect(props.query.description).not.toContain("2-5");
  expect(props.match.description).not.toContain("exact for names");
  expect(props.type.description).not.toContain("leave it out");
  expect(props.filter.description).not.toContain("unstated");
  expect(show.description).toContain("For a record's dedicated view, pass its ref with #<part>");
  expect(show.description).toContain("#grades or #prereqs for a course; #rooms, #entrances or #details for a building");
  expect(show.description).toContain("A plain ref shows the record's normal card.");
  expect(show.description).toContain("Never show unrelated search results.");
  const refs = (show.inputSchema.json as { properties: { refs: { items: { description?: string } } } }).properties.refs
    .items;
  expect(refs.description).not.toContain("#");
  const part = (get.inputSchema.json as { properties: { part: { description?: string } } }).properties.part;
  expect(part.description).toContain("course part (sections, grades or prereqs)");
  expect(part.description).not.toContain("#");
});

it("adds dedicated part views to plain show refs fetched in the same turn", () => {
  const alignPartShows = createPartShowAligner();
  const uses = [
    { name: "get", input: { ref: "c:CPSC 110", part: "grades" } },
    { name: "get", input: { ref: "c:CPSC 121#prereqs" } },
    { name: "get", input: { ref: "b:ICCS", part: "rooms" } },
    { name: "get", input: { ref: "c:CPSC 210", part: "sections" } },
    { name: "show", input: { refs: ["c:CPSC 110", "c:CPSC 121", "b:ICCS", "c:CPSC 210", "d:doc/1"] } },
  ];

  alignPartShows(uses);

  expect(uses.at(-1)?.input).toEqual({
    refs: ["c:CPSC 110#grades", "c:CPSC 121#prereqs", "b:ICCS#rooms", "c:CPSC 210", "d:doc/1"],
  });
});

it("uses a dedicated part fetched in an earlier step of the same turn", () => {
  const alignPartShows = createPartShowAligner();
  alignPartShows([{ name: "get", input: { ref: "c:MATH 200", part: "prereqs" } }]);
  const uses = [{ name: "show", input: { refs: ["c:MATH 200"] } }];

  alignPartShows(uses);

  expect(uses[0].input).toEqual({ refs: ["c:MATH 200#prereqs"] });
});

it("leaves a plain ref unchanged when a record has two different parts or an explicit part", () => {
  const alignPartShows = createPartShowAligner();
  const uses = [
    { name: "get", input: { ref: "b:ICCS", part: "rooms" } },
    { name: "get", input: { ref: "b:ICCS", part: "entrances" } },
    { name: "get", input: { ref: "c:CPSC 110", part: "grades" } },
    { name: "show", input: { refs: ["b:ICCS", "c:CPSC 110#prereqs"] } },
  ];

  alignPartShows(uses);

  expect(uses.at(-1)?.input).toEqual({ refs: ["b:ICCS", "c:CPSC 110#prereqs"] });
});
