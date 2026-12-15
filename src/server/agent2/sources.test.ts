import { afterEach, expect, it, vi } from "vitest";
import type { SearchClient } from "../core/types";
import { cleanMarkdown, compact, keywords, parseFilter, search, semanticRatio, splitParts } from "./sources";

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

/** Records every Meilisearch request and answers with one page hit and one building hit. */
function fakeClient() {
  const requests: unknown[] = [];
  const client = {
    multiSearch: async (request: unknown) => {
      requests.push(request);
      return {
        hits: [
          {
            _federation: { indexUid: "buildings" },
            code: "ICCS",
            name: "ICCS",
            original_id: "1",
            title: "ICCS",
            source_url: "https://example.invalid/iccs",
          },
        ],
      };
    },
  } as unknown as SearchClient;
  return { client, requests };
}

// Untyped search drops filter, sort and near, so the caller gets results that ignore them.
it("applies or refuses the filter, sort and near arguments when no type is given", async () => {
  const { client, requests } = fakeClient();
  const out = await search({ query: "coffee", near: "ICCS", filter: "category:cafe", sort: "grade_avg_desc" }, client);
  const forwarded = JSON.stringify(requests);
  const applied = ["ICCS", "category:cafe", "grade_avg_desc"].every((term) => forwarded.includes(term));
  expect(applied || "error" in out).toBe(true);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it("leans page search toward keywords for exact and toward meaning for meaning", () => {
  expect(semanticRatio("exact")).toBe(0.1);
  expect(semanticRatio("meaning")).toBe(0.9);
  expect(semanticRatio(undefined)).toBe(0.5);
  expect(semanticRatio("fuzzy")).toBe(0.5);
  expect(semanticRatio("constructor")).toBe(0.5);
});

it("sends the picked ratio to both page indexes when an embedder is set", async () => {
  vi.stubEnv("MEILI_EMBEDDER", "default");
  const { client, requests } = fakeClient();
  await search({ query: "cpsc 110 requirements", type: "page", match: "exact" }, client);
  const queries = (requests[0] as { queries: { indexUid: string; hybrid?: unknown }[] }).queries;
  expect(queries.map((q) => q.indexUid)).toEqual(["documents", "pages"]);
  for (const q of queries) expect(q.hybrid).toEqual({ embedder: "default", semanticRatio: 0.1 });
});

it("keeps page search keyword-only without an embedder, whatever match says", async () => {
  vi.stubEnv("MEILI_EMBEDDER", "");
  const { client, requests } = fakeClient();
  await search({ query: "where can I see a pharmacist", type: "page", match: "meaning" }, client);
  const queries = (requests[0] as { queries: { hybrid?: unknown }[] }).queries;
  for (const q of queries) expect(q.hybrid).toBeUndefined();
});
