import { expect, it } from "vitest";
import { programWords, rankProgramMatches } from "./tuition";

it("keeps international and domestic in program words", () => {
  expect(programWords("Bachelor of International Economics")).toEqual(["international", "economics"]);
  expect(programWords("Domestic Science")).toEqual(["domestic", "science"]);
});

it("rejects program matches without query-word overlap or required coverage", () => {
  expect(rankProgramMatches([{ program: "Arts" }], "wizardry")).toEqual([]);
  expect(
    rankProgramMatches([{ program: "Computer Science" }], "Computer Science and Wizardry", { minCoverage: 1 }),
  ).toEqual([]);
  expect(
    rankProgramMatches([{ program: "Science", degrees: ["Bachelor of Science"] }], "Bachelor of Science", {
      minCoverage: 1,
    }),
  ).toEqual([{ program: "Science", degrees: ["Bachelor of Science"] }]);
  expect(
    rankProgramMatches([{ program: "International Economics" }], "Bachelor of International Economics", {
      minCoverage: 1,
    }),
  ).toHaveLength(1);
});
