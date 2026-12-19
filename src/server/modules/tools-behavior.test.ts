import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchClient } from "../core/types";
import { prereqModule } from "../prereq/agent-tool";
import { admissions } from "./admissions";
import { buildings } from "./buildings";
import { calendar } from "./calendar";
import { costs } from "./costs";
import { courses } from "./courses";
import { categorySlug, events } from "./events";
import { food } from "./food";
import { pages } from "./pages";
import { people } from "./people";
import { places } from "./places";
import { spaces } from "./spaces";
import { createWidgetsModule } from "./widgets";

/**
 * A SearchClient whose every index serves canned hits and documents, honoring
 * the filter subset the tools emit: `field = 'x'`, `field = x`, `field >= x`,
 * `field IS NULL`, and AND-combinations. `search` records the options passed,
 * and can return `_formatted` for highlight-paging tools when the fixture sets
 * it. Tracks per-index call counts so tests can assert routing.
 */
function fakeSearch(
  data: Record<string, unknown[]>,
  caps: Record<string, number> = {},
): SearchClient & {
  calls: () => Record<string, number>;
  searchCalls: () => { index: string; query: string; options?: Record<string, unknown> }[];
} {
  const callCounts: Record<string, number> = {};
  const recordedSearches: { index: string; query: string; options?: Record<string, unknown> }[] = [];
  const docs = new Map<string, Record<string, unknown>>();
  for (const [idx, arr] of Object.entries(data)) {
    for (const d of arr) {
      const id = (d as Record<string, unknown>).id as string | undefined;
      if (id) docs.set(`${idx}/${id}`, d);
    }
  }
  return {
    calls: () => ({ ...callCounts }),
    searchCalls: () => recordedSearches,
    index: (name: string) => {
      callCounts[name] = (callCounts[name] ?? 0) + 1;
      const getDocument = async (id: string) => {
        const d = docs.get(`${name}/${id}`);
        if (!d) throw new Error(`document ${name}/${id} not found`);
        return d;
      };
      return {
        getDocument,
        getSettings: async () => ({ pagination: { maxTotalHits: caps[name] ?? 1000 } }),
        search: async (_q: string, opts?: Record<string, unknown>) => {
          recordedSearches.push({ index: name, query: _q, options: opts });
          const filter = String(opts?.filter ?? "");
          const filterOk = (h: unknown): boolean => {
            if (!filter) return true;
            return matchClauseDocs(h as Record<string, unknown>, filter);
          };
          let hits = (data[name] ?? []).filter(filterOk);
          // Loose relevance pass: when no filter is given, match the query text
          // against the doc's textual fields so unknown-building lookups return
          // nothing rather than every document.
          if (!filter) {
            const needle = _q.trim().toLowerCase();
            if (needle) {
              hits = hits.filter((h) => {
                const d = h as Record<string, unknown>;
                return [d.code, d.name, d.title, d.program, d.program_slug, d.item, d.room, d.location]
                  .filter((v): v is string => typeof v === "string")
                  .some((v) => v.toLowerCase().includes(needle));
              });
            }
          }
          const sortOpt = opts?.sort as string[] | undefined;
          if (sortOpt?.includes("code:asc")) {
            hits = [...hits].sort((a, b) =>
              String((a as Record<string, unknown>).code).localeCompare(String((b as Record<string, unknown>).code)),
            );
          }
          const limit = Number(opts?.limit ?? hits.length);
          const offset = Number(opts?.offset ?? 0);
          const effectiveLimit = Math.min(
            Number.isFinite(limit) ? limit : hits.length,
            caps[name] ?? Number.POSITIVE_INFINITY,
          );
          const cap = caps[name] ?? Number.POSITIVE_INFINITY;
          const sliced = offset >= cap ? [] : hits.slice(offset, Math.min(offset + effectiveLimit, cap));
          const base = { estimatedTotalHits: Math.min(hits.length, cap) };
          if (opts?.hitsPerPage === 0) {
            return { hits: [], totalHits: hits.length };
          }
          if ((opts?.attributesToHighlight as string[] | undefined)?.includes("text")) {
            return {
              ...base,
              hits: sliced.map((h) => ({
                ...(h as object),
                _formatted: { text: `...${String((h as Record<string, unknown>).text ?? "")}...` },
              })),
            };
          }
          return { ...base, hits: sliced };
        },
      };
    },
  } as unknown as SearchClient & { calls: () => Record<string, number> };
}

/** Applies an AND-composed filter string (`a = 'x' AND b >= 2 AND c IS NULL`)
 *  to a single document. */
function matchClauseDocs(doc: Record<string, unknown>, filter: string): boolean {
  const clauses = filter.split(" AND ");
  return clauses.every((clause) => matchClause(doc, clause));
}

function matchClause(doc: Record<string, unknown>, clause: string): boolean {
  const isNull = clause.match(/^(\w+) IS NULL$/);
  if (isNull) {
    const v = doc[isNull[1]];
    return v === null || v === undefined || v === "";
  }
  const geStr = clause.match(/^(\w+) >= '([^']+)'$/);
  if (geStr) {
    const v = doc[geStr[1]];
    if (typeof v !== "string") return false;
    return v >= geStr[2];
  }
  const leStr = clause.match(/^(\w+) <= '([^']+)'$/);
  if (leStr) {
    const v = doc[leStr[1]];
    if (typeof v !== "string") return false;
    return v <= leStr[2];
  }
  const le = clause.match(/^(\w+) <= ([\d.]+)$/);
  if (le) {
    const v = doc[le[1]];
    return typeof v === "number" && v <= Number(le[2]);
  }
  const ge = clause.match(/^(\w+) >= ([\d.]+)$/);
  if (ge) {
    const v = doc[ge[1]];
    return typeof v === "number" && v >= Number(ge[2]);
  }
  const inList = clause.match(/^(\w+) IN (\[.*\])$/);
  if (inList) {
    const values = [...inList[2].matchAll(/'((?:\\'|[^'])*)'/g)].map(([, value]) => value.replace(/\\'/g, "'"));
    return values.includes(String(doc[inList[1]]));
  }
  const eq = clause.match(/^(\w+) = '?([^']*)'?$/);
  if (eq) {
    const raw = eq[2];
    const want = raw.startsWith('"') ? JSON.parse(raw) : raw.replace(/'/g, "");
    const v = doc[eq[1]];
    if (Array.isArray(v)) return v.map(String).includes(want);
    if (v === null || v === undefined) return false;
    return String(v) === want;
  }
  return false;
}

/** Minimal doc factory for course fixtures. */
function course(code: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const [subject, number] = code.split(" ");
  return {
    id: code.replace(" ", "_"),
    code,
    subject,
    number,
    level: Number(`${number.match(/\d/)?.[0]}00`),
    title: `Course ${code}`,
    description: "desc",
    credits: 3,
    prerequisite: null,
    corequisite: null,
    sections: [],
    terms: ["2026-27 Winter Term 1"],
    ...overrides,
  };
}

const courseFixture: Record<string, unknown[]> = {
  courses: [
    course("CPSC_V 110", { credits: 4, prerequisite: null }),
    course("CPSC_V 210", { credits: 3, prerequisite: null }),
    course("CPSC_V 310", { credits: 3, prerequisite: "CPSC_V 210" }),
    course("ENGL_V 100", { subject: "ENGL_V", number: "100", level: 100, credits: 3, prerequisite: null }),
  ],
};

describe("find_courses", () => {
  it("validates grade bounds and filters session averages", async () => {
    const search = fakeSearch({
      course_sessions: [
        { code: "CPSC 110", subject: "CPSC", number: "110", session: "2025W", average: 81, reported: 10 },
        { code: "CPSC 210", subject: "CPSC", number: "210", session: "2025W", average: 65, reported: 10 },
      ],
    });
    const tool = courses.tools.find((entry) => entry.spec.name === "find_courses")!;

    const result = (await tool.execute({ session: "2025W", min_grade_avg: 70, max_grade_avg: 85 }, search)) as {
      courses: { code: string }[];
    };
    expect(result.courses.map(({ code }) => code)).toEqual(["CPSC 110"]);
    await expect(tool.execute({ min_grade_avg: Number.NaN }, search)).rejects.toThrow("finite numbers");
    await expect(tool.execute({ min_grade_avg: 80, max_grade_avg: 70 }, search)).rejects.toThrow(
      "minimum at or below maximum",
    );
  });

  it("applies faculty filters to pooled grade ranking candidates", async () => {
    const search = fakeSearch({
      courses: [course("CPSC_V 110"), course("CPSC_V 210")],
      course_sessions: [
        { code: "CPSC 110", session: "2025W", faculty: "Science" },
        { code: "CPSC 210", session: "2025W", faculty: "Applied Science" },
      ],
      grades: [
        { subject: "CPSC", course: "110", year: 2025, enrolled: 10, avg: 80 },
        { subject: "CPSC", course: "210", year: 2025, enrolled: 10, avg: 90 },
      ],
    });
    const tool = courses.tools.find((entry) => entry.spec.name === "find_courses")!;

    const result = (await tool.execute({ faculty: "Science", sort: "grade_avg_desc", min_grade_avg: 70 }, search)) as {
      courses: { code: string; grade_avg: number }[];
    };

    expect(result.courses.map(({ code }) => code)).toEqual(["CPSC_V 110"]);
    expect(search.calls().course_sessions).toBeGreaterThan(0);
  });

  it("uses normalized, quoted course codes when joining faculty matches", async () => {
    const search = fakeSearch({
      courses: [course("CPSC_V 110"), course("CPSC_V 210")],
      course_sessions: [
        { code: "CPSC 110", session: "2025W", faculty: "Faculty of Science" },
        { code: "CPSC 210", session: "2025W", faculty: "Applied Science" },
      ],
      grades: [
        { subject: "CPSC", course: "110", year: 2025, enrolled: 10, avg: 80 },
        { subject: "CPSC", course: "210", year: 2025, enrolled: 10, avg: 90 },
      ],
    });
    const tool = courses.tools.find((entry) => entry.spec.name === "find_courses")!;

    const result = (await tool.execute({ faculty: "Faculty of Science", sort: "grade_avg_desc" }, search)) as {
      courses: { code: string }[];
    };

    expect(search.searchCalls()).toContainEqual({
      index: "course_sessions",
      query: "",
      options: expect.objectContaining({
        filter: "session = '2025W' AND faculty = 'Faculty of Science' AND code IN ['CPSC 110', 'CPSC 210']",
      }),
    });
    expect(result.courses.map(({ code }) => code)).toEqual(["CPSC_V 110"]);
  });

  it("escapes faculty filter values when joining pooled grade candidates", async () => {
    const faculty = "Faculty O'\"Science\\";
    const search = fakeSearch({
      courses: [course("CPSC_V 110")],
      course_sessions: [{ code: "CPSC 110", session: "2025W", faculty: "Faculty of Science" }],
    });
    const tool = courses.tools.find((entry) => entry.spec.name === "find_courses")!;

    await expect(tool.execute({ faculty, sort: "grade_avg_desc" }, search)).rejects.toThrow("No courses matched");

    expect(
      search.searchCalls().find(({ index, options }) => index === "course_sessions" && options?.hitsPerPage !== 0),
    ).toMatchObject({
      options: expect.objectContaining({
        filter: "session = '2025W' AND faculty = 'Faculty O\\'\"Science' AND code IN ['CPSC 110']",
      }),
    });
  });

  it("keeps faculty matches beyond the first pooled page", async () => {
    const catalogue = Array.from({ length: 205 }, (_, index) => course(`CPSC_V ${String(100 + index)}`));
    const last = course("CPSC_V 999");
    catalogue.push(last);
    const grades = [{ subject: "CPSC", course: "999", year: 2025, enrolled: 10, avg: 99 }];
    const search = fakeSearch({
      courses: catalogue,
      course_sessions: [{ code: "CPSC 999", session: "2025W", faculty: 'Faculty "A"' }],
      grades,
    });
    const tool = courses.tools.find((entry) => entry.spec.name === "find_courses")!;

    const result = (await tool.execute({ faculty: 'Faculty "A"', sort: "grade_avg_desc", limit: 5 }, search)) as {
      courses: { code: string; grade_avg: number }[];
      note?: string;
    };

    expect(result.courses.map(({ code, grade_avg }) => [code, grade_avg])).toEqual([["CPSC_V 999", 99]]);
    expect(result.note).toBeUndefined();
    expect(search.calls().course_sessions).toBeGreaterThan(1);
  });

  it("joins faculty matches across bounded code batches", async () => {
    const catalogue = Array.from({ length: 200 }, (_, index) => course(`CPSC_V ${String(100 + index)}`));
    const search = fakeSearch({
      courses: catalogue,
      course_sessions: [
        { code: "CPSC 198", session: "2025W", faculty: "Science" },
        { code: "CPSC 199", session: "2025W", faculty: "Science" },
      ],
      grades: [
        { subject: "CPSC", course: "198", year: 2025, enrolled: 10, avg: 88 },
        { subject: "CPSC", course: "199", year: 2025, enrolled: 10, avg: 89 },
      ],
    });
    const tool = courses.tools.find((entry) => entry.spec.name === "find_courses")!;

    const result = (await tool.execute({ faculty: "Science", sort: "grade_avg_desc" }, search)) as {
      courses: { code: string; grade_avg: number }[];
    };

    expect(result.courses.map(({ code }) => code)).toEqual(["CPSC_V 199", "CPSC_V 198"]);
    const joinCalls = search
      .searchCalls()
      .filter(({ index, options }) => index === "course_sessions" && options?.hitsPerPage !== 0);
    expect(joinCalls).toHaveLength(2);
    expect(
      joinCalls.map(({ options }) => {
        const filter = String(options?.filter ?? "");
        return filter.match(/code IN \[(.*)\]/)?.[1].split(", ").length;
      }),
    ).toEqual([100, 100]);
  });

  it("accepts faculty matches exactly at the session index result cap", async () => {
    const search = fakeSearch(
      {
        courses: [course("CPSC_V 198"), course("CPSC_V 199")],
        course_sessions: [
          { code: "CPSC 198", session: "2025W", faculty: "Science" },
          { code: "CPSC 199", session: "2025W", faculty: "Science" },
        ],
        grades: [
          { subject: "CPSC", course: "198", year: 2025, enrolled: 10, avg: 88 },
          { subject: "CPSC", course: "199", year: 2025, enrolled: 10, avg: 89 },
        ],
      },
      { course_sessions: 2 },
    );
    const tool = courses.tools.find((entry) => entry.spec.name === "find_courses")!;

    const result = (await tool.execute({ faculty: "Science", sort: "grade_avg_desc" }, search)) as {
      courses: { code: string; grade_avg: number }[];
      note?: string;
    };
    expect(result.courses.map(({ code }) => code)).toEqual(["CPSC_V 199", "CPSC_V 198"]);
    expect(result.note).toBeUndefined();
    expect(search.calls().grades).toBeGreaterThan(0);
  });

  it("rejects faculty matches above the session index result cap", async () => {
    const search = fakeSearch(
      {
        courses: [course("CPSC_V 198"), course("CPSC_V 199"), course("CPSC_V 200")],
        course_sessions: [
          { code: "CPSC 198", session: "2025W", faculty: "Science" },
          { code: "CPSC 199", session: "2025W", faculty: "Science" },
          { code: "CPSC 200", session: "2025W", faculty: "Science" },
        ],
        grades: [
          { subject: "CPSC", course: "198", year: 2025, enrolled: 10, avg: 88 },
          { subject: "CPSC", course: "199", year: 2025, enrolled: 10, avg: 89 },
          { subject: "CPSC", course: "200", year: 2025, enrolled: 10, avg: 90 },
        ],
      },
      { course_sessions: 2 },
    );
    const tool = courses.tools.find((entry) => entry.spec.name === "find_courses")!;

    await expect(tool.execute({ faculty: "Science", sort: "grade_avg_desc" }, search)).rejects.toThrow(
      "Faculty course matches exceed the session index result cap",
    );
    const joinCalls = search
      .searchCalls()
      .filter(({ index, options }) => index === "course_sessions" && options?.hitsPerPage !== 0);
    expect(joinCalls).toHaveLength(1);
    expect(joinCalls[0].options).toMatchObject({ limit: 2, offset: 0 });
    expect(search.calls().grades).toBeUndefined();
  });

  it("sorts session-index fallback by course code", async () => {
    const search = fakeSearch({
      course_sessions: [
        { code: "CPSC 210", subject: "CPSC", number: "210", session: "2025W", average: 70, reported: 10 },
        { code: "CPSC 110", subject: "CPSC", number: "110", session: "2025W", average: 80, reported: 10 },
      ],
    });
    const tool = courses.tools.find((entry) => entry.spec.name === "find_courses")!;

    const result = (await tool.execute({ session: "2025W", sort: "code" }, search)) as {
      courses: { code: string }[];
    };
    expect(result.courses.map(({ code }) => code)).toEqual(["CPSC 110", "CPSC 210"]);
  });

  it("filters on level, credits, and has_no_prereqs", async () => {
    const search = fakeSearch(courseFixture);
    const tool = courses.tools.find((t) => t.spec.name === "find_courses")!;
    const out = (await tool.execute({ level: 100, credits: 3, has_no_prereqs: true }, search)) as {
      courses: { code: string }[];
    };
    expect(out.courses.map((c) => c.code)).toEqual(["ENGL_V 100"]);
  });

  it("sorts by grade_avg_desc and joins grade averages", async () => {
    const search = fakeSearch({
      ...courseFixture,
      grades: [
        { subject: "CPSC", course: "110", year: 2025, enrolled: 10, avg: 60 },
        { subject: "CPSC", course: "210", year: 2025, enrolled: 10, avg: 80 },
        { subject: "CPSC", course: "310", year: 2025, enrolled: 10, avg: 70 },
      ],
    });
    const tool = courses.tools.find((t) => t.spec.name === "find_courses")!;
    const out = (await tool.execute({ subject: "CPSC", has_no_prereqs: true, sort: "grade_avg_desc" }, search)) as {
      courses: { code: string; grade_avg: number }[];
    };
    expect(out.courses.map((c) => c.code)).toEqual(["CPSC_V 210", "CPSC_V 110"]);
    expect(out.courses[0].grade_avg).toBe(80);
  });

  it("ranks a high-average course far down code order (regression: pool truncation)", async () => {
    // 210 candidates; the highest-average course is alphabetically LAST, so a
    // code-ordered candidate pool truncated at 200 would silently drop it.
    const coursesList: Record<string, unknown>[] = [];
    const grades: Record<string, unknown>[] = [];
    for (let i = 0; i < 210; i++) {
      const number = String(100 + i);
      coursesList.push(course(`CPSC_V ${number}`));
      grades.push({ subject: "CPSC", course: number, year: 2025, enrolled: 10, avg: 50 });
    }
    // Alphabetically last code wins the ranking.
    const number = "999";
    coursesList.push(course(`CPSC_V ${number}`));
    grades.push({ subject: "CPSC", course: number, year: 2025, enrolled: 10, avg: 99 });
    const search = fakeSearch({ courses: coursesList, grades });
    const tool = courses.tools.find((t) => t.spec.name === "find_courses")!;
    const out = (await tool.execute({ sort: "grade_avg_desc", limit: 5 }, search)) as {
      courses: { code: string; grade_avg: number }[];
    };
    expect(out.courses[0].code).toBe("CPSC_V 999");
    expect(out.courses[0].grade_avg).toBe(99);
  });

  it("reports when course results reach the search index cap", async () => {
    const catalogue = Array.from({ length: 1001 }, (_, index) => course(`CPSC_V ${String(100 + index)}`));
    const search = fakeSearch({ courses: catalogue }, { courses: 1000 });
    const tool = courses.tools.find((entry) => entry.spec.name === "find_courses")!;

    const result = (await tool.execute({ sort: "grade_avg_desc" }, search)) as { note?: string };

    expect(result.note).toContain("results may be incomplete");
    expect(search.searchCalls().filter(({ index }) => index === "courses")).toHaveLength(6);
  });

  it("reports when course results reach the candidate pool cap", async () => {
    const catalogue = Array.from({ length: 2001 }, (_, index) => course(`CPSC_V ${String(100 + index)}`));
    const search = fakeSearch({ courses: catalogue }, { courses: 3000 });
    const tool = courses.tools.find((entry) => entry.spec.name === "find_courses")!;

    const result = (await tool.execute({ sort: "grade_avg_desc" }, search)) as { note?: string };

    expect(result.note).toContain("results may be incomplete");
    expect(search.searchCalls().filter(({ index }) => index === "courses")).toHaveLength(10);
  });

  it("does not report truncation when a short final page proves the result set is complete", async () => {
    const catalogue = Array.from({ length: 999 }, (_, index) => course(`CPSC_V ${String(100 + index)}`));
    const search = fakeSearch({ courses: catalogue }, { courses: 1000 });
    const tool = courses.tools.find((entry) => entry.spec.name === "find_courses")!;

    const result = (await tool.execute({ sort: "grade_avg_desc" }, search)) as { note?: string };

    expect(result.note).toBeUndefined();
    expect(search.searchCalls().filter(({ index }) => index === "courses")).toHaveLength(5);
  });

  it("returns available_terms when a term filter is present", async () => {
    const search = fakeSearch({
      ...courseFixture,
      courses: [
        course("CPSC_V 110", { terms: ["2026-27 Winter Term 1", "2026 Summer Term 1"] }),
        course("CPSC_V 210", { terms: ["2026-27 Winter Term 1"] }),
      ],
    });
    const tool = courses.tools.find((t) => t.spec.name === "find_courses")!;
    const out = (await tool.execute({ subject: "CPSC", term: "2026-27 Winter Term 1" }, search)) as {
      available_terms?: string[];
    };
    expect(out.available_terms).toContain("2026-27 Winter Term 1");
    expect(out.available_terms).toContain("2026 Summer Term 1");
  });
});

describe("get_course", () => {
  it("returns grade_summary and grade_distribution when include_grades is set", async () => {
    const search = fakeSearch({
      courses: [course("CPSC_V 110", { prerequisite: null })],
      grades: [
        {
          subject: "CPSC",
          course: "110",
          year: 2025,
          enrolled: 10,
          avg: 80,
          median: 82,
          distribution: { "80-84": 6, "90-100": 4 },
        },
      ],
    });
    const tool = courses.tools.find((t) => t.spec.name === "get_course")!;
    const out = (await tool.execute({ course_code: "CPSC 110", include_grades: true }, search)) as {
      code: string;
      grade_avg: number;
      grade_summary?: { avg: number };
      grade_distribution?: { buckets: Record<string, number>; total_enrolled: number };
    };
    expect(out.code).toBe("CPSC_V 110");
    expect(out.grade_avg).toBe(80);
    expect(out.grade_summary?.avg).toBe(80);
    expect(out.grade_distribution?.buckets["80-84"]).toBe(6);
    expect(out.grade_distribution?.total_enrolled).toBe(10);
  });

  it("errors when the code is unknown", async () => {
    const tool = courses.tools.find((t) => t.spec.name === "get_course")!;
    await expect(tool.execute({ course_code: "NOPE 999" }, fakeSearch(courseFixture))).rejects.toThrow(
      /No course found/,
    );
  });
});

describe("get_costs", () => {
  const tuitionFixture = {
    tuition: [
      {
        program: "Bachelor of Science",
        program_slug: "bachelor-of-science",
        student_type: "domestic",
        cohort_year: 2026,
        cohort_rule: "exactly",
        unit: "per_credit",
        amount_cad: 150,
      },
    ],
  };

  it("routes kind tuition to the tuition lookup", async () => {
    const tool = costs.tools.find((t) => t.spec.name === "get_costs")!;
    const out = (await tool.execute(
      { kind: "tuition", program_slug: "bachelor-of-science", student_type: "domestic", cohort_year: 2026 },
      fakeSearch(tuitionFixture),
    )) as { kind: string; amount_cad: number; unit: string };
    expect(out.kind).toBe("tuition");
    expect(out.amount_cad).toBe(150);
    expect(out.unit).toBe("per_credit");
  });

  it("falls back to a fuzzy program-name match for tuition", async () => {
    const tool = costs.tools.find((t) => t.spec.name === "get_costs")!;
    // First slug query hits nothing, fuzzy search returns the real program.
    const fuzzy = {
      ...tuitionFixture,
      tuition: [...tuitionFixture.tuition],
    };
    const s2 = fakeSearch(fuzzy);
    const out = (await tool.execute(
      { kind: "tuition", program_slug: "science", student_type: "domestic", cohort_year: 2026 },
      s2,
    )) as { amount_cad: number };
    expect(out.amount_cad).toBe(150);
    // fuzzy path still needs SOME hit from the search; verify it didn't throw "No tuition"
  });

  it("returns found:false when tuition has no matching record and no fuzzy hit", async () => {
    const tool = costs.tools.find((t) => t.spec.name === "get_costs")!;
    const out = (await tool.execute(
      { kind: "tuition", program_slug: "bogus", student_type: "domestic", cohort_year: 2026 },
      fakeSearch({ tuition: [] }),
    )) as { kind: string; found: boolean; requested_program_slug: string };
    expect(out.kind).toBe("tuition");
    expect(out.found).toBe(false);
    expect(out.requested_program_slug).toBe("bogus");
  });

  it("returns no match when a tuition program name only partly matches another program", async () => {
    const tool = costs.tools.find((t) => t.spec.name === "get_costs")!;
    const out = (await tool.execute(
      { kind: "tuition", program_slug: "computer-science", student_type: "domestic", cohort_year: 2026 },
      fakeSearch({
        tuition: [
          {
            program: "Science",
            program_slug: "science",
            student_type: "domestic",
            cohort_year: 2026,
            cohort_rule: "exactly",
            unit: "per_credit",
            amount_cad: 150,
          },
        ],
      }),
    )) as { kind: string; found?: boolean; amount_cad?: number; requested_program_slug?: string };
    expect(out).toMatchObject({ kind: "tuition", found: false, requested_program_slug: "computer-science" });
    expect(out.amount_cad).toBeUndefined();
  });

  it("rejects zero-overlap and mixed program names instead of substituting another program", async () => {
    const tool = costs.tools.find((t) => t.spec.name === "get_costs")!;
    const tuition = fakeSearch({
      tuition: [
        {
          id: "cs",
          program: "Computer Science",
          program_slug: "computer-science",
          student_type: "domestic",
          cohort_year: 2026,
          cohort_rule: "exactly",
          unit: "per_credit",
          amount_cad: 150,
        },
      ],
    });
    for (const name of ["wizardry", "Computer Science and Wizardry"]) {
      const out = (await tool.execute(
        { kind: "tuition", program_slug: name, student_type: "domestic", cohort_year: 2026 },
        tuition,
      )) as { kind: string; found?: boolean; amount_cad?: number };
      expect(out.kind).toBe("tuition");
      expect(out.found).toBe(false);
      expect(out.amount_cad).toBeUndefined();
    }

    const estimates = fakeSearch({
      program_cost_estimates: [
        {
          id: "2",
          program: "Computer Science (BSc)",
          degrees: ["Bachelor of Science"],
          matched_by: null,
        },
      ],
    });
    for (const name of ["wizardry", "Computer Science and Wizardry"]) {
      await expect(tool.execute({ kind: "estimate", program: name }, estimates)).rejects.toThrow(
        /No published cost estimate/,
      );
    }
  });

  it("routes kind estimate and returns match_confidence", async () => {
    const tool = costs.tools.find((t) => t.spec.name === "get_costs")!;
    const out = (await tool.execute(
      { kind: "estimate", program: "Computer Science" },
      fakeSearch({
        program_cost_estimates: [
          { id: "1", program: "Computer Science", matched_by: "exact name", url: "", degrees: [], area: "" },
        ],
      }),
    )) as { kind: string; match_confidence: string | null };
    expect(out.kind).toBe("estimate");
    expect(out.match_confidence).toBe("exact name");
  });

  it("routes kind living and fees", async () => {
    const tool = costs.tools.find((t) => t.spec.name === "get_costs")!;
    const living = (await tool.execute(
      { kind: "living" },
      fakeSearch({ living_costs: [{ id: "housing", item: "housing", amount: 1200, basis: "per month" }] }),
    )) as { kind: string; living_costs: unknown[] };
    expect(living.kind).toBe("living");
    expect(living.living_costs.length).toBe(1);

    const fees = (await tool.execute(
      { kind: "fees", query: "U-Pass" },
      fakeSearch({ student_fees: [{ id: "upass", item: "U-Pass", amount: 180 }] }),
    )) as { kind: string; fees: unknown[] };
    expect(fees.kind).toBe("fees");
    expect(fees.fees.length).toBe(1);
  });

  it("keeps the student filter for fees while including general fees", async () => {
    const tool = costs.tools.find((t) => t.spec.name === "get_costs")!;
    const search = fakeSearch({
      student_fees: [
        { id: "intl", item: "U-Pass", student_type: "international", amount: 180 },
        { id: "dom", item: "U-Pass domestic", student_type: "domestic", amount: 90 },
        { id: "general", item: "U-Pass general", student_type: null, amount: 150 },
      ],
    });
    const out = (await tool.execute({ kind: "fees", query: "U-Pass", fees_student_type: "international" }, search)) as {
      fees: { id: string }[];
    };
    expect(out.fees.map((fee) => fee.id).sort()).toEqual(["general", "intl"]);
  });

  it("routes housing fees without changing cents, unknown amounts, or source conditions", async () => {
    const tool = costs.tools.find((t) => t.spec.name === "get_costs")!;
    const table = {
      id: "housing_page_example_table_0",
      source_record_id: "housing_page:example:table:0",
      campus: "vancouver",
      title: "Example House Fees",
      source_url: "https://housing.example.test/fees",
      retrieved_at: "2026-09-01T12:00:00Z",
      source_modified_at: "2026-08-01T12:00:00Z",
      record_sha256: "a".repeat(64),
      page_id: "housing_page:example",
      residence_ids: ["housing_residence:example"],
      table_index: 0,
      section_labels: [],
      source_context_required: true,
      values: [123456, null].map((amount_cents, index) => ({
        source_row: index + 1,
        source_column: 1,
        row_label: "Room",
        column_label: "Amount",
        period_label: "One term",
        amount_text: amount_cents === null ? "—" : "$1,234.56*",
        amount_cents,
        amount_basis: null,
        footnote_markers: amount_cents === null ? [] : ["*"],
      })),
    };
    const search = fakeSearch({ housing_fees: [table] });

    const out = await tool.execute({ kind: "housing", query: "Example House" }, search);

    expect(out).toMatchObject({
      kind: "housing",
      fee_tables: [
        {
          source_record_id: table.source_record_id,
          values: table.values,
          source_context_required: true,
          retrieved_at: table.retrieved_at,
          source_url: table.source_url,
        },
      ],
      total: 1,
      has_more: false,
    });
    expect(search.calls()).toEqual({ housing_fees: 1 });
    await expect(tool.execute({ kind: "housing" }, search)).rejects.toThrow(/query/i);
  });

  it("reports missing required params for tuition", async () => {
    const tool = costs.tools.find((t) => t.spec.name === "get_costs")!;
    await expect(tool.execute({ kind: "tuition", program_slug: "x" }, fakeSearch({}))).rejects.toThrow(/requires/);
  });

  it("fees requires a query", async () => {
    const tool = costs.tools.find((t) => t.spec.name === "get_costs")!;
    await expect(tool.execute({ kind: "fees" }, fakeSearch({}))).rejects.toThrow(/fees.*requires/);
  });

  it("resolves a plain-language estimate question to the best matching program", async () => {
    const tool = costs.tools.find((t) => t.spec.name === "get_costs")!;
    const out = (await tool.execute(
      { kind: "estimate", program: "Roughly what does first year tuition for the Computer Science BA cost?" },
      fakeSearch({
        program_cost_estimates: [
          {
            id: "1",
            program: "International Economics",
            degrees: ["Bachelor of International Economics"],
            matched_by: null,
          },
          { id: "2", program: "Computer Science (BSc)", degrees: ["Bachelor of Science"], matched_by: null },
          { id: "3", program: "Computer Science (BA)", degrees: ["Bachelor of Arts"], matched_by: "exact name" },
        ],
      }),
    )) as { program: string };
    expect(out.program).toBe("Computer Science (BA)");
  });

  it("resolves a degree program phrase to its tuition program", async () => {
    const tool = costs.tools.find((t) => t.spec.name === "get_costs")!;
    const out = (await tool.execute(
      { kind: "tuition", program_slug: "Bachelor of Science", student_type: "domestic", cohort_year: 2026 },
      fakeSearch({
        tuition: [
          {
            id: "arts",
            program: "Arts",
            program_slug: "arts",
            student_type: "domestic",
            cohort_year: 2026,
            cohort_rule: "exactly",
            unit: "per_credit",
            amount_cad: 120,
          },
          {
            id: "science",
            program: "Science",
            program_slug: "science",
            student_type: "domestic",
            cohort_year: 2026,
            cohort_rule: "exactly",
            unit: "per_credit",
            amount_cad: 150,
          },
        ],
      }),
    )) as { program: string; amount_cad: number };
    expect(out.program).toBe("Science");
    expect(out.amount_cad).toBe(150);
  });
});

describe("find_places", () => {
  it("routes category parking to the parking index", async () => {
    const tool = places.tools.find((t) => t.spec.name === "find_places")!;
    const search = fakeSearch({
      poi: [],
      parking: [{ id: "1", name: "Rose Garden", ev_charging: true, lat: 1, lon: 2 }],
    });
    const out = (await tool.execute({ category: "parking", ev_charging: true }, search)) as {
      parking?: unknown[];
    };
    expect(out.parking?.length).toBe(1);
    expect(search.calls().parking ?? 0).toBe(1);
    expect(search.calls().poi ?? 0).toBe(0);
  });

  it("queries the poi index for non-parking categories", async () => {
    const tool = places.tools.find((t) => t.spec.name === "find_places")!;
    const search = fakeSearch({
      poi: [{ id: "1", name: "Tim Hortons", service_type: "cafe", lat: 1, lon: 2 }],
      parking: [],
    });
    const out = (await tool.execute({ category: "cafe" }, search)) as { places?: unknown[] };
    expect(out.places?.length).toBe(1);
    expect(search.calls().poi ?? 0).toBe(1);
  });

  it("rejects parking flags without the parking category", async () => {
    const tool = places.tools.find((t) => t.spec.name === "find_places")!;
    const search = fakeSearch({ poi: [], parking: [] });
    await expect(tool.execute({ query: "cafe", ev_charging: true }, search)).rejects.toThrow(
      /Parking filters require category "parking"/,
    );
    expect(search.calls().poi ?? 0).toBe(0);
  });

  it("keeps both the keyword fallback note and the nearby approximation note", async () => {
    const tool = places.tools.find((t) => t.spec.name === "find_places")!;
    const poi = Array.from({ length: 500 }, (_, i) => ({
      id: `p${i}`,
      name: i === 0 ? "Fallback Place" : `Place ${i}`,
      lat: 49.26,
      lon: -123.25,
    }));
    const search = fakeSearch({
      poi,
      buildings: [{ id: "ICCS", code: "ICCS", name: "ICICS", aliases: [], lat: 49.26, lon: -123.25 }],
    });
    const out = (await tool.execute({ query: "zzzz", near_building: "ICCS", limit: 1 }, search)) as {
      note?: string;
      places?: unknown[];
    };
    expect(out.places).toHaveLength(1);
    expect(String(out.note)).toContain('No match for "zzzz"');
    expect(String(out.note)).toContain("Many matches exist");
  });
});

describe("find_study_spaces", () => {
  const spacesFixture = {
    study_spaces: [{ id: "s1", title: "AERL 120", building_code: "AERL", capacity: 30 }],
  };

  it("returns informal spaces with capacity sort", async () => {
    const tool = spaces.tools.find((t) => t.spec.name === "find_study_spaces")!;
    const out = (await tool.execute({ kind: "informal" }, fakeSearch(spacesFixture))) as {
      kind: string;
      spaces: unknown[];
    };
    expect(out.kind).toBe("informal");
    expect(out.spaces.length).toBe(1);
  });

  it("keeps building constraints instead of falling back to another building", async () => {
    const tool = spaces.tools.find((t) => t.spec.name === "find_study_spaces")!;
    const search = fakeSearch({
      buildings: [{ id: "IKB", code: "IKB", name: "Irving K. Barber Learning Centre", aliases: ["IKB"] }],
      study_spaces: [{ id: "s1", title: "AERL 120", building_code: "AERL", capacity: 30 }],
    });
    await expect(tool.execute({ query: "AERL", building: "IKB" }, search)).rejects.toThrow(/No study spaces matched/);
  });

  it("ingests only learning-space descriptions", () => {
    expect(spaces.indices.map((index) => index.index)).toEqual(["study_spaces"]);
  });
});

describe("find_programs", () => {
  it("searches programs and truncates summaries", async () => {
    const tool = admissions.tools.find((t) => t.spec.name === "find_programs")!;
    const out = (await tool.execute(
      { query: "computer science" },
      fakeSearch({
        admission_programs: [
          { id: 1, name: "Computer Science", summary: "x".repeat(400), degrees: ["BA"], url: "https://x" },
        ],
      }),
    )) as { programs: { summary: string }[] };
    expect(out.programs.length).toBe(1);
    expect(out.programs[0].summary.length).toBeLessThanOrEqual(300);
  });

  it("filters by degree", async () => {
    const tool = admissions.tools.find((t) => t.spec.name === "find_programs")!;
    const search = fakeSearch({
      admission_programs: [
        { id: 1, name: "CS", summary: "s", degrees: ["BA"], url: "" },
        { id: 2, name: "CS (BSc)", summary: "s", degrees: ["Bachelor of Science"], url: "" },
      ],
    });
    const out = (await tool.execute({ query: "cs", degree: "BA" }, search)) as {
      programs: { name: string }[];
    };
    expect(out.programs.map((p) => p.name)).toEqual(["CS"]);
  });

  it("does not drop a degree filter when no program has the requested degree", async () => {
    const tool = admissions.tools.find((t) => t.spec.name === "find_programs")!;
    const search = fakeSearch({
      admission_programs: [{ id: 1, name: "CS", summary: "s", degrees: ["Bachelor of Science"], url: "" }],
    });
    await expect(tool.execute({ query: "cs", degree: "Engineering" }, search)).rejects.toThrow(
      /No UBC programs matched/,
    );
    expect(search.searchCalls()).toHaveLength(1);
  });
});

describe("get_admission_requirements", () => {
  it("distinguishes hard requirements and omits advisory by default", async () => {
    const tool = admissions.tools.find((t) => t.spec.name === "get_admission_requirements")!;
    const search = fakeSearch({
      admission_programs: [
        { id: 1, name: "Computer Science", summary: "", url: "https://cs", degrees: [], requirement_key: "cs" },
      ],
      admission_requirements: [
        {
          id: "r1",
          requirement_key: "cs",
          location: "British Columbia",
          location_term_id: 1,
          curriculum: "BC",
          kind: "admission",
          requirement: "Graduation from high school",
          advisory: false,
          position: 1,
        },
        {
          id: "r2",
          requirement_key: "cs",
          location: "British Columbia",
          location_term_id: 1,
          curriculum: "BC",
          kind: "recommended",
          requirement: "Pre-calculus 12 recommended",
          advisory: true,
          position: 2,
        },
      ],
    });
    const out = (await tool.execute({ program: "Computer Science", location: "British Columbia" }, search)) as {
      requirements: { kind: string; advisory?: boolean }[];
    };
    expect(out.requirements).toHaveLength(1);
    expect(out.requirements[0].advisory).toBeUndefined();

    const withAdvisory = (await tool.execute(
      { program: "Computer Science", location: "British Columbia", include_advisory: true },
      search,
    )) as { requirements: unknown[] };
    expect(withAdvisory.requirements).toHaveLength(2);
  });
});

describe("find_events", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubEvents(rows: Record<string, unknown>[]) {
    const fetchMock = vi.fn(async (_url: string) => Response.json({ events: rows, total_pages: 1 }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }
  const row = { id: 7, title: "Guest Lecture", description: "a talk", start_date: "2026-09-01 10:00:00" };

  it("resolves categories by slug, dash-insensitive name, or unique last segment", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          categories: [
            { name: "Type – Lecture", slug: "type-lecture" },
            { name: "Subject – Entertainment – Music", slug: "subject-music" },
            { name: "Type – Concert", slug: "type-concert" },
            { name: "Subject – Concert", slug: "subject-concert" },
          ],
        }),
      ),
    );
    expect(await categorySlug("type-lecture")).toBe("type-lecture");
    expect(await categorySlug("type - lecture")).toBe("type-lecture");
    expect(await categorySlug("Music")).toBe("subject-music");
    await expect(categorySlug("Concert")).rejects.toThrow(/Unknown event category/);
  });

  it("queries events.ubc.ca live with inclusive date bounds", async () => {
    const tool = events.tools.find((t) => t.spec.name === "find_events")!;
    const fetchMock = stubEvents([row]);
    const out = (await tool.execute(
      { query: "lecture", from_date: "2026-08-01", to_date: "2026-10-01" },
      fakeSearch({}),
    )) as {
      events: { id: string }[];
    };
    const params = new URL(fetchMock.mock.calls[0][0]).searchParams;
    expect(params.get("start_date")).toBe("2026-08-01");
    expect(params.get("end_date")).toBe("2026-10-01 23:59:59");
    expect(params.get("search")).toBe("lecture");
    expect(out.events.map((e) => e.id)).toEqual(["7"]);
  });

  it("rejects malformed dates before fetching", async () => {
    const tool = events.tools.find((t) => t.spec.name === "find_events")!;
    const fetchMock = stubEvents([row]);
    await expect(tool.execute({ from_date: "next week" }, fakeSearch({}))).rejects.toThrow(/YYYY-MM-DD/);
    await expect(tool.execute({ from_date: "2026-02-31" }, fakeSearch({}))).rejects.toThrow(/YYYY-MM-DD/);
    await expect(tool.execute({ from_date: "2026-10-01", to_date: "2026-08-01" }, fakeSearch({}))).rejects.toThrow(
      /on or before/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("truncates event text to 400 chars", async () => {
    const tool = events.tools.find((t) => t.spec.name === "find_events")!;
    stubEvents([{ ...row, description: "x".repeat(500) }]);
    const out = (await tool.execute({ limit: 3 }, fakeSearch({}))) as { events: { text: string }[] };
    expect(out.events[0].text.length).toBe(400);
  });
});

describe("get_key_dates", () => {
  it("filters by kind", async () => {
    const tool = calendar.tools.find((t) => t.spec.name === "get_key_dates")!;
    const search = fakeSearch({
      key_dates: [
        { id: "a", kind: "holiday", name: "New Year", start: "2026-01-01", date_text: "Jan 1" },
        { id: "b", kind: "academic", name: "Term start", start: "2026-09-01", date_text: "Sep 1" },
      ],
    });
    const out = (await tool.execute({ kind: "holiday" }, search)) as { dates: { name: string }[] };
    expect(out.dates.map((d) => d.name)).toEqual(["New Year"]);
  });

  it("rejects an unknown kind", async () => {
    const tool = calendar.tools.find((t) => t.spec.name === "get_key_dates")!;
    await expect(tool.execute({ kind: "foo" }, fakeSearch({}))).rejects.toThrow(/academic.*holiday/);
  });
});

describe("search_ubc_pages", () => {
  it("returns cropped matching snippets through federation", async () => {
    const tool = pages.tools.find((t) => t.spec.name === "search_ubc_pages")!;
    const search = {
      multiSearch: async () => ({
        hits: [
          {
            source: "student-services",
            title: "Bursary",
            url: "https://b",
            _formatted: { text: "…<mark>Bursary</mark> program…" },
            date: null,
          },
        ],
      }),
    } as unknown as SearchClient;
    const out = (await tool.execute({ query: "bursary", source: "student-services" }, search)) as {
      pages: { snippets: string[] }[];
    };
    expect(out.pages.length).toBe(1);
    expect(out.pages[0].snippets).toEqual(["…<mark>Bursary</mark> program…"]);
  });
});

describe("find_building", () => {
  it("resolves an exact code via getDocument", async () => {
    const tool = buildings.tools.find((t) => t.spec.name === "find_building")!;
    const search = fakeSearch({
      buildings: [{ id: "ICCS", code: "ICCS", name: "ICICS", aliases: [], lat: 49.26, lon: -123.25 }],
    });
    const out = (await tool.execute({ query: "ICCS" }, search)) as { code: string };
    expect(out.code).toBe("ICCS");
  });

  it("throws when a building is unknown", async () => {
    const tool = buildings.tools.find((t) => t.spec.name === "find_building")!;
    await expect(tool.execute({ query: "ZZZZ" }, fakeSearch({ buildings: [] }))).rejects.toThrow(/Unknown building/);
  });

  it("rejects an empty query instead of returning the first building", async () => {
    const tool = buildings.tools.find((t) => t.spec.name === "find_building")!;
    const search = fakeSearch({
      buildings: [{ id: "ICCS", code: "ICCS", name: "ICICS", aliases: [], lat: 49.26, lon: -123.25 }],
    });
    await expect(tool.execute({ query: "   " }, search)).rejects.toThrow(/Missing building name or code/);
    expect(search.searchCalls()).toHaveLength(0);
  });

  it("ignores a leading article when resolving a building name", async () => {
    const tool = buildings.tools.find((t) => t.spec.name === "find_building")!;
    const search = fakeSearch({
      buildings: [{ id: "NEST", code: "NEST", name: "AMS Student Nest", aliases: [], lat: 49.26, lon: -123.25 }],
    });
    const out = (await tool.execute({ query: "The Nest" }, search)) as { code: string };
    expect(out.code).toBe("NEST");
  });
});

describe("walking_distance", () => {
  it("short-circuits to zero for the same building", async () => {
    const tool = buildings.tools.find((t) => t.spec.name === "walking_distance")!;
    const search = fakeSearch({
      buildings: [{ id: "ICCS", code: "ICCS", name: "ICICS", aliases: [], lat: 49.26, lon: -123.25 }],
    });
    const out = (await tool.execute({ from_building: "ICCS", to_building: "ICCS" }, search)) as {
      meters: number;
      minutes: number;
      from_name: string;
      to_name: string;
    };
    expect(out.meters).toBe(0);
    expect(out.minutes).toBe(0);
    expect(out.from_name).toBe("ICICS");
    expect(out.to_name).toBe("ICICS");
  });

  it("errors when either endpoint is unresolvable", async () => {
    const tool = buildings.tools.find((t) => t.spec.name === "walking_distance")!;
    const search = fakeSearch({
      buildings: [{ id: "ICCS", code: "ICCS", name: "ICICS", aliases: [], lat: 49.26, lon: -123.25 }],
    });
    await expect(tool.execute({ from_building: "ICCS", to_building: "NOTANBUILDING" }, search)).rejects.toThrow(
      /Unknown building/,
    );
  });
});

describe("get_prereq_tree", () => {
  const tool = prereqModule.tools[0];

  it("rejects an invalid course code", async () => {
    await expect(tool.execute({ course_code: "!!!not a code!!!" }, fakeSearch({}))).rejects.toThrow(
      /Invalid course code/,
    );
  });

  it("rejects a missing course_code", async () => {
    await expect(tool.execute({}, fakeSearch({}))).rejects.toThrow(/Invalid course code/);
  });
});

describe("show_widget (explicit entities)", () => {
  const widgets = createWidgetsModule();
  const tool = widgets.tools[0];

  it("renders courses by course code", async () => {
    const search = fakeSearch({ courses: [course("MATH_V 101")] });
    const out = (await tool.execute({ type: "courses", course_codes: ["MATH 101"] }, search)) as {
      type: string;
      result: { courses: { code: string }[] };
    };
    expect(out.type).toBe("courses");
    expect(out.result.courses.map((c) => c.code)).toEqual(["MATH_V 101"]);
  });

  it("skips course codes that do not resolve", async () => {
    const search = fakeSearch({ courses: [course("MATH_V 101")] });
    const out = (await tool.execute({ type: "courses", course_codes: ["MATH 101", "NOPE 999"] }, search)) as {
      result: { courses: unknown[] };
    };
    expect(out.result.courses).toHaveLength(1);
  });

  it("fetches events live by numeric id or any id ending in it", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      Response.json({ id: Number(url.split("/").pop()), title: "Talk", description: "x" }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const out = (await tool.execute(
        { type: "event", event_ids: ["38483", "events.ubc.ca?id=38484"] },
        fakeSearch({}),
      )) as {
        result: { events: { id: string }[] };
      };
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        "https://events.ubc.ca/wp-json/tribe/events/v1/events/38483",
        "https://events.ubc.ca/wp-json/tribe/events/v1/events/38484",
      ]);
      expect(out.result.events.map((e) => e.id)).toEqual(["38483", "38484"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("requires course_codes for the courses type", async () => {
    await expect(tool.execute({ type: "courses" }, fakeSearch(courseFixture))).rejects.toThrow(/requires course_codes/);
  });

  it("renders one course by code", async () => {
    const search = fakeSearch({ courses: [course("CPSC_V 110")] });
    const out = (await tool.execute({ type: "course", course: "CPSC 110" }, search)) as {
      result: { code: string };
    };
    expect(out.result.code).toBe("CPSC_V 110");
  });

  it("prefers the most recent session record for grades and labels it", async () => {
    const search = fakeSearch({
      courses: [course("CPSC_V 110")],
      course_sessions: [
        {
          id: "CPSC_110__2025W",
          average: 83.9,
          weightedMedian: 86.1,
          reported: 234,
          buckets: { "80-84": 38, "85-89": 69, "90-100": 73 },
        },
      ],
      grades: [
        {
          subject: "CPSC",
          course: "110",
          year: 2019,
          enrolled: 100,
          avg: 70,
          median: 71,
          distribution: { "70-75": 100 },
        },
      ],
    });
    const out = (await tool.execute({ type: "grades", course: "CPSC 110" }, search)) as {
      result: { session?: string; average?: number; reported?: number; pooled?: boolean; note?: string };
    };
    expect(out.result.session).toBe("2025W");
    expect(out.result.average).toBe(83.9);
    expect(out.result.reported).toBe(234);
    expect(out.result.pooled).toBeUndefined();
  });

  it("falls back to pooled grades with an explicit scope note when no session record exists", async () => {
    const search = fakeSearch({
      courses: [course("CPSC_V 110")],
      grades: [
        {
          subject: "CPSC",
          course: "110",
          year: 2025,
          enrolled: 10,
          avg: 80,
          median: 82,
          distribution: { "80-84": 6, "90-100": 4 },
        },
      ],
    });
    const out = (await tool.execute({ type: "grades", course: "CPSC 110" }, search)) as {
      result: {
        session?: string;
        pooled?: boolean;
        note?: string;
        grade_summary?: { earliest_year?: number; latest_year?: number };
      };
    };
    expect(out.result.session).toBeUndefined();
    expect(out.result.pooled).toBe(true);
    expect(out.result.note).toMatch(/pooled across 1 section/i);
    expect(out.result.grade_summary?.earliest_year).toBe(2025);
    expect(out.result.grade_summary?.latest_year).toBe(2025);
  });

  it("errors when no grade records exist at all", async () => {
    const search = fakeSearch({ courses: [course("CPSC_V 110")] });
    await expect(tool.execute({ type: "grades", course: "CPSC 110" }, search)).rejects.toThrow(
      /No grade records found/,
    );
  });

  it("renders buildings by code", async () => {
    const search = fakeSearch({
      buildings: [{ id: "ICCS", code: "ICCS", name: "ICICS", aliases: [], lat: 1, lon: 2 }],
    });
    const out = (await tool.execute({ type: "building", buildings: ["ICCS"] }, search)) as {
      result: { code: string };
    };
    expect(out.result.code).toBe("ICCS");
  });

  it("renders a route for an explicit pair", async () => {
    const search = fakeSearch({
      buildings: [
        { id: "ICCS", code: "ICCS", name: "ICICS", aliases: [], lat: 1, lon: 2 },
        { id: "IKB", code: "IKB", name: "IKBLC", aliases: [], lat: 2, lon: 3 },
      ],
    });
    // Same-building short-circuits to zero without touching the route graph.
    const out = (await tool.execute({ type: "route", from_building: "ICCS", to_building: "ICCS" }, search)) as {
      result: { meters: number };
    };
    expect(out.result.meters).toBe(0);
  });

  it("renders places and parking by id", async () => {
    const search = fakeSearch({
      poi: [{ id: "VPOI10040", name: "Great Dane", lat: 1, lon: 2 }],
      parking: [{ id: "2126", name: "Agronomy Road", lat: 1, lon: 2 }],
    });
    const placesOut = (await tool.execute(
      { type: "places", place_ids: ["VPOI10040"], near_building: "NEST" },
      search,
    )) as { result: { places: unknown[]; near_building?: string } };
    expect(placesOut.result.places).toHaveLength(1);
    expect(placesOut.result.near_building).toBe("NEST");

    const parkingOut = (await tool.execute({ type: "parking", parking_ids: ["2126"] }, search)) as {
      result: { parking: unknown[] };
    };
    expect(parkingOut.result.parking).toHaveLength(1);
  });

  it("renders events by numeric id", async () => {
    const search = fakeSearch({
      events: [{ id: "events_ubc_ca_id_38481", title: "Guest Lecture", text: "x".repeat(500) }],
    });
    const out = (await tool.execute({ type: "event", event_ids: ["38481"] }, search)) as {
      result: { events: { text: string }[] };
    };
    expect(out.result.events).toHaveLength(1);
    // text truncated to 400
    expect(out.result.events[0].text.length).toBe(400);
  });

  it("renders study spaces by id and rejects booking snapshot ids", async () => {
    const search = fakeSearch({
      study_spaces: [{ id: "s1", title: "AERL 120", building_code: "AERL", capacity: 30 }],
      lib_rooms: [{ id: "461", eid: "461", title: "IKB 461", capacity: 10 }],
    });
    const spacesOut = (await tool.execute({ type: "study_spaces", study_space_ids: ["s1"] }, search)) as {
      result: { kind: string; spaces: unknown[] };
    };
    expect(spacesOut.result.kind).toBe("informal");
    expect(spacesOut.result.spaces).toHaveLength(1);

    await expect(tool.execute({ type: "study_spaces", room_eids: ["461"] }, search)).rejects.toThrow(
      /requires study_space_ids/,
    );
    expect(search.calls()).toEqual({ study_spaces: 1 });
  });

  it("renders programs and key dates by id", async () => {
    const search = fakeSearch({
      admission_programs: [{ id: 621, name: "Computer Science", summary: "s", degrees: [], url: "" }],
      key_dates: [{ id: "holiday_new-year-s-day_2026-01-01", kind: "holiday", name: "New Year", start: "2026-01-01" }],
    });
    const programsOut = (await tool.execute({ type: "program", program_ids: [621] }, search)) as {
      result: { programs: unknown[] };
    };
    expect(programsOut.result.programs).toHaveLength(1);

    const datesOut = (await tool.execute(
      { type: "key_dates", key_date_ids: ["holiday_new-year-s-day_2026-01-01"] },
      search,
    )) as { result: { dates: unknown[] } };
    expect(datesOut.result.dates).toHaveLength(1);
  });

  it("renders tuition only with explicit context params", async () => {
    const search = fakeSearch({
      tuition: [
        {
          program: "Bachelor of Science",
          program_slug: "bachelor-of-science",
          student_type: "domestic",
          cohort_year: 2026,
          cohort_rule: "exactly",
          unit: "per_credit",
          amount_cad: 150,
        },
      ],
    });
    const out = (await tool.execute(
      { type: "tuition", program_slug: "bachelor-of-science", student_type: "domestic", cohort_year: 2026 },
      search,
    )) as { type: string; result: { amount_cad: number } };
    expect(out.type).toBe("tuition");
    expect(out.result.amount_cad).toBe(150);
  });

  it("throws when required entity fields are missing", async () => {
    await expect(tool.execute({ type: "places" }, fakeSearch({}))).rejects.toThrow(/requires place_ids/);
    await expect(tool.execute({ type: "event" }, fakeSearch({}))).rejects.toThrow(/requires event_ids/);
    await expect(tool.execute({ type: "route" }, fakeSearch({}))).rejects.toThrow(/requires from_building/);
  });

  it("throws on an unknown widget type", async () => {
    await expect(tool.execute({ type: "nope", query: "x" }, fakeSearch({}))).rejects.toThrow(/Unknown widget type/);
  });
});

describe("find_person", () => {
  const tool = people.tools.find((t) => t.spec.name === "find_person")!;
  const ceme = { id: "CEME", code: "CEME", name: "Civil and Mechanical Engineering", lat: 49.2624, lon: -123.2489 };

  it("attaches the office building when the office's first token resolves, and leaves others text-only", async () => {
    const search = fakeSearch({
      people: [
        { id: "1", name: "Steven Louie", office: "CEME 1214", unit: "apsc.ubc.ca" },
        { id: "2", name: "Susan Louie", office: null, unit: "science.ubc.ca" },
      ],
      buildings: [ceme],
    });
    const out = (await tool.execute({ query: "Louie" }, search)) as { people: { building?: { code: string } }[] };
    expect(out.people.map((p) => p.building?.code)).toEqual(["CEME", undefined]);
  });

  it("throws on a blank query or no match", async () => {
    await expect(tool.execute({ query: " " }, fakeSearch({ people: [] }))).rejects.toThrow(/requires a query/);
    await expect(tool.execute({ query: "Nobody" }, fakeSearch({ people: [] }))).rejects.toThrow(/No people matched/);
  });
});

describe("find_food", () => {
  const tool = food.tools.find((t) => t.spec.name === "find_food")!;
  const fixture = {
    food: [
      { id: "1", name: "Kyros Kitchen", text: "Mediterranean", url: null },
      { id: "2", name: "Mercante", text: "Pizza", url: null },
      { id: "3", name: "Gather", text: "Dining hall", url: null },
    ],
    // No POI shares Gather's name, so it stays unlocated.
    poi: [
      { id: "p1", name: "Kyros Kitchen", service_type: "restaurant", hours: "9-5", lat: 49.27, lon: -123.25 },
      { id: "p2", name: "Mercante", service_type: "restaurant", hours: null, lat: 49.26, lon: -123.25 },
      { id: "p3", name: "Great Dane Coffee", service_type: "cafe", hours: null, lat: 49.2, lon: -123.2 },
    ],
    buildings: [{ id: "SWNG", code: "SWNG", name: "West Mall Swing Space", lat: 49.26, lon: -123.25 }],
  };

  it("borrows coordinates and hours from the POI that shares the outlet's name", async () => {
    const out = (await tool.execute({}, fakeSearch(fixture))) as {
      places: { name: string; lat?: number; hours?: string | null }[];
    };
    expect(out.places.map((p) => [p.name, p.lat != null])).toEqual([
      ["Kyros Kitchen", true],
      ["Mercante", true],
      ["Gather", false],
    ]);
    expect(out.places[0].hours).toBe("9-5");
  });

  it("sorts located outlets nearest the anchor building first and keeps unlocated ones after", async () => {
    const out = (await tool.execute({ near_building: "SWNG", limit: 2 }, fakeSearch(fixture))) as {
      near_building: string;
      places: { name: string }[];
    };
    expect(out.near_building).toBe("SWNG");
    expect(out.places.map((p) => p.name)).toEqual(["Mercante", "Kyros Kitchen"]);
  });
});
