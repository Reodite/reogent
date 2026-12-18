// Refs that search hands out must read back through get and show, and search arguments the
// model gets wrong fall back to defaults. Stub dataset tools stand in for Meilisearch.
import { beforeEach, expect, it, vi } from "vitest";
import type { SearchClient } from "../core/types";

const stubs = vi.hoisted(() => ({
  costs: vi.fn(),
  hours: vi.fn(),
  widget: vi.fn(),
  course: vi.fn(),
  courses: vi.fn(),
  admission: vi.fn(),
  places: vi.fn(),
  prereq: vi.fn(),
}));

vi.mock("@/src/server/modules", () => {
  const tool = (name: string, execute: unknown) => ({
    spec: { name, description: "", inputSchema: { json: {} } },
    execute,
  });
  return {
    modules: [
      {
        name: "stub",
        indices: [],
        tools: [
          tool("get_costs", stubs.costs),
          tool("get_library_hours", stubs.hours),
          tool("show_widget", stubs.widget),
          tool("get_course", stubs.course),
          tool("find_courses", stubs.courses),
          tool("get_admission_requirements", stubs.admission),
          tool("find_places", stubs.places),
          tool("get_prereq_tree", stubs.prereq),
        ],
      },
    ],
  };
});

const { executeTool } = await import("./tools");
const { costId, parseCostId } = await import("./sources");

const client = {} as SearchClient;

const branch = (title: string, date = "2026-12-07") => ({
  title,
  source_url: "https://example.invalid/library",
  facts: { address_text: "1961 East Mall" },
  scheduled: { date, status: "open", opens: "08:00", closes: "22:00", hours_text: "8am - 10pm" },
});

beforeEach(() => {
  stubs.costs.mockReset().mockResolvedValue({ total: 1 });
  stubs.widget.mockReset().mockResolvedValue({ ok: true });
  stubs.course.mockReset().mockResolvedValue({ code: "CPSC_V 110", title: "Computation", grade_avg: 75 });
  stubs.prereq.mockReset().mockResolvedValue({ nodes: [] });
  // A catalogue of 100 courses, cut at the limit the way find_courses cuts at 50.
  stubs.courses.mockReset().mockImplementation(async (input: { limit: number }) => ({
    courses: Array.from({ length: Math.min(input.limit, 50) }, (_, i) => ({ code: `CPSC_V ${100 + i}`, title: "x" })),
  }));
  stubs.hours.mockReset().mockImplementation(async (input: { date?: string }) => ({
    branches: [branch("Koerner Library", input.date), branch("Woodward Library", input.date), branch("Law Library")],
  }));
});

it("uses the default limit and offset when the model passes ones that aren't numbers", async () => {
  const out = await executeTool("search", { query: "library", type: "hours", limit: "lots", offset: "next" }, client);
  expect(out.error).toBeUndefined();
  expect((out.result.results as unknown[]).length).toBe(3);

  const clamped = await executeTool("search", { query: "library", type: "hours", limit: 500, offset: -4 }, client);
  expect((clamped.result.results as unknown[]).length).toBe(3);
});

it("reads library hours back by the ref search gave them", async () => {
  const found = await executeTool("search", { query: "Koerner", type: "hours" }, client);
  const first = (found.result.results as { ref: string }[])[0];

  const read = await executeTool("get", { ref: first.ref }, client);
  expect(read.error).toBeUndefined();
  expect(read.result).toMatchObject({ ref: first.ref, title: "Koerner Library", hours: "8am - 10pm" });

  const otherDay = await executeTool("get", { ref: first.ref, part: "2026-12-24" }, client);
  expect(otherDay.result).toMatchObject({ title: "Koerner Library", date: "2026-12-24" });

  // Hours have no card; show says so instead of failing on a place lookup.
  const shown = await executeTool("show", { refs: [first.ref] }, client);
  expect(stubs.widget).not.toHaveBeenCalled();
  expect(String((shown.result.not_shown as string[])[0])).toContain("library hours have no card");
});

it("returns every admission requirement line beyond the compact list cap", async () => {
  const requirements = Array.from({ length: 9 }, (_, i) => ({ kind: "grade_12", requirement: `Requirement ${i + 1}` }));
  stubs.admission.mockResolvedValue({ program: "Program", requirements });
  const meili = {
    index: () => ({ getDocument: async () => ({ id: 123, name: "Program", url: "https://example.invalid/program" }) }),
  } as unknown as SearchClient;

  const out = await executeTool("get", { ref: "g:123", part: "British Columbia" }, meili);
  expect(out.error).toBeUndefined();
  expect(out.result.requirements).toEqual(requirements);
});

it("narrows a natural-language place query instead of keeping an unfiltered fallback", async () => {
  stubs.places.mockImplementation(async (input: { query?: string }) => {
    if (input.query && /^pharmacist$/i.test(input.query.trim())) {
      return {
        places: [{ id: "VPOI10306", name: "Pharmacists Clinic", service_type: "medical", hours: "M-F: 9 am - 4 pm" }],
      };
    }
    if (input.query && /^pharmacist campus$/i.test(input.query.trim())) {
      return { places: [{ id: "VPOI10232", name: "Campus Mail", service_type: "campus_services" }] };
    }
    return {
      places: [{ id: "VPOI10248", name: "Vista Point YMCA Child Care Centre" }],
      note: `No match for "${input.query}"; showing all matching places sorted by distance.`,
    };
  });

  const out = await executeTool("search", { query: "Is there a pharmacist on campus?", type: "place" }, client);
  expect((out.result.results as { name?: string }[])[0].name).toBe("Pharmacists Clinic");
  expect(stubs.places).toHaveBeenCalledWith(expect.objectContaining({ query: "pharmacist campus" }), client, undefined);
});

it("returns every exact course code even when the caller passes a smaller limit", async () => {
  stubs.course.mockImplementation(async (input: { course_code: string }) => ({
    code: input.course_code,
    title: "Course",
    grade_avg: 70,
  }));
  stubs.courses.mockResolvedValue({ courses: [] });
  const codes = ["CPSC 110", "CPSC 121", "CPSC 210", "CPSC 340", "MATH 100", "MATH 101", "MATH 221", "MATH 200"];

  const out = await executeTool("search", { query: codes.join(" "), type: "course", limit: 5 }, client);
  const refs = (out.result.results as { ref: string }[]).map((result) => result.ref);
  expect(refs).toEqual(codes.map((code) => `c:${code}`));
});

it("adds focused single-word place probes when a multi-word query is dominated by a common word", async () => {
  stubs.places.mockImplementation(async (input: { query?: string }) => {
    const query = input.query?.trim() ?? "";
    if (/^pharmacist$/i.test(query)) {
      return { places: [{ id: "VPOI10306", name: "Pharmacists Clinic", service_type: "medical" }] };
    }
    if (/^campus pharmacist pharmacy see pharmacist$/i.test(query)) {
      return {
        places: [
          { id: "VPOI10232", name: "Campus Mail", service_type: "campus_services" },
          { id: "VPOI10140", name: "Campus Sustainability Office", service_type: "campus_services" },
        ],
      };
    }
    return {};
  });

  const out = await executeTool(
    "search",
    { query: "campus pharmacist pharmacy see pharmacist", type: "place" },
    client,
  );
  expect((out.result.results as { name?: string }[])[0].name).toBe("Pharmacists Clinic");
  expect(stubs.places).toHaveBeenCalledWith(expect.objectContaining({ query: "pharmacist" }), client, undefined);
});

it("reranks parking fallback variants and clears the stale no-match note", async () => {
  stubs.places.mockImplementation(async (input: { query?: string; category?: string }) => {
    if (input.category !== "parking") return {};
    if (input.query === "Rose Garden Parkade") {
      return {
        parking: [{ id: "fallback", name: "Fallback Lot" }],
        note: 'No match for "Rose Garden Parkade"; showing all matching places sorted by distance.',
      };
    }
    return { parking: [{ id: "rose", name: "Rose Garden Parkade" }] };
  });

  const out = await executeTool("search", { query: "Rose Garden Parkade", type: "parking" }, client);
  const results = out.result.results as { ref?: string; name?: string; note?: string }[];
  expect(results.map((result) => result.name)).toEqual(["Rose Garden Parkade"]);
  expect(results[0].ref).toBe("z:rose");
  expect(results[0].note).toBeUndefined();
});

it("collects single-word parking probe hits from the parking field", async () => {
  stubs.places.mockImplementation(async (input: { query?: string; category?: string }) => {
    if (input.category !== "parking") return {};
    if (input.query === "EV charger lot") {
      return { parking: [{ id: "base", name: "Base Lot" }] };
    }
    return { parking: [{ id: "target", name: "EV Lot" }] };
  });

  const out = await executeTool("search", { query: "EV charger lot", type: "parking" }, client);
  const names = (out.result.results as { name?: string }[]).map((result) => result.name);
  expect(names).toContain("EV Lot");
  expect(names).toContain("Base Lot");
});

it("builds cost refs for both student types and survives query separators", async () => {
  const out = await executeTool(
    "search",
    { query: "Science | Arts, combined", type: "cost", filter: "kind:tuition year:2027" },
    client,
    { now: new Date("2026-12-05T20:00:00Z") },
  );
  const results = out.result.results as { ref: string }[];
  expect(results).toHaveLength(2);
  expect(results.every((result) => !result.ref.includes("undefined"))).toBe(true);
  expect(results.map((result) => parseCostId(result.ref.slice(2)))).toEqual([
    { kind: "tuition", query: "Science | Arts, combined", student: "domestic", year: 2027 },
    { kind: "tuition", query: "Science | Arts, combined", student: "international", year: 2027 },
  ]);

  await executeTool("show", { refs: results.map((result) => result.ref) }, client);
  expect(stubs.widget).toHaveBeenCalledWith(
    { type: "tuition", program_slug: "Science | Arts, combined", student_type: "domestic", cohort_year: 2027 },
    client,
    undefined,
  );
  expect(stubs.widget).toHaveBeenCalledWith(
    { type: "tuition", program_slug: "Science | Arts, combined", student_type: "international", cohort_year: 2027 },
    client,
    undefined,
  );

  // A tuition ref without a student type has no card to show.
  const missingStudent = `t:${costId({ kind: "tuition", query: "Science | Arts", year: 2026 })}`;
  stubs.widget.mockClear();
  const shown = await executeTool("show", { refs: [missingStudent] }, client);
  expect(stubs.widget).not.toHaveBeenCalled();
  expect(shown.result.shown).toBe(0);
});

it("returns only the student types with tuition when no student type is stated", async () => {
  stubs.costs.mockImplementation(async (input: { student_type?: string }) => ({
    kind: "tuition",
    found: input.student_type === "domestic",
    amount_cad: 100,
    student_type: input.student_type,
  }));
  const out = await executeTool("search", { query: "Bachelor of Arts tuition", type: "cost" }, client, {
    now: new Date("2026-12-05T20:00:00Z"),
  });
  expect(stubs.costs).toHaveBeenCalledWith(expect.objectContaining({ student_type: "domestic" }), client, undefined);
  expect(stubs.costs).toHaveBeenCalledWith(
    expect.objectContaining({ student_type: "international" }),
    client,
    undefined,
  );
  const results = out.result.results as { ref: string; found?: boolean }[];
  expect(results).toHaveLength(1);
  expect(parseCostId(results[0].ref.slice(2))).toEqual({
    kind: "tuition",
    query: "Bachelor of Arts tuition",
    student: "domestic",
    year: 2026,
  });
});

it("treats a tuition fees question as tuition", async () => {
  await executeTool(
    "search",
    { query: "what are tuition fees for computer science", type: "cost", filter: "student:domestic" },
    client,
    { now: new Date("2026-12-05T20:00:00Z") },
  );
  expect(stubs.costs).toHaveBeenCalledWith(expect.objectContaining({ kind: "tuition" }), client, undefined);
});

it("marks a tuition record that uses the student profile", async () => {
  stubs.costs.mockImplementation(async (input: { student_type?: string; cohort_year?: number }) => ({
    kind: "tuition",
    found: true,
    program: "Science",
    program_slug: "science",
    student_type: input.student_type,
    cohort_year: input.cohort_year,
    amount_cad: 1719.01,
  }));
  const profile = {
    preferred_name: "Max",
    program: "Computer Science (BSc)",
    year: 2,
    student_type: "international" as const,
    onboarding_completed: true,
  };
  const now = new Date("2026-12-05T20:00:00Z");

  const out = await executeTool("search", { query: "tuition per credit", type: "cost" }, client, { now, profile });
  expect((out.result.results as { cohort_year?: number; profile_used?: boolean }[])[0]).toMatchObject({
    cohort_year: 2025,
    profile_used: true,
  });
  expect(stubs.costs).toHaveBeenCalledWith(
    expect.objectContaining({ student_type: "international", cohort_year: 2025 }),
    client,
    undefined,
  );

  const explicit = await executeTool(
    "search",
    { query: "Bachelor of Arts", type: "cost", filter: "student:domestic year:2027" },
    client,
    { now, profile },
  );
  expect(
    (explicit.result.results as { profile_used?: boolean }[]).every((result) => result.profile_used === undefined),
  ).toBe(true);
});

it("keeps a program name with International separate from a stated student type", async () => {
  stubs.costs.mockResolvedValue({
    kind: "tuition",
    found: true,
    program: "International Economics",
    program_slug: "international-economics",
    amount_cad: 330.71,
  });
  const now = new Date("2026-12-05T20:00:00Z");
  const profile = { preferred_name: "Max", student_type: "domestic" as const, onboarding_completed: true };

  const signedIn = await executeTool(
    "search",
    { query: "What is tuition for Bachelor of International Economics?", type: "cost" },
    client,
    { now, profile },
  );
  expect(signedIn.result.results).toHaveLength(1);
  expect(stubs.costs).toHaveBeenCalledTimes(1);
  expect(stubs.costs).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "tuition",
      program_slug: "international economics",
      student_type: "domestic",
    }),
    client,
    undefined,
  );

  stubs.costs.mockClear();
  const anonymous = await executeTool(
    "search",
    { query: "What is tuition for Bachelor of International Economics?", type: "cost" },
    client,
    { now },
  );
  expect(anonymous.result.results).toHaveLength(2);
  expect(stubs.costs.mock.calls.map(([input]) => (input as { student_type?: string }).student_type).sort()).toEqual([
    "domestic",
    "international",
  ]);
  for (const [input] of stubs.costs.mock.calls) {
    expect(input).toEqual(expect.objectContaining({ program_slug: "international economics" }));
  }

  stubs.costs.mockClear();
  const explicit = await executeTool(
    "search",
    { query: "tuition for international students in Bachelor of International Economics", type: "cost" },
    client,
    { now, profile },
  );
  expect(explicit.result.results).toHaveLength(1);
  expect(stubs.costs).toHaveBeenCalledTimes(1);
  expect(stubs.costs).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "tuition",
      program_slug: "international economics",
      student_type: "international",
    }),
    client,
    undefined,
  );
});

it("marks profile_used only when a cost record uses profile data", async () => {
  const now = new Date("2026-12-05T20:00:00Z");
  const profile = { preferred_name: "Max", student_type: "international" as const, onboarding_completed: true };

  stubs.costs.mockResolvedValue({ kind: "living", living_costs: [{ item: "meal plan", amount_cad: 500 }] });
  const living = await executeTool("search", { query: "meal plan cost", type: "cost" }, client, { now, profile });
  const livingInput = stubs.costs.mock.calls[0][0] as { kind?: string; student_type?: string };
  expect(livingInput).toMatchObject({ kind: "living" });
  expect(livingInput.student_type).toBeUndefined();
  expect((living.result.results as { profile_used?: boolean }[])[0].profile_used).toBeUndefined();

  stubs.costs.mockClear();
  stubs.costs.mockResolvedValue({ kind: "estimate", program: "Computer Science (BA)", amount_cad: 10_000 });
  const estimateProfile = { preferred_name: "Max", program: "Computer Science (BA)", onboarding_completed: true };
  const estimate = await executeTool("search", { query: "roughly first year cost", type: "cost" }, client, {
    now,
    profile: estimateProfile,
  });
  expect(stubs.costs).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "estimate", program: "Computer Science (BA)" }),
    client,
    undefined,
  );
  expect((estimate.result.results as { profile_used?: boolean }[])[0].profile_used).toBe(true);
});

it("uses the academic year start for the profile cohort before September", async () => {
  stubs.costs.mockImplementation(async (input: { student_type?: string; cohort_year?: number }) => ({
    kind: "tuition",
    found: true,
    program: "Science",
    program_slug: "science",
    student_type: input.student_type,
    cohort_year: input.cohort_year,
    amount_cad: 1719.01,
  }));
  const profile = {
    preferred_name: "Max",
    program: "Computer Science (BSc)",
    year: 2,
    student_type: "international" as const,
    onboarding_completed: true,
  };
  const out = await executeTool("search", { query: "tuition per credit", type: "cost" }, client, {
    now: new Date("2027-03-15T20:00:00Z"),
    profile,
  });
  expect((out.result.results as { cohort_year?: number }[])[0]).toMatchObject({ cohort_year: 2025 });
  expect(stubs.costs).toHaveBeenCalledWith(
    expect.objectContaining({ student_type: "international", cohort_year: 2025 }),
    client,
    undefined,
  );
});

it("does not treat a course code that restates the level filter as an exact course request", async () => {
  stubs.courses.mockResolvedValue({
    courses: [{ code: "CPSC_V 319", title: "Software Engineering Project", grade_avg: 87.8 }],
  });
  const searchAtLevel = (filter: string) =>
    executeTool(
      "search",
      { query: "CPSC 300 average", type: "course", filter, sort: "grade_avg_desc", limit: 1 },
      client,
    );

  for (const filter of ["subject:CPSC level:300", "level:300"]) {
    const out = await searchAtLevel(filter);
    expect((out.result.results as { ref: string }[]).map((result) => result.ref)).toEqual(["c:CPSC 319"]);
    expect(String(out.result.note ?? "")).not.toContain("No exact course match");
  }
  expect(stubs.course).not.toHaveBeenCalled();

  stubs.course.mockResolvedValue({ code: "CPSC_V 300", title: "Special Topics", grade_avg: 80 });
  await executeTool("search", { query: "CPSC 300 average", type: "course", filter: "subject:CPSC" }, client);
  expect(stubs.course).toHaveBeenCalledWith({ course_code: "CPSC 300" }, client, undefined);
});

it("looks up a course code named before a level phrase", async () => {
  stubs.course.mockResolvedValue({ code: "CPSC_V 110", title: "Computation" });
  stubs.courses.mockResolvedValue({ courses: [] });

  const out = await executeTool(
    "search",
    { query: "What is the level of CPSC 110 level 100?", type: "course" },
    client,
  );
  expect(stubs.course).toHaveBeenCalledWith({ course_code: "CPSC 110" }, client, undefined);
  expect((out.result.results as { ref: string }[]).map((result) => result.ref)).toEqual(["c:CPSC 110"]);
});

it("returns no substitute course when every requested exact code is missing", async () => {
  stubs.course.mockRejectedValue(new Error('No course found with code "CPSC 999"'));
  stubs.courses.mockResolvedValue({ courses: [{ code: "CPSC_V 100", title: "Computational Thinking" }] });

  const out = await executeTool("search", { query: "CPSC 999 room", type: "course" }, client);
  expect(out.result.results).toEqual([]);
  expect(out.result.note).toContain("No exact course match for CPSC 999.");
});

it("keeps found exact codes and reports missing ones without unrelated courses", async () => {
  stubs.course.mockImplementation(async ({ course_code }: { course_code: string }) => {
    if (course_code === "CPSC 110") return { code: "CPSC_V 110", title: "Computation", credits: 3 };
    throw new Error(`No course found with code "${course_code}"`);
  });
  stubs.courses.mockResolvedValue({ courses: [{ code: "CPSC_V 210", title: "Software Construction" }] });

  const out = await executeTool("search", { query: "CPSC 110 CPSC 999", type: "course" }, client);
  expect((out.result.results as { ref: string }[]).map((result) => result.ref)).toEqual(["c:CPSC 110"]);
  expect(out.result.note).toContain("No exact course match for CPSC 999.");
});

it("reports a course that fails the filter without treating it as missing", async () => {
  stubs.course.mockResolvedValue({ code: "CPSC_V 110", title: "Computation", credits: 4 });
  stubs.courses.mockResolvedValue({ courses: [{ code: "CPSC_V 210", title: "Software Construction", credits: 3 }] });

  const out = await executeTool("search", { query: "CPSC 110", type: "course", filter: "credits:3" }, client);
  expect((out.result.results as { ref: string }[]).map((result) => result.ref)).toEqual(["c:CPSC 210"]);
  expect(String(out.result.note)).toContain("CPSC 110 did not match the search filters.");
  expect(String(out.result.note)).not.toContain("No exact course match");
});

it("takes the tuition year in Vancouver time", async () => {
  // 2027-01-01 03:00 UTC is still New Year's Eve 2026 in Vancouver.
  await executeTool("search", { query: "Bachelor of Arts", type: "cost", filter: "student:domestic" }, client, {
    now: new Date("2027-01-01T03:00:00Z"),
  });
  expect(stubs.costs).toHaveBeenCalledWith(expect.objectContaining({ cohort_year: 2026 }), client, undefined);
});

it("refuses ref ids that aren't document ids before they reach Meilisearch", async () => {
  const getDocument = vi.fn(async () => ({ title: "secret" }));
  const meili = { index: () => ({ getDocument }) } as unknown as SearchClient;
  for (const r of ["k:../../../keys", "p:?limit=100", "h:a/b", "d:page/../../keys", "g:../keys", "z:1%2F2"]) {
    const out = await executeTool("get", { ref: r }, meili);
    expect(out.error, r).toBe(true);
    expect(String(out.result.error)).toContain("not a ref search gave out");
  }
  expect(getDocument).not.toHaveBeenCalled();

  await executeTool("get", { ref: "k:key-date_42" }, meili);
  expect(getDocument).toHaveBeenCalledWith("key-date_42");
});

it("reads a part named after # in the ref, as show does", async () => {
  const out = await executeTool("get", { ref: "c:CPSC 110#grades" }, client);
  expect(out.error).toBeUndefined();
  expect(stubs.course).toHaveBeenCalledWith({ course_code: "CPSC 110", include_grades: true }, client, undefined);
  expect(out.result).toMatchObject({ ref: "c:CPSC 110", part: "grades", grade_avg: 75 });
});

it("lists only direct prerequisite and corequisite courses for a course", async () => {
  stubs.prereq.mockResolvedValue({
    nodes: [
      { code: "CPSC 107", kind: "coreq", title: "Systematic Program Design" },
      { code: "CPSC 110", kind: "coreq", title: "Computation" },
      { code: "CPSC 103", kind: "course", depth: 2, title: "Introduction to Systematic Program Design" },
    ],
  });
  stubs.course.mockResolvedValue({
    code: "CPSC_V 121",
    title: "Models of Computation",
    prerequisite: "Principles of Mathematics 12 or Pre-calculus 12.",
    corequisite: "One of CPSC 107, CPSC 110.",
  });

  const out = await executeTool("get", { ref: "c:CPSC 121", part: "prereqs" }, client);
  expect(out.result.prerequisite_courses).toEqual([]);
  expect(out.result.corequisite_courses).toEqual(["CPSC 107 Systematic Program Design", "CPSC 110 Computation"]);
  expect(out.result.prerequisite_text).toContain("Principles of Mathematics 12");
  expect(JSON.stringify(out.result)).not.toContain("CPSC 103");
});

it("lists every direct prerequisite option and omits transitive prerequisites", async () => {
  stubs.prereq.mockResolvedValue({
    nodes: [
      { code: "CPSC 221", kind: "course", depth: 1, title: "Basic Algorithms and Data Structures" },
      { code: "CPSC 210", kind: "course", depth: 2, title: "Software Construction" },
      { code: "MATH 200", kind: "course", depth: 1, title: "Calculus III" },
    ],
  });
  stubs.course.mockResolvedValue({
    code: "CPSC_V 340",
    title: "Machine Learning and Data Mining",
    prerequisite: "All of (a) one of CPSC 221, DSCI 221 (b) one of MATH 200, MATH 217",
    corequisite: null,
  });

  const out = await executeTool("get", { ref: "c:CPSC 340", part: "prereqs" }, client);
  expect(out.result.prerequisite_courses).toEqual([
    "CPSC 221 Basic Algorithms and Data Structures",
    "DSCI 221",
    "MATH 200 Calculus III",
    "MATH 217",
  ]);
  expect(JSON.stringify(out.result)).not.toContain("CPSC 210");
});

it("returns direct prerequisites from the tree when the course record fails", async () => {
  stubs.prereq.mockResolvedValue({
    found: true,
    nodes: [
      { code: "CPSC 340", kind: "course", depth: 0, title: "Machine Learning" },
      { code: "CPSC 221", kind: "course", depth: 1, title: "Basic Algorithms and Data Structures" },
      { code: "CPSC 210", kind: "course", depth: 2, title: "Software Construction" },
    ],
  });
  stubs.course.mockRejectedValue(new Error("course lookup failed"));

  const out = await executeTool("get", { ref: "c:CPSC 340", part: "prereqs" }, client);
  expect(out.error).toBeUndefined();
  expect(out.result.prerequisite_courses).toEqual(["CPSC 221 Basic Algorithms and Data Structures"]);
  expect(JSON.stringify(out.result)).not.toContain("CPSC 210");
});

it("returns course prerequisite text when the prereq tree fails", async () => {
  stubs.prereq.mockRejectedValue(new Error("prereq lookup failed"));
  stubs.course.mockResolvedValue({
    code: "CPSC_V 340",
    title: "Machine Learning",
    prerequisite: "One of CPSC 221 or MATH 200",
    corequisite: null,
  });

  const out = await executeTool("get", { ref: "c:CPSC 340", part: "prereqs" }, client);
  expect(out.error).toBeUndefined();
  expect(out.result.prerequisite_courses).toEqual(["CPSC 221", "MATH 200"]);
  expect(out.result.prerequisite_text).toBe("One of CPSC 221 or MATH 200");
});

it("reports an error when both prereq lookups fail", async () => {
  stubs.prereq.mockRejectedValue(new Error("tree unavailable"));
  stubs.course.mockRejectedValue(new Error("course unavailable"));

  const out = await executeTool("get", { ref: "c:CPSC 340", part: "prereqs" }, client);
  expect(out.error).toBe(true);
  expect(String(out.result.error)).toContain("tree unavailable");
});

it("ranks exact course codes first and keeps the facts resolved for each code", async () => {
  stubs.course.mockImplementation(async ({ course_code }: { course_code: string }) => ({
    code: course_code.replace(" ", "_V "),
    title: `Course ${course_code}`,
    credits: 3,
    prerequisite: "None",
    grade_avg: 72.93,
  }));
  stubs.courses.mockResolvedValue({ courses: [{ code: "MUSC_V 403", title: "Selected Topics in Music" }] });

  const out = await executeTool("search", { query: "class average CPSC 110", type: "course" }, client);
  const results = out.result.results as { ref: string; grade_avg?: number }[];
  expect(results.map((result) => result.ref)).toEqual(["c:CPSC 110", "c:MUSC 403"]);
  expect(results[0].grade_avg).toBe(72.93);
});

it("marks a course with no prerequisites in search results", async () => {
  stubs.course.mockImplementation(async ({ course_code }: { course_code: string }) => ({
    code: course_code.replace(" ", "_V "),
    title: `Course ${course_code}`,
    prerequisite: course_code === "CPSC 110" ? null : "CPSC 110",
    corequisite: null,
  }));
  stubs.courses.mockResolvedValue({ courses: [] });

  const out = await executeTool("search", { query: "CPSC 110 CPSC 121", type: "course" }, client);
  const results = out.result.results as { ref: string; prerequisite?: string; no_prerequisites?: boolean }[];
  expect(results.find((result) => result.ref === "c:CPSC 110")).toMatchObject({ no_prerequisites: true });
  expect(results.find((result) => result.ref === "c:CPSC 110")?.prerequisite).toBeUndefined();
  expect(results.find((result) => result.ref === "c:CPSC 121")).toMatchObject({ prerequisite: "CPSC 110" });
  expect(results.find((result) => result.ref === "c:CPSC 121")?.no_prerequisites).toBeUndefined();
});

it("keeps session and record notes from an exact course lookup", async () => {
  stubs.course.mockResolvedValue({
    code: "CPSC_V 110",
    title: "Computation",
    session: "2025W",
    grade_avg: 72.93,
    note: "Not offered in 2025W; showing pooled record.",
  });
  stubs.courses.mockResolvedValue({ courses: [] });

  const out = await executeTool("search", { query: "CPSC 110", type: "course" }, client);
  expect((out.result.results as unknown[])[0]).toMatchObject({
    ref: "c:CPSC 110",
    session: "2025W",
    note: "Not offered in 2025W; showing pooled record.",
  });
});

it("checks a faculty filter against the exact course session record", async () => {
  stubs.course.mockImplementation(async ({ course_code }: { course_code: string }) => ({
    code: course_code.replace(" ", "_V "),
    title: `Course ${course_code}`,
    credits: 3,
  }));
  stubs.courses.mockResolvedValue({ courses: [] });
  const meili = {
    index: () => ({
      getDocument: async (id: string) => ({
        faculty: id.startsWith("CPSC_110") ? "Faculty of Science" : "Faculty of Arts",
      }),
    }),
  } as unknown as SearchClient;

  const out = await executeTool(
    "search",
    { query: "CPSC 110 MATH 200", type: "course", filter: 'faculty:"Faculty of Science"' },
    meili,
  );
  expect((out.result.results as { ref: string }[]).map((result) => result.ref)).toEqual(["c:CPSC 110"]);
});

it("does not retry a filter that needs query words or an unknown course sort", async () => {
  stubs.costs.mockRejectedValue(new Error("No fees matched"));
  const cost = await executeTool(
    "search",
    { query: "zzzz", type: "cost", filter: "kind:fees student:domestic" },
    client,
  );
  expect(cost.result.results).toEqual([]);
  expect(cost.result.note).toContain("No matches");
  expect(stubs.costs).toHaveBeenCalledTimes(1);

  stubs.courses.mockRejectedValue(new Error('No courses matched "x"'));
  const course = await executeTool("search", { query: "x", type: "course", sort: "bogus" }, client);
  expect(course.result.results).toEqual([]);
  expect(stubs.courses).toHaveBeenCalledTimes(1);
});

it("returns every named course by default and applies filters and sorts to exact matches", async () => {
  const catalog: Record<string, { code: string; title: string; credits: number; grade_avg: number }> = {
    "CPSC 110": { code: "CPSC_V 110", title: "Computation", credits: 4, grade_avg: 72 },
    "CPSC 121": { code: "CPSC_V 121", title: "Models of Computation", credits: 4, grade_avg: 79 },
    "CPSC 210": { code: "CPSC_V 210", title: "Software Construction", credits: 4, grade_avg: 74 },
    "CPSC 340": { code: "CPSC_V 340", title: "Machine Learning", credits: 3, grade_avg: 75 },
    "MATH 100": { code: "MATH_V 100", title: "Differential Calculus", credits: 3, grade_avg: 66 },
    "MATH 101": { code: "MATH_V 101", title: "Integral Calculus", credits: 3, grade_avg: 64 },
    "MATH 200": { code: "MATH_V 200", title: "Calculus III", credits: 3, grade_avg: 73 },
  };
  stubs.course.mockImplementation(async ({ course_code }: { course_code: string }) => {
    const course = catalog[course_code];
    if (!course) throw new Error(`No course found with code "${course_code}"`);
    return course;
  });
  stubs.courses.mockResolvedValue({ courses: [{ code: "CPSC_V 999", title: "Unrelated" }] });

  const query = "CPSC 110 CPSC 121 CPSC 210 CPSC 340 MATH 100 MATH 101 MATH 200";
  const all = await executeTool("search", { query, type: "course" }, client);
  expect((all.result.results as { ref: string }[]).map((result) => result.ref)).toEqual([
    "c:CPSC 110",
    "c:CPSC 121",
    "c:CPSC 210",
    "c:CPSC 340",
    "c:MATH 100",
    "c:MATH 101",
    "c:MATH 200",
  ]);

  stubs.courses.mockResolvedValue({ courses: [] });
  const filtered = await executeTool(
    "search",
    { query: "CPSC 110 CPSC 340 MATH 200", type: "course", filter: "subject:CPSC level:300", sort: "grade_avg_desc" },
    client,
  );
  expect(filtered.result.results).toEqual([expect.objectContaining({ ref: "c:CPSC 340" })]);

  const sorted = await executeTool(
    "search",
    { query: "CPSC 110 MATH 200 MATH 100", type: "course", filter: "subject:MATH", sort: "grade_avg_desc" },
    client,
  );
  expect((sorted.result.results as { ref: string }[]).map((result) => result.ref)).toEqual([
    "c:MATH 200",
    "c:MATH 100",
  ]);
});

it("pages through course search and says where the 50-course cap stops it", async () => {
  const first = await executeTool("search", { query: "cpsc", type: "course" }, client);
  expect(stubs.courses).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 6 }), client, undefined);
  expect(first.result).toMatchObject({ more: "offset 5" });

  const last = await executeTool("search", { query: "cpsc", type: "course", offset: 45 }, client);
  expect((last.result.results as unknown[]).length).toBe(5);
  expect(last.result.more).toBeUndefined();
  expect(String(last.result.note)).toContain("first 50 matches");

  stubs.courses.mockClear();
  const past = await executeTool("search", { query: "cpsc", type: "course", offset: 60 }, client);
  expect(stubs.courses).not.toHaveBeenCalled();
  expect(String(past.result.note)).toContain("past the end");
});

it("answers search arguments of the wrong type with a clear error", async () => {
  for (const input of [
    { query: "x", type: "course", filter: { subject: "CPSC" } },
    { query: "x", type: "place", near: 12 },
    { query: "x", type: "event", date: ["2026-12-01"] },
  ]) {
    const out = await executeTool("search", input, client);
    expect(out.error).toBe(true);
    expect(String(out.result.error)).toContain("must be text");
  }
  for (const type of ["constructor", "toString", "__proto__"]) {
    const out = await executeTool("search", { query: "x", type }, client);
    expect(out.result.error).toMatch(/^Unknown type/);
  }
});

it("shows refs passed as one string and says why records without cards aren't shown", async () => {
  const one = await executeTool("show", { refs: "c:CPSC 110" }, client);
  expect(one.result.shown).toBe(1);
  expect(stubs.widget).toHaveBeenCalledWith({ type: "course", course: "CPSC 110" }, client, undefined);

  const none = await executeTool("show", { refs: ["f:12", "h:abc", "d:doc/7"] }, client);
  expect(none.result.not_shown).toEqual([
    "f:12: food records have no card.",
    "h:abc: person records have no card.",
    "d:doc/7: page records have no card.",
  ]);
});

it("shows built-in property names as plain cards, not dedicated views", async () => {
  for (const [ref, expected] of [
    ["c:CPSC 110#toString", { type: "course", course: "CPSC 110" }],
    ["c:CPSC 110#constructor", { type: "course", course: "CPSC 110" }],
    ["b:ICCS#__proto__", { type: "building", buildings: ["ICCS"] }],
    ["b:ICCS#hasOwnProperty", { type: "building", buildings: ["ICCS"] }],
  ] as const) {
    stubs.widget.mockClear();
    const out = await executeTool("show", { refs: [ref] }, client);
    expect(out.error, ref).toBe(false);
    expect(stubs.widget).toHaveBeenCalledWith(expected, client, undefined);
  }
});

it("lists edit_plan among the tools for a signed-in student", async () => {
  const anon = await executeTool("nope", {}, client);
  expect(anon.result.error).toBe("Unknown tool nope. Tools: search, get, walk_time, show.");
  const student = await executeTool("nope", {}, client, { records: { plan: async () => null } });
  expect(student.result.error).toBe("Unknown tool nope. Tools: search, get, walk_time, show, edit_plan.");
});

it("shows at most 25 refs per call and names the rest in not_shown", async () => {
  // Every course ref goes to its own grade card, so the card count is the ref count.
  const refs = Array.from({ length: 40 }, (_, i) => `c:CPSC ${100 + i}#grades`);
  const out = await executeTool("show", { refs: refs.join(", ") }, client);
  expect(out.result.shown).toBe(25);
  expect(stubs.widget).toHaveBeenCalledTimes(25);
  const notShown = out.result.not_shown as string[];
  expect(notShown).toHaveLength(15);
  expect(notShown[0]).toBe("c:CPSC 125#grades: not shown; show takes at most 25 refs per call.");

  stubs.widget.mockClear();
  const many = await executeTool("show", { refs: Array.from({ length: 500 }, (_, i) => `e:${i}`) }, client);
  // The first 25 events share one list card.
  expect(stubs.widget).toHaveBeenCalledTimes(1);
  expect((stubs.widget.mock.calls[0][0] as { event_ids: string[] }).event_ids).toHaveLength(25);
  expect(many.result.not_shown).toHaveLength(26);
  expect((many.result.not_shown as string[]).at(-1)).toBe("450 more refs past the 25-ref limit were not shown.");
});

it("stops a tool's lookups once its signal aborts", async () => {
  const aborted = AbortSignal.abort(new Error("tool timed out"));
  for (const [name, input] of [
    ["search", { query: "cpsc", type: "course" }],
    ["get", { ref: "c:CPSC 110" }],
    ["show", { refs: ["c:CPSC 110"] }],
    ["walk_time", { from: "ICCS", to: "DMP" }],
  ] as const) {
    const out = await executeTool(name, input, client, {}, aborted);
    expect(out).toMatchObject({ error: true, result: { error: "tool timed out" } });
  }
  expect(stubs.courses).not.toHaveBeenCalled();
  expect(stubs.course).not.toHaveBeenCalled();
  expect(stubs.widget).not.toHaveBeenCalled();

  // An abort while the cards render ends the call with its reason instead of a partial result.
  const controller = new AbortController();
  stubs.widget.mockImplementation(async () => {
    controller.abort(new Error("tool timed out"));
    return { ok: true };
  });
  const out = await executeTool("show", { refs: ["c:CPSC 110#grades", "c:CPSC 110"] }, client, {}, controller.signal);
  expect(out.result).toEqual({ error: "tool timed out" });

  // Page search hands the signal to Meilisearch, which cancels the request itself.
  const pages = new AbortController();
  const multiSearch = vi.fn(async () => ({ hits: [] }));
  await executeTool(
    "search",
    { query: "fees", type: "page" },
    { multiSearch } as unknown as SearchClient,
    {},
    pages.signal,
  );
  expect(multiSearch).toHaveBeenCalledWith(expect.anything(), { signal: pages.signal });
});
