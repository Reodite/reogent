// Ticked checklist items, read from the planner's real program files in public/data.
import { parseProgramYears, requirementKey } from "@/src/lib/program-years";
import { expect, it } from "vitest";
import type { SearchClient } from "../core/types";
import { knownCheckedRequirements, MAX_CHECKED_REQUIREMENTS, plannerData, planProgress, programById } from "./progress";

// The one program whose requirements are a year-by-year checklist rather than structured categories.
const MAJOR = "fory-forest-operations-major";

const checklist = async () => {
  const entry = await programById(MAJOR);
  const records = await (await plannerData()).records();
  const url = [entry?.url ?? "", ...(entry?.source_urls ?? [])].find((u) => records.has(u)) ?? "";
  const first = parseProgramYears(records.get(url)?.text ?? "").years[0];
  return { url, year: first.label, items: first.items.filter((i) => i.kind === "course") };
};

const noCredits = {
  index: () => ({ getDocuments: async () => ({ results: [] }) }),
} as unknown as SearchClient;

it("keeps only ticks that are checklist items of the plan's major or minor, once each", async () => {
  const { url, year, items } = await checklist();
  const [a, b] = items.map((item) => requirementKey(url, year, item));
  const kept = await knownCheckedRequirements(
    [a, "made-up", a, `${url}::Fifth Year::NOPE 999`, b, `https://other.example/program::${year}::X`],
    MAJOR,
    null,
  );
  expect(kept).toEqual([a, b]);
  // Without a program, or with one that has no checklist, no tick names anything.
  expect(await knownCheckedRequirements([a], null, null)).toEqual([]);
  expect(await knownCheckedRequirements([a], "sci-computer-science-major", null)).toEqual([]);
  expect(MAX_CHECKED_REQUIREMENTS).toBeGreaterThanOrEqual(100);
});

it("reports a ticked requirement apart from one a completed course meets", async () => {
  const { url, year, items } = await checklist();
  const [byCourse, byTick, open] = items;
  const plan = {
    major: MAJOR,
    minor: null,
    years: [
      {
        id: "1",
        label: "Year 1",
        terms: [{ season: "w1", kind: "study", blocks: byCourse.codes.map((code, i) => ({ id: `b${i}`, code })) }],
      },
    ],
    checkedRequirements: [requirementKey(url, year, byCourse), requirementKey(url, year, byTick)],
  };
  const out = await planProgress(plan, noCredits, 2, new Date("2026-12-05T20:00:00Z"));
  const status = (item: (typeof items)[number]) =>
    (out.major as { requirements: { name: string; status: string }[] }).requirements.find(
      (r) => r.name === `${year}: ${item.label}`,
    )?.status;
  expect(status(byCourse)).toBe("complete");
  expect(status(byTick)).toBe("ticked");
  expect(status(open)).toBe("missing");
  expect(String((out.major as { ticked?: string }).ticked)).toContain("student's own word");
});
