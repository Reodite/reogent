import { expect, it } from "vitest";
import { programPhrase, programWords, rankProgramMatches } from "./tuition";

it("keeps international and domestic in program words", () => {
  expect(programWords("Bachelor of International Economics")).toEqual(["international", "economics"]);
  expect(programWords("Domestic Science")).toEqual(["domestic", "science"]);
  expect(programPhrase("What is tuition for Bachelor of International Economics?")).toEqual([
    "bachelor",
    "international",
    "economics",
  ]);
});

it("prefers programs that match a stated degree regardless of input order", () => {
  const ba = { program: "Computer Science (BA)", degrees: ["Bachelor of Arts"] };
  const bsc = { program: "Computer Science (BSc)", degrees: ["Bachelor of Science"] };
  const science = { program: "Science", degrees: ["Bachelor of Science"] };
  expect(rankProgramMatches([ba, bsc], "Bachelor of Science Computer Science", { minCoverage: 1 })[0]).toBe(bsc);
  expect(rankProgramMatches([bsc, ba], "Bachelor of Science Computer Science", { minCoverage: 1 })[0]).toBe(bsc);
  expect(rankProgramMatches([ba, bsc], "Bachelor of Arts Computer Science", { minCoverage: 1 })[0]).toBe(ba);
  expect(rankProgramMatches([bsc, science], "Bachelor of Science", { minCoverage: 1 })[0]).toBe(science);
});

it("matches program prefixes and summary or interest words", () => {
  const doc = {
    program: "Computer Science",
    summary: "Computing and algorithms",
    interests: ["robotics"],
  };
  expect(rankProgramMatches([doc], "comput", { minCoverage: 1 })).toEqual([doc]);
  expect(rankProgramMatches([doc], "robotics", { minCoverage: 1 })).toEqual([doc]);
});

it("expands degree abbreviations in required query terms", () => {
  const arts = { program: "Economics", degrees: ["Bachelor of Arts"] };
  const science = { program: "Economics", degrees: ["Bachelor of Science"] };
  expect(rankProgramMatches([arts], "BA", { minCoverage: 1 })).toEqual([arts]);
  expect(rankProgramMatches([arts], "Computer Science BA", { minCoverage: 1 })).toEqual([]);
  expect(
    rankProgramMatches([{ program: "Computer Science", degrees: ["Bachelor of Arts"] }], "Computer Science BA", {
      minCoverage: 1,
    }),
  ).toHaveLength(1);
  expect(rankProgramMatches([science], "BA", { minCoverage: 1 })).toEqual([]);
  expect(
    rankProgramMatches([{ program: "Computer Science (BA)" }], "Computer Science BA", { minCoverage: 1 }),
  ).toHaveLength(1);
  expect(
    rankProgramMatches([{ program: "BA Economics" }], "Bachelor of Arts Economics", { minCoverage: 1 }),
  ).toHaveLength(1);
});

it("matches degree words that appear only in the program name", () => {
  const master = { program: "Master of Arts Economics" };
  const bachelor = { program: "Bachelor of Arts Economics" };
  expect(rankProgramMatches([master], "MA Economics", { minCoverage: 1 })).toEqual([master]);
  expect(
    rankProgramMatches([{ program: "Bachelor of Science Economics" }], "BSc Economics", { minCoverage: 1 }),
  ).toHaveLength(1);
  expect(rankProgramMatches([master, bachelor], "Bachelor of Arts Economics", { minCoverage: 1 })[0]).toBe(bachelor);
  expect(rankProgramMatches([bachelor, master], "Master of Arts Economics", { minCoverage: 1 })[0]).toBe(master);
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
