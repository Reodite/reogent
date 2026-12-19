import { expect, it } from "vitest";
import { baseKeywords, queryTerms, queryWindows, rankCandidates, type RankingCandidate } from "./ranking";

const candidate = (
  title: string,
  body: string,
  extra: Partial<RankingCandidate> & { id?: string } = {},
): RankingCandidate & { id?: string } => ({ title, body, ...extra });

it("ranks a title match above a body-only match", () => {
  const ranked = rankCandidates(
    [
      candidate("Campus services", "Parking permit rules for commuters", { id: "body" }),
      candidate("Parking permit", "Campus services", { id: "title" }),
    ],
    "parking permit",
  );
  expect(ranked.map((item) => item.id)).toEqual(["title", "body"]);
});

it("gives rarer query terms more weight than common ones", () => {
  const ranked = rankCandidates(
    [
      candidate("Tuition overview", "Tuition costs", { id: "common-1" }),
      candidate("Tuition fees", "Tuition", { id: "common-2" }),
      candidate("Tuition amounts", "Tuition", { id: "common-3" }),
      candidate("Refund policy", "Refund requests", { id: "rare" }),
    ],
    "tuition refund",
  );
  expect(ranked[0].id).toBe("rare");
});

it("matches plurals, verb endings and prefixes without matching unrelated words", () => {
  const ranked = rankCandidates(
    [
      candidate("Campus map", "Directions", { id: "unrelated" }),
      candidate("Commute Undergraduate Requirement", "Details", { id: "inflected" }),
    ],
    "commuting undergrad requirements",
  );
  expect(ranked.map((item) => item.id)).toEqual(["inflected", "unrelated"]);
});

it("rewards adjacent query terms in a title", () => {
  const ranked = rankCandidates(
    [
      candidate("Parking rules and permit", "", { id: "separate" }),
      candidate("Parking permit and rules", "", { id: "adjacent" }),
    ],
    "parking permit",
  );
  expect(ranked[0].id).toBe("adjacent");
});

it("uses engine score to break close calls but not to override strong lexical fit", () => {
  const lexicalWins = rankCandidates(
    [
      candidate("Student services", "", { id: "engine", engineScore: 1 }),
      candidate("Math help centre", "", { id: "lexical", engineScore: 0.1 }),
    ],
    "math help centre",
  );
  expect(lexicalWins.map((item) => item.id)).toEqual(["lexical", "engine"]);

  const tieBreak = rankCandidates(
    [
      candidate("Math help centre", "", { id: "low", engineScore: 0.2 }),
      candidate("Math help centre", "", { id: "high", engineScore: 0.9 }),
    ],
    "math help centre",
  );
  expect(tieBreak.map((item) => item.id)).toEqual(["high", "low"]);
});

it("keeps the engine's leading match above a lower-ranked near-tie", () => {
  const ranked = rankCandidates(
    [
      candidate("Machine learning applications", "", { id: "lower", engineScore: 1, engineRank: 5 }),
      candidate("Machine learning applications", "", { id: "leading", engineScore: 1, engineRank: 0 }),
    ],
    "machine learning",
  );
  expect(ranked.map((item) => item.id)).toEqual(["leading", "lower"]);
});

it("collapses duplicates sharing any content key and keeps the stronger copy", () => {
  const ranked = rankCandidates(
    [
      candidate("Official transcript", "", { id: "duplicate", engineScore: 0.4, dedupeKeys: ["sha:a", "url:x"] }),
      candidate("Official transcript", "", { id: "stronger", engineScore: 0.9, dedupeKeys: ["sha:a"] }),
      candidate("Other page", "", { id: "other", dedupeKeys: ["sha:b"] }),
    ],
    "official transcript",
  );
  expect(ranked.map((item) => item.id)).toEqual(["stronger", "other"]);
});

it("keeps input order after deduplication when the query is empty", () => {
  const ranked = rankCandidates(
    [
      candidate("First", "", { id: "first", dedupeKeys: ["a"] }),
      candidate("Duplicate", "", { id: "duplicate", dedupeKeys: ["a"] }),
      candidate("Second", "", { id: "second", dedupeKeys: ["b"] }),
    ],
    "   ",
  );
  expect(ranked.map((item) => item.id)).toEqual(["first", "second"]);
});

it("weights exact identifiers and canonical records above incidental matches", () => {
  const ranked = rankCandidates(
    [
      candidate("Academic Standing and Class Standing", "class average", { id: "page", engineScore: 0.97 }),
      candidate("CPSC 110 Computation, Programs, and Programming", "", {
        id: "course",
        engineScore: 0.88,
        structured: true,
      }),
      candidate("CPSC 110 Challenge Exam", "", { id: "exam", engineScore: 1 }),
    ],
    "What's the class average in CPSC 110?",
  );
  expect(ranked[0].id).toBe("course");
});

it("bonuses a title that matches the whole query over a longer title", () => {
  const ranked = rankCandidates(
    [
      candidate("Parking permit application", "", { id: "longer", engineScore: 1 }),
      candidate("Parking permit", "", { id: "whole", engineScore: 0.2 }),
    ],
    "parking permit",
  );
  expect(ranked.map((item) => item.id)).toEqual(["whole", "longer"]);
});

it("ranks a whole identifier match above a prefix match even with a higher engine score", () => {
  const ranked = rankCandidates(
    [
      candidate("MATH 3400", "", { id: "prefix", engineScore: 1 }),
      candidate("MATH 340", "", { id: "whole", engineScore: 0.2 }),
    ],
    "math 340",
  );
  expect(ranked.map((item) => item.id)).toEqual(["whole", "prefix"]);
});

it("ranks a structured record above a page for the same named entity", () => {
  const ranked = rankCandidates(
    [
      candidate("CPSC 110 Challenge Exam", "CPSC 110 practice questions", {
        id: "page",
        engineScore: 1,
        engineRank: 0,
      }),
      candidate("CPSC 110 Computation, Programs, and Programming", "Introductory programming", {
        id: "course",
        engineScore: 0.6,
        engineRank: 4,
        structured: true,
      }),
    ],
    "CPSC 110",
  );
  expect(ranked.map((item) => item.id)).toEqual(["course", "page"]);
});

it("keeps a structured record above a page whose title exactly matches the query", () => {
  const ranked = rankCandidates(
    [
      candidate("MATH 100", "", { id: "page", engineScore: 1, engineRank: 0 }),
      candidate("MATH 100 Differential Calculus", "", {
        id: "course",
        engineScore: 0.5,
        engineRank: 3,
        structured: true,
      }),
    ],
    "MATH 100",
  );
  expect(ranked.map((item) => item.id)).toEqual(["course", "page"]);
});

it("matches a subject acronym ending in s with its full subject name", () => {
  const ranked = rankCandidates(
    [
      candidate("Science 101", "Adult learners course", { id: "other", engineScore: 1 }),
      candidate("Undergrad First Year Physics Guide", "PHYS 101 is no longer offered.", {
        id: "physics",
        engineScore: 0.97,
      }),
    ],
    "PHYS 101",
  );
  expect(ranked[0].id).toBe("physics");
});

it("ranks a page matching the query across its body above an identifier-title page", () => {
  const ranked = rankCandidates(
    [
      candidate("COOP 101: Work Terms", "Schedule and assignments", { id: "outline", engineScore: 0.999 }),
      candidate("COOP 101 project notes", "Work terms and student projects", { id: "project", engineScore: 0.99 }),
      candidate(
        "First Year Work Term Guide",
        "COOP 101 is no longer offered and has been replaced by COOP 131 for starting students this year.",
        {
          id: "guide",
          engineScore: 0.994,
        },
      ),
    ],
    "starting students this year COOP 101 still offered",
  );
  expect(ranked[0].id).toBe("guide");
});

it("ranks a body with the exact identifier pair above a page matching scattered query words", () => {
  const ranked = rankCandidates(
    [
      candidate(
        "First Year Course Availability",
        "Current prerequisites and availability for first year courses, including BIOL 101.",
        { id: "scattered", engineScore: 1 },
      ),
      candidate(
        "First Year Science Guide",
        "CHEM 123 is no longer offered and has been replaced by CHEM 125 for students starting this year.",
        { id: "exact", engineScore: 0.5 },
      ),
    ],
    "CHEM 123 current availability prerequisites Science first year",
  );
  expect(ranked[0].id).toBe("exact");
});

it("does not give a structured bonus to a record matching only part of an identifier query", () => {
  const ranked = rankCandidates(
    [
      candidate("ITAL 101 Beginners' Italian I", "", { id: "other", structured: true, engineScore: 0.9 }),
      candidate("PHYS 101 Energy and Waves", "", { id: "course", structured: true, engineScore: 0.88 }),
      candidate(
        "Undergrad First Year Physics Guide",
        "PHYS 101 is no longer offered and has been replaced by PHYS 131 for starting Science students this year.",
        { id: "guide", engineScore: 0.98 },
      ),
    ],
    "PHYS 101 starting Science this year still take",
  );
  expect(ranked.map((item) => item.id)).toEqual(["course", "guide", "other"]);
});

it("weights a course number above a calendar year", () => {
  const ranked = rankCandidates(
    [
      candidate("Campus news 2026", "", { id: "year", engineScore: 1 }),
      candidate("Course 101", "", { id: "number", engineScore: 0.5 }),
    ],
    "101 2026",
  );
  expect(ranked[0].id).toBe("number");
});

it("caps the engine base query to leading words in their original order", () => {
  expect(baseKeywords("What machine learning courses can I take at UBC?")).toBe("machine learning");
  expect(baseKeywords("What's the class average in CPSC 110?")).toBe("class average CPSC 110");
  expect(baseKeywords("What high school courses do I need from BC to get into Computer Science BSc?")).toBe(
    "high school BC Computer",
  );
  expect(baseKeywords("When is drop-in advising for Computer Science undergraduates?")).toBe(
    "drop advising Computer Science",
  );
});

it("drops conversational filler such as still from query terms", () => {
  expect(queryTerms("Can I still take PHYS 101 this year Science")).toEqual(["phys", "101", "year", "science"]);
  expect(queryTerms("machine learning courses in computer science")).toEqual([
    "machine",
    "learning",
    "computer",
    "science",
  ]);
});

it("builds focused query windows without stop words and caps them", () => {
  expect(queryWindows("What's the class average in CPSC 110?")).toContain("CPSC 110");
  expect(queryWindows("Don't miss the U-Pass deadline")).not.toContain("s");
  const windows = queryWindows("Where can I get prerequisites for CPSC 221?");
  expect(windows).toEqual(expect.arrayContaining(["prerequisites CPSC 221", "CPSC 221", "prerequisites"]));
  expect(windows.slice(0, 2)).toContain("CPSC 221");
  expect(windows.join(" ").toLowerCase()).not.toMatch(/\b(where|can|get|for)\b/);
  expect(queryWindows("Where can I get prerequisites for CPSC 221?", { limit: 2 })).toHaveLength(2);
  expect(queryWindows("commuting undergrad parking permit one month", { lengths: [2], limit: 2 })).toEqual([
    "commuting undergrad",
    "undergrad parking",
  ]);
  expect(queryWindows("", { limit: 4 })).toEqual([]);
});
