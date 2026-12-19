import { afterEach, expect, it, vi } from "vitest";
import type { SearchClient } from "../core/types";
import { cleanMarkdown, compact, get, keywords, parseFilter, search, semanticRatio, splitParts } from "./sources";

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

it("answers a non-string query with an error instead of throwing", async () => {
  const out = await search({ query: 42 as unknown as string }, {} as SearchClient);
  expect(out).toEqual({ error: "query must be text." });
});

it("splits a document at headings, merges small sections and names every part uniquely", () => {
  const long = "x".repeat(5000);
  const parts = splitParts(`# Intro\nshort\n## Eligibility\nshort too\n## Process\n${long}\n## Process\nend`);
  expect(parts.map((p) => p.name)).toEqual(["Intro", "Process", "Process (2)", "Process 2"]);
  expect(parts[0].text).toContain("Eligibility");
  expect(parts.every((p) => p.text.length <= 3200)).toBe(true);
});

it("returns the full matched context from every page section", async () => {
  const part0 = `…${"a".repeat(350)}Commuting undergraduates may buy only a full academic year permit. ${"b".repeat(200)}`;
  const part1 = "A second matching section about refunds.";
  const client = {
    multiSearch: async (request: { federation?: unknown }) =>
      request.federation
        ? {
            hits: [
              {
                _federation: { indexUid: "documents" },
                original_id: "doc-1",
                title: "Parking permits",
                source_url: "https://example.invalid/parking",
                _rankingScore: 0.9,
                _formatted: { search_sections: { part_0: part0, part_1: part1 } },
              },
            ],
          }
        : { results: [] },
  } as unknown as SearchClient;

  const out = await search({ query: "parking permit month", type: "page", limit: 1 }, client);
  const [result] = out.results as { excerpt?: string }[];
  expect(result.excerpt).toContain("full academic year permit");
  expect(result.excerpt).toContain("second matching section");
  expect(result.excerpt?.length).toBeGreaterThan(400);
});

it("ranks a page by every matched crop, not only the first", async () => {
  const client = {
    multiSearch: async (request: { federation?: unknown }) =>
      request.federation
        ? {
            hits: [
              {
                _federation: { indexUid: "pages" },
                id: "other",
                title: "Campus news",
                url: "https://example.invalid/other",
                _rankingScore: 0.9,
                _formatted: { text: "Unrelated campus news." },
              },
              {
                _federation: { indexUid: "pages" },
                id: "answer",
                title: "Course notes",
                url: "https://example.invalid/answer",
                _rankingScore: 0.5,
                _formatted: { text: { part_0: "Unrelated intro.", part_1: "Quantum mechanics notes." } },
              },
            ],
          }
        : { results: [] },
  } as unknown as SearchClient;

  const out = await search({ query: "quantum mechanics", type: "page" }, client);
  expect((out.results as { ref: string }[])[0].ref).toBe("d:page/answer");
});

it("merges matching crops from probes into the same page excerpt", async () => {
  const page = {
    id: "help",
    title: "Help & Support",
    url: "https://example.invalid/help",
    _rankingScore: 0.8,
  };
  const client = {
    multiSearch: async (request: { federation?: unknown; queries?: { indexUid: string; q?: string }[] }) => {
      if (request.federation) {
        return {
          hits: [
            {
              ...page,
              _formatted: { text: { part_0: "Related around one vehicle." } },
            },
          ],
        };
      }
      return {
        results: (request.queries ?? []).map((query) => ({
          indexUid: query.indexUid,
          hits:
            query.indexUid === "pages" && query.q === "parking permit"
              ? [
                  {
                    ...page,
                    _formatted: {
                      text: { part_0: "Commuting undergraduates may buy only a full academic year permit." },
                    },
                  },
                ]
              : [],
        })),
      };
    },
  } as unknown as SearchClient;

  const out = await search({ query: "parking permit one month", type: "page", limit: 1 }, client);
  const [result] = out.results as { excerpt?: string }[];
  expect(result.excerpt).toContain("Related around one vehicle");
  expect(result.excerpt).toContain("full academic year permit");
});

it("retries a typed search without free text while keeping filters and sort", async () => {
  const calls: { index: string; query: string; opts?: { filter?: string; sort?: string[] } }[] = [];
  const client = {
    index: (name: string) => ({
      search: async (query: string, opts?: { filter?: string; sort?: string[] }) => {
        calls.push({ index: name, query, opts });
        if (name === "course_sessions") {
          return {
            hits:
              query === ""
                ? [
                    {
                      code: "CPSC_V 310",
                      subject: "CPSC_V",
                      number: "310",
                      level: 300,
                      title: "Algorithms",
                      credits: 3,
                      session: "2025W",
                      average: 80,
                      reported: 120,
                      buckets: {},
                    },
                  ]
                : [],
            estimatedTotalHits: query === "" ? 1 : 0,
          };
        }
        return { hits: [], estimatedTotalHits: 0 };
      },
      getSettings: async () => ({ pagination: { maxTotalHits: 1000 } }),
    }),
    multiSearch: async () => ({ hits: [], results: [] }),
  } as unknown as SearchClient;

  const out = await search(
    {
      query: "300-level CPSC course highest average",
      type: "course",
      filter: "subject:CPSC level:300",
      sort: "average_desc",
    },
    client,
  );
  expect(calls.map(({ index, query }) => ({ index, query }))).toEqual([
    { index: "course_sessions", query: "300 level CPSC highest average" },
    { index: "course_sessions", query: "" },
  ]);
  for (const call of calls) {
    expect(call.opts?.filter).toContain("subject = 'CPSC_V'");
    expect(call.opts?.filter).toContain("level = 300");
    expect(call.opts?.sort).toEqual(["average:desc"]);
  }
  expect(out.results).toEqual([expect.objectContaining({ ref: "c:CPSC 310", grade_avg: 80 })]);
  expect(out.note).toBe("No records matched the query words; results use only the filter and sort.");
  expect(out.pages).toBeUndefined();
});

it("rejects unsupported filters instead of searching with an empty query", async () => {
  const queries: string[] = [];
  const pageClient = {
    multiSearch: async (request: { federation?: unknown; queries?: { q?: string }[] }) => {
      if (request.queries) queries.push(...request.queries.map((query) => query.q ?? ""));
      return request.federation ? { hits: [] } : { results: [] };
    },
  } as unknown as SearchClient;
  const page = await search(
    { query: "no such page", type: "page", filter: "category:parking", sort: "average_desc" },
    pageClient,
  );
  expect(page.error).toBeTruthy();
  expect(queries).not.toContain("");

  const typedQueries: string[] = [];
  const typedClient = {
    index: () => ({
      search: async (query: string) => {
        typedQueries.push(query);
        return { hits: [], estimatedTotalHits: 0 };
      },
      getSettings: async () => ({ pagination: { maxTotalHits: 1000 } }),
    }),
    multiSearch: async () => ({ hits: [], results: [] }),
  } as unknown as SearchClient;
  await search({ query: "no such course", type: "course" }, typedClient);
  expect(typedQueries).toEqual(["such"]);

  const person = await search({ query: "no such person", type: "person", filter: "subject:CPSC" }, typedClient);
  expect(person.error).toBeTruthy();
  expect(typedQueries).toEqual(["such"]);
});

it("adds related page matches beside a typed search result", async () => {
  const client = {
    index: (name: string) => ({
      search: async () => ({
        hits: name === "buildings" ? [{ code: "ICCS", name: "ICCS" }] : [],
      }),
      getSettings: async () => ({ pagination: { maxTotalHits: 1000 } }),
    }),
    multiSearch: async (request: { federation?: unknown }) =>
      request.federation
        ? {
            hits: [
              {
                _federation: { indexUid: "pages" },
                id: "iccs",
                title: "ICCS building",
                url: "https://example.invalid/iccs",
                _rankingScore: 0.9,
                _formatted: { text: "ICCS building information." },
              },
            ],
          }
        : { results: [] },
  } as unknown as SearchClient;

  const out = await search({ query: "ICCS", type: "building" }, client);
  expect((out.results as { ref: string }[])[0].ref).toBe("b:ICCS");
  expect((out.pages as { ref: string }[])[0].ref).toBe("d:page/iccs");
  expect(out.note).toContain("Related pages matched too.");
});

it("does not say no matches when only related pages matched", async () => {
  const client = {
    index: () => ({
      search: async () => ({ hits: [], estimatedTotalHits: 0 }),
      getSettings: async () => ({ pagination: { maxTotalHits: 1000 } }),
    }),
    multiSearch: async (request: { federation?: unknown }) =>
      request.federation
        ? {
            hits: [
              {
                _federation: { indexUid: "pages" },
                id: "vet",
                title: "Vet clinic",
                url: "https://example.invalid/vet",
                _rankingScore: 0.9,
                _formatted: { text: "Vet clinic hours." },
              },
            ],
          }
        : { results: [] },
  } as unknown as SearchClient;

  const out = await search({ query: "vet clinic", type: "place" }, client);
  expect(out.results).toEqual([]);
  expect((out.pages as unknown[]).length).toBe(1);
  expect(out.note).toContain("No matching place records; related pages matched.");
  expect(out.note).not.toContain("No matches.");
});

it("keeps actionable cost errors and empty course datasets distinct", async () => {
  const client = {
    index: () => ({
      search: async () => ({ hits: [], estimatedTotalHits: 0 }),
      getSettings: async () => ({}),
    }),
    multiSearch: async (request: { federation?: unknown }) => (request.federation ? { hits: [] } : { results: [] }),
  } as unknown as SearchClient;

  await expect(
    search({ query: "Underwater Basket Weaving", type: "cost", filter: "kind:estimate" }, client),
  ).rejects.toThrow(/No published cost estimate/);
  const course = await search({ query: "zzzznotacourse", type: "course" }, client);
  expect(course.results).toEqual([]);
  expect(course.note).toContain("No matches.");
});

it("states the matched building alias beside its official code", async () => {
  const client = {
    index: (name: string) => ({
      getDocument: async () => {
        throw new Error("not a code");
      },
      search: async () => ({
        hits:
          name === "buildings"
            ? [
                {
                  code: "IBLC",
                  name: "Irving K. Barber Learning Centre",
                  aliases: ["IKB"],
                  lat: 1,
                  lon: 2,
                },
              ]
            : [],
      }),
      getSettings: async () => ({ pagination: { maxTotalHits: 1000 } }),
    }),
    multiSearch: async () => ({}),
  } as unknown as SearchClient;

  const out = await search({ query: "IKB", type: "building" }, client);
  expect(out.results).toEqual([expect.objectContaining({ ref: "b:IBLC", code: "IBLC", matched_alias: "IKB" })]);
});

it("strips question words from a typed building lookup", async () => {
  const queries: string[] = [];
  const client = {
    index: () => ({
      getDocument: async () => {
        throw new Error("not a code");
      },
      search: async (query: string) => {
        queries.push(query);
        return {
          hits: query === "Nest" ? [{ code: "NEST", name: "AMS Student Nest", aliases: [], lat: 1, lon: 2 }] : [],
        };
      },
    }),
  } as unknown as SearchClient;

  const out = await search({ query: "Where's the Nest?", type: "building" }, client);
  expect(out.results).toEqual([expect.objectContaining({ ref: "b:NEST", code: "NEST" })]);
  expect(queries).toContain("Nest");
});

it("includes food outlets in untyped search probes", async () => {
  const queried: string[] = [];
  const client = {
    multiSearch: async (request: { federation?: unknown; queries?: { indexUid: string; q?: string }[] }) => {
      if (request.federation) return { hits: [] };
      return {
        results: (request.queries ?? []).map((q) => {
          queried.push(q.indexUid);
          return q.indexUid === "food" && q.q === "sushi"
            ? {
                indexUid: "food",
                hits: [{ id: "7", name: "Honour Roll", text: "Fresh sushi and rolls.", _rankingScore: 0.8 }],
              }
            : { indexUid: q.indexUid, hits: [] };
        }),
      };
    },
  } as unknown as SearchClient;

  const out = await search({ query: "sushi" }, client);
  expect(queried).toContain("food");
  expect(out.results as { ref: string }[]).toContainEqual(expect.objectContaining({ ref: "f:7" }));
});

it("returns a short multi-part page whole and lists parts when the page is longer", async () => {
  const getDocument = vi.fn(async () => ({
    title: "Guide",
    url: "https://example.invalid/guide",
    text: "# One\nfirst answer\n## Two\nsecond answer",
  }));
  const client = { index: () => ({ getDocument }) } as unknown as SearchClient;

  const short = await get("d:page/guide", undefined, client);
  expect(short).toMatchObject({ ref: "d:page/guide", title: "Guide" });
  expect(short.text).toContain("first answer");
  expect(short.text).toContain("second answer");
  expect(short.parts).toBeUndefined();

  const sections = Array.from({ length: 13 }, (_, i) => `# Section ${i}\n${"word ".repeat(550)}marker-${i}`);
  getDocument.mockResolvedValue({ title: "Long", url: "https://example.invalid/long", text: sections.join("\n") });
  const long = await get("d:page/long", undefined, client);
  expect(long.text).toContain("Section 0");
  expect(long.text).not.toContain("marker-12");
  expect(long.parts).toContain("Section 12");
  expect(String(long.note)).toContain("longer than one result");
  const last = await get("d:page/long", "Section 12", client);
  expect(last.text).toContain("marker-12");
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
  expect(keywords("drop-in help centre physics undergrads")).toBe("drop help centre physics undergrads");
  expect(keywords("What's the class average in CPSC 110?")).toBe("class average CPSC 110");
  expect(keywords("UBC Vancouver machine learning courses")).toBe("machine learning");
  expect(keywords("Don't miss the U-Pass deadline")).toBe("miss U Pass deadline");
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

it("reranks untyped results with focused entity probes and collapses duplicate pages", async () => {
  const requests: unknown[] = [];
  const client = {
    multiSearch: async (request: {
      federation?: unknown;
      queries?: { indexUid: string; q?: string; matchingStrategy?: string }[];
    }) => {
      requests.push(request);
      if (request.federation) {
        return {
          hits: [
            {
              _federation: { indexUid: "documents" },
              original_id: "doc-1",
              title: "Campus overview",
              source_url: "https://example.invalid/overview",
              content_sha256: "hash-a",
              _rankingScore: 0.95,
              _formatted: { search_sections: { part_0: "campus overview" } },
            },
            {
              _federation: { indexUid: "pages" },
              id: "legacy-1",
              title: "Campus overview",
              url: "https://example.invalid/overview",
              _rankingScore: 0.94,
              _formatted: { text: "campus overview" },
            },
          ],
        };
      }
      return {
        results: (request.queries ?? []).map((q) =>
          q.indexUid === "courses" && q.q === "CPSC 221" && q.matchingStrategy === "all"
            ? {
                indexUid: "courses",
                hits: [
                  {
                    code: "CPSC_V 221",
                    title: "Basic Algorithms and Data Structures",
                    description: "Algorithms and data structures",
                    _rankingScore: 0.82,
                  },
                ],
              }
            : { indexUid: q.indexUid, hits: [] },
        ),
      };
    },
  } as unknown as SearchClient;

  const out = await search({ query: "prerequisites CPSC 221" }, client);
  const results = out.results as { ref: string }[];
  expect(results[0].ref).toBe("c:CPSC 221");
  expect(results.filter((result) => result.ref.startsWith("d:"))).toHaveLength(1);
  const probes = requests
    .map(
      (request) =>
        request as { federation?: unknown; queries?: { indexUid: string; q?: string; matchingStrategy?: string }[] },
    )
    .filter((request) => !request.federation && request.queries?.some((query) => query.indexUid === "courses"));
  expect(probes).toHaveLength(1);
  expect(probes[0].queries).toContainEqual(
    expect.objectContaining({ indexUid: "courses", q: "CPSC 221", matchingStrategy: "all" }),
  );
});

it("bounds the base page query and keeps base hits when a focused probe fails", async () => {
  const requests: unknown[] = [];
  const client = {
    multiSearch: async (request: {
      federation?: unknown;
      queries?: { indexUid: string; q?: string; matchingStrategy?: string }[];
    }) => {
      requests.push(request);
      if (request.federation) {
        return {
          hits: [
            {
              _federation: { indexUid: "pages" },
              id: "page-1",
              title: "Parking permits",
              url: "https://example.invalid/parking",
              _rankingScore: 0.9,
              _formatted: { text: "campus parking permit rules" },
            },
          ],
        };
      }
      if (request.queries?.every((query) => query.indexUid === "documents" || query.indexUid === "pages")) {
        throw new Error("probe unavailable");
      }
      return { results: [] };
    },
  } as unknown as SearchClient;

  const out = await search({ query: "What campus parking permit rules apply?" }, client);
  expect((out.results as { ref: string }[])[0].ref).toBe("d:page/page-1");
  const base = requests.find((request) => (request as { federation?: unknown }).federation) as {
    queries: { q?: string }[];
  };
  expect(base.queries[0].q).toBe("campus parking permit rules");
  expect(String(out.note)).toContain("Some page probes failed");
});

it("pages through page results beyond the base pool and reports past-end offsets", async () => {
  const all = Array.from({ length: 80 }, (_, i) => ({
    id: i,
    title: `Testing page ${i}`,
    text: "testing",
    url: `https://example.com/${i}`,
  }));
  const limits: number[] = [];
  const client = {
    multiSearch: async (request: { federation?: { limit: number } }) => {
      if (!request.federation) return { results: [] };
      limits.push(request.federation.limit);
      return {
        hits: all.slice(0, request.federation.limit).map((hit) => ({ ...hit, _formatted: { text: hit.text } })),
        estimatedTotalHits: all.length,
      };
    },
  } as unknown as SearchClient;

  const page = await search({ query: "testing", type: "page", offset: 60, limit: 5 }, client);
  expect(limits).toContain(66);
  expect((page.results as unknown[]).length).toBe(5);
  expect(page.more).toBe("offset 65");

  const past = await search({ query: "testing", type: "page", offset: 80, limit: 5 }, client);
  expect(past.results).toEqual([]);
  expect(String(past.note)).toContain("Offset 80 is past the 80 matches returned");
  expect(String(past.note)).not.toContain("No matches");
});

it("errors instead of returning no matches when page probes fail with no base hits", async () => {
  const client = {
    multiSearch: async (request: { federation?: unknown; queries?: { indexUid: string }[] }) => {
      if (request.federation) return { hits: [] };
      if (request.queries?.some((query) => query.indexUid === "documents" || query.indexUid === "pages"))
        throw new Error("probe unavailable");
      return { results: [] };
    },
  } as unknown as SearchClient;
  await expect(search({ query: "parking permit rules apply campus" }, client)).rejects.toThrow("probe unavailable");
});

it("reports an error instead of no matches when both untyped search lanes fail", async () => {
  const client = {
    multiSearch: async () => {
      throw new Error("search unavailable");
    },
  } as unknown as SearchClient;
  await expect(search({ query: "parking permit" }, client)).rejects.toThrow("search unavailable");
});

it("marks untyped results incomplete when one search lane fails", async () => {
  const client = {
    multiSearch: async (request: { federation?: unknown }) => {
      if (request.federation) throw new Error("pages unavailable");
      return {
        results: [
          {
            indexUid: "buildings",
            hits: [{ code: "ICCS", name: "ICICS", aliases: [], lat: 49.26, lon: -123.25 }],
          },
        ],
      };
    },
  } as unknown as SearchClient;
  const out = await search({ query: "parking permit" }, client);
  expect((out.results as { ref: string }[])[0].ref).toBe("b:ICCS");
  expect(String(out.note)).toContain("Some search sources failed");
});

it("searches programs with focused query windows and ranks name matches first", async () => {
  const queries: string[] = [];
  const programs = [
    { id: 609, name: "Cognitive Systems (BSc)", summary: "cognition", degrees: ["Bachelor of Science"], url: "" },
    { id: 623, name: "Computer Science (BSc)", summary: "computing", degrees: ["Bachelor of Science"], url: "" },
  ];
  const client = {
    index: (name: string) => ({
      search: async (query: string) => {
        if (name !== "admission_programs") return { hits: [] };
        queries.push(query);
        return { hits: query.toLowerCase().includes("computer science") ? programs : [] };
      },
    }),
    multiSearch: async () => ({ hits: [], results: [] }),
  } as unknown as SearchClient;

  const out = await search(
    { query: "What high school courses do I need from BC to get into Computer Science BSc?", type: "program" },
    client,
  );
  expect(queries).toContain("Computer Science BSc");
  expect((out.results as { ref: string }[])[0].ref).toBe("g:623");
});

it("drops program hits that share no meaningful word with the query", async () => {
  const client = {
    index: () => ({
      search: async () => ({
        hits: [
          {
            id: 1,
            name: "Anthropology",
            summary: "Explore societies",
            degrees: ["Bachelor of Arts"],
            url: "",
          },
          {
            id: 2,
            name: "Computer Science",
            summary: "Computing",
            degrees: ["Bachelor of Science"],
            url: "",
          },
        ],
      }),
    }),
    multiSearch: async () => ({ hits: [], results: [] }),
  } as unknown as SearchClient;

  const out = await search({ query: "Bachelor of Wizardry tuition", type: "program" }, client);
  expect(out.results).toEqual([]);
  expect(out.note).toContain("No matches.");
});

it("filters program hits by the requested degree even when the search returns extras", async () => {
  const programs = [
    { id: 621, name: "Computer Science (BA)", summary: "computing", degrees: ["Bachelor of Arts"], url: "" },
    { id: 623, name: "Computer Science (BSc)", summary: "computing", degrees: ["Bachelor of Science"], url: "" },
  ];
  const queries: { query: string; filter?: string }[] = [];
  const client = {
    index: (name: string) => ({
      search: async (query: string, opts?: { filter?: string }) => {
        if (name !== "admission_programs") return { hits: [] };
        queries.push({ query, filter: opts?.filter });
        return { hits: programs };
      },
    }),
    multiSearch: async () => ({ hits: [], results: [] }),
  } as unknown as SearchClient;

  const matched = await search(
    { query: "Computer Science", type: "program", filter: 'degree:"Bachelor of Science"' },
    client,
  );
  expect((matched.results as { ref: string }[]).map((result) => result.ref)).toEqual(["g:623"]);
  expect(queries.length).toBeGreaterThan(0);
  expect(queries.every((call) => call.filter?.includes("Bachelor of Science"))).toBe(true);

  const unmatched = await search(
    { query: "Computer Science", type: "program", filter: 'degree:"Bachelor of Fine Arts"' },
    client,
  );
  expect(unmatched.results).toEqual([]);
  expect(String(unmatched.note)).not.toContain("results use only");
});
