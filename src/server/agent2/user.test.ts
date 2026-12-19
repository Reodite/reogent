import { describe, expect, it } from "vitest";
import type { SearchClient } from "../core/types";
import { courseStatuses, findProgram } from "./progress";
import { SYSTEM_PROMPT, systemPrompt } from "./prompt";
import { executeTool } from "./tools";
import { compactPlan, getUserRecord } from "./user";

const plan = {
  faculty: "Science",
  major: "Computer Science",
  minor: null,
  coop: false,
  years: [
    {
      label: "Year 1",
      terms: [
        {
          season: "w1",
          kind: "study",
          blocks: [
            { id: "a", code: "CPSC 110" },
            { id: "b", code: "MATH 100" },
          ],
        },
        { season: "w2", kind: "study", blocks: [] },
        { season: "s1", kind: "coop", blocks: [] },
      ],
    },
  ],
};

describe("systemPrompt", () => {
  it("is the fixed prompt when nothing is known about the student", () => {
    expect(systemPrompt(null, { plan: false, schedule: false })).toBe(SYSTEM_PROMPT);
  });

  it("adds the onboarding profile and the records the agent can read", () => {
    const text = systemPrompt(
      { preferred_name: "Max", program: "Computer Science (BSc)", year: 2, student_type: "international" },
      { plan: true, schedule: false },
    );
    expect(text.startsWith(SYSTEM_PROMPT)).toBe(true);
    expect(text).toContain("Name: Max\nProgram: Computer Science (BSc)\nYear: 2\nStudent type: international");
    expect(text).toContain("degree plan (u:plan)");
    expect(text).not.toContain("u:schedule");
  });
});

describe("student records", () => {
  it("lists one line per planned term", () => {
    expect(compactPlan(plan)).toEqual({
      ref: "u:plan",
      title: "Your degree plan",
      faculty: "Science",
      major: "Computer Science",
      terms: ["Year 1, Winter Term 1: CPSC 110, MATH 100", "Year 1, Summer Term 1: co-op"],
    });
  });

  it("says when nothing is saved and refuses records it can't read", async () => {
    await expect(getUserRecord("plan", { plan: async () => null })).resolves.toMatchObject({
      note: "The student hasn't saved a degree plan.",
    });
    await expect(getUserRecord("plan", {})).rejects.toThrow("not available");
  });

  it("get routes u: refs to the student's records", async () => {
    const out = await executeTool("get", { ref: "u:plan" }, {} as SearchClient, {
      records: { plan: async () => plan },
    });
    expect(out.result).toMatchObject({ ref: "u:plan", major: "Computer Science" });
  });

  it("states the next study term from the student's year and date", async () => {
    const out = await getUserRecord(
      "plan",
      { plan: async () => plan },
      {
        search: {} as SearchClient,
        studyYear: 1,
        now: new Date("2026-12-05T20:00:00Z"),
      },
    );
    expect(out.next_term).toEqual({ year: 1, term: "w2", label: "Year 1, Winter Term 2" });
  });

  it("omits the next term when the plan has no later study term", async () => {
    const out = await getUserRecord(
      "plan",
      { plan: async () => plan },
      {
        search: {} as SearchClient,
        studyYear: 1,
        now: new Date("2026-05-10T20:00:00Z"),
      },
    );
    expect(out.next_term).toBeUndefined();
  });

  it("skips a malformed plan year when finding the next term", async () => {
    const out = await getUserRecord(
      "plan",
      { plan: async () => ({ ...plan, years: [null] }) },
      {
        search: {} as SearchClient,
        studyYear: 1,
        now: new Date("2026-12-05T20:00:00Z"),
      },
    );
    expect(out).toMatchObject({ ref: "u:plan", major: "Computer Science" });
    expect(out.next_term).toBeUndefined();
  });
});

describe("plan edits", () => {
  const search = {
    index: () => ({ getDocuments: async () => ({ results: [{ code: "CPSC_V 210" }] }) }),
  } as unknown as SearchClient;
  const records = { records: { plan: async () => plan } };

  it("checks proposed edits and saves nothing", async () => {
    const out = await executeTool(
      "edit_plan",
      { changes: [{ action: "add", course: "cpsc210", year: 2, term: "w1" }] },
      search,
      records,
    );
    expect(out.result).toMatchObject({
      status: "waiting_for_allow",
      changes: ["Add CPSC 210 to Year 2, Winter Term 1"],
      edits: [{ action: "add", course: "CPSC 210", year: 2, term: "w1" }],
    });
  });

  it("refuses unknown courses and edits that don't fit the plan", async () => {
    const run = (changes: unknown[]) => executeTool("edit_plan", { changes }, search, records);
    await expect(run([{ action: "add", course: "CPSC 999", year: 2, term: "w1" }])).resolves.toMatchObject({
      error: true,
      result: { error: "Not UBC Vancouver courses: CPSC 999." },
    });
    await expect(run([{ action: "remove", course: "CPSC 210" }])).resolves.toMatchObject({
      result: { error: "CPSC 210 isn't in the plan." },
    });
    await expect(
      executeTool("edit_plan", { changes: [{ action: "remove", course: "CPSC 110" }] }, search),
    ).resolves.toMatchObject({ result: { error: expect.stringContaining("signed-in") } });
  });

  it("asks for more than ten changes to be split into several proposals", async () => {
    const change = { action: "remove", course: "CPSC 110" };
    const out = await executeTool("edit_plan", { changes: Array(11).fill(change) }, search, records);
    expect(out).toMatchObject({
      error: true,
      result: {
        error: "Too many changes (11): one edit_plan call takes at most 10.",
      },
    });
  });

  it("names the faculty a major change also sets", async () => {
    const out = await executeTool(
      "edit_plan",
      { changes: [{ action: "set_major", program: "Computer Science (Major) (BSc)" }] },
      search,
      records,
    );
    expect(out.result).toMatchObject({
      changes: [expect.stringMatching(/^Set your major to Computer Science \(Major\) \(BSc\) and your faculty to .+/)],
    });
  });
});

describe("progress", () => {
  it("treats terms before the current one in the student's year as completed", () => {
    const years = [
      {
        id: "1",
        label: "Year 1",
        terms: [{ season: "w1" as const, kind: "study" as const, blocks: [{ id: "a", code: "A 100" }] }],
      },
      {
        id: "2",
        label: "Year 2",
        terms: [
          { season: "w1" as const, kind: "study" as const, blocks: [{ id: "b", code: "B 200" }] },
          { season: "w2" as const, kind: "study" as const, blocks: [{ id: "c", code: "C 200" }] },
        ],
      },
    ];
    const december = new Date("2026-12-05T20:00:00Z");
    expect(Object.fromEntries(courseStatuses(years, 2, december))).toEqual({
      "A 100": "completed",
      "B 200": "in_progress",
      "C 200": "planned",
    });
    expect(courseStatuses(years, undefined, december).get("A 100")).toBe("planned");
  });

  it("keeps a course completed when it is placed again in a later term", () => {
    const years = [
      {
        id: "1",
        label: "Year 1",
        terms: [{ season: "w1" as const, kind: "study" as const, blocks: [{ id: "a", code: "MATH 100" }] }],
      },
      {
        id: "3",
        label: "Year 3",
        terms: [{ season: "w1" as const, kind: "study" as const, blocks: [{ id: "b", code: "MATH 100" }] }],
      },
    ];
    expect(courseStatuses(years, 2, new Date("2026-12-05T20:00:00Z")).get("MATH 100")).toBe("completed");
  });

  it("asks for a fuller name when the program name has only short words", async () => {
    await expect(findProgram("CS", false)).resolves.toMatch(/too short/);
    await expect(findProgram("BA", true)).resolves.toMatch(/too short to pick a minor/);
  });
});

describe("program names from u:plan", () => {
  it("shows the program ids and takes the shown major name back", async () => {
    const saved = { ...plan, faculty: "The Faculty of Science", major: "sci-computer-science-major" };
    const shown = await getUserRecord("plan", { plan: async () => saved });
    expect(shown).toMatchObject({
      major: "Computer Science (Major) (BSc)",
      major_id: "sci-computer-science-major",
    });
    const found = await findProgram(String(shown.major), false, saved.faculty);
    expect(typeof found === "string" ? found : found.id).toBe("sci-computer-science-major");
    // Same title in another degree: the degree in the shown form picks it.
    const arts = await findProgram("Computer Science (Major) (BA)", false);
    expect(typeof arts === "string" ? arts : arts.id).toBe("arts-computer-science-major");
  });

  it("reads plan changes sent as JSON text or as one bare change", async () => {
    const search = {
      index: () => ({ getDocuments: async () => ({ results: [{ code: "CPSC_V 210" }] }) }),
    } as unknown as SearchClient;
    const records = { records: { plan: async () => plan } };
    const change = { action: "add", course: "CPSC 210", year: 2, term: "w1" };
    for (const changes of [JSON.stringify([change]), change]) {
      const out = await executeTool("edit_plan", { changes }, search, records);
      expect(out.result).toMatchObject({
        status: "waiting_for_allow",
        changes: ["Add CPSC 210 to Year 2, Winter Term 1"],
      });
    }
  });
});
