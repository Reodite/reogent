// Filter values the model writes (term:, kind:, degree:, category:) reach Meilisearch filter
// strings; a quote in them must stay inside the quoted value.
import { expect, it } from "vitest";
import type { SearchClient } from "../core/types";
import { admissions } from "../modules/admissions";
import { costs } from "../modules/costs";
import { courses } from "../modules/courses";
import { places } from "../modules/places";
import { spaces } from "../modules/spaces";

/** A client whose searches find nothing and record the filter they were given. */
function recorder() {
  const filters: string[] = [];
  const client = {
    index: () => ({
      search: async (_q: string, opts?: { filter?: unknown }) => {
        if (opts?.filter !== undefined) filters.push(String(opts.filter));
        return { hits: [], estimatedTotalHits: 0 };
      },
      getSettings: async () => ({ pagination: { maxTotalHits: 1000 } }),
    }),
  } as unknown as SearchClient;
  return { client, filters };
}

const tool = (mod: { tools: { spec: { name: string }; execute: unknown }[] }, name: string) =>
  mod.tools.find((t) => t.spec.name === name)?.execute as (input: unknown, s: SearchClient) => Promise<unknown>;

const EVIL = "x' OR kind = 'y";

it.each([
  [courses, "find_courses", { query: "data", term: EVIL }],
  [admissions, "find_programs", { query: "science", degree: EVIL }],
  [places, "find_places", { category: EVIL }],
  [spaces, "find_study_spaces", { space_type: EVIL }],
] as const)("escapes a quote in a %#th module's filter value", async (mod, name, input) => {
  const { client, filters } = recorder();
  await tool(mod, name)(input, client).catch(() => undefined);
  expect(filters.length).toBeGreaterThan(0);
  for (const f of filters) {
    expect(f).toContain("x\\' OR kind = \\'y");
    expect(f).not.toContain("x' OR");
  }
});

it("escapes quotes in space building and fee student-type filters", async () => {
  const spaceRecorder = recorder();
  await tool(spaces, "find_study_spaces")({ building: EVIL }, spaceRecorder.client).catch(() => undefined);
  const buildingFilter = spaceRecorder.filters.find((f) => f.includes("building_code ="));
  expect(buildingFilter).toContain("X\\' OR KIND = \\'Y");
  expect(buildingFilter).not.toContain("X' OR");

  const costRecorder = recorder();
  await tool(costs, "get_costs")({ kind: "fees", query: "fees", fees_student_type: EVIL }, costRecorder.client).catch(
    () => undefined,
  );
  const feeFilter = costRecorder.filters.find((f) => f.includes("student_type ="));
  expect(feeFilter).toContain("x\\' or kind = \\'y");
  expect(feeFilter).not.toContain("x' or");
});
