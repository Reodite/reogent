import { expect, it } from "vitest";
import { cleanMarkdown, compact, keywords, parseFilter, splitParts } from "./sources";

it("drops ids, coordinates, nulls and markup", () => {
  expect(
    compact({ id: "x", ref: "b:ICCS", name: "<b>ICCS</b>", lat: 1, lon: 2, note: null, tags: [], aliases: ["IC"] }),
  ).toEqual({ ref: "b:ICCS", name: "ICCS" });
});

it("caps long lists and says how many were left out", () => {
  expect(compact({ xs: Array.from({ length: 10 }, (_, i) => i) })).toEqual({ xs: [0, 1, 2, 3, 4, 5, 6, 7, "+2 more"] });
});

it("parses key:value filters, with quoted values", () => {
  expect(parseFilter('subject:CPSC level:300 faculty:"Applied Science"')).toEqual({
    subject: "CPSC",
    level: "300",
    faculty: "Applied Science",
  });
});

it("splits a document at headings, merges small sections and names every part uniquely", () => {
  const long = "x".repeat(5000);
  const parts = splitParts(`# Intro\nshort\n## Eligibility\nshort too\n## Process\n${long}\n## Process\nend`);
  expect(parts.map((p) => p.name)).toEqual(["Intro", "Process", "Process (2)", "Process 2"]);
  expect(parts[0].text).toContain("Eligibility");
  expect(parts.every((p) => p.text.length <= 3200)).toBe(true);
});

it("strips markdown escapes, images and link targets from page text", () => {
  expect(
    cleanMarkdown(
      "[Image](https://x/y.jpg)\nApply in [Workday](https://wd.ubc.ca) by Sept\\. 15 \\(Term 1\\). **Note**",
    ),
  ).toBe("Apply in Workday by Sept. 15 (Term 1). Note");
});

it("keeps only meaningful words for keyword page search", () => {
  expect(keywords("Is there somewhere on campus I can see a pharmacist?")).toBe("somewhere campus see pharmacist");
  expect(keywords("how do I")).toBe("how do I");
});
