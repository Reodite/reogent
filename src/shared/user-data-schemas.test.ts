import { describe, expect, it } from "vitest";
import { parseProfile } from "./profile";
import { parseWith } from "./schema";
import {
  activityBlockListSchema,
  citationListSchema,
  CLEARED_TOOL_RESULT,
  degreePlanSchema,
  fitActivity,
  savedScheduleSchema,
  sharerPersonDataSchema,
} from "./user-data-schemas";

const validPlan = {
  schemaVersion: 2,
  years: Array.from({ length: 3 }, (_, index) => ({
    id: `year-${index + 1}`,
    label: `Year ${index + 1}`,
    terms: [
      { season: "w1", kind: "study", blocks: [{ id: `block-${index + 1}`, code: "CPSC 110" }] },
      { season: "w2", kind: "study", blocks: [] },
    ],
  })),
  faculty: null,
  major: null,
  minor: null,
  coop: false,
  sidebarCollapsed: false,
  lookupQuery: "",
  ignoredBlocks: [],
  checkedRequirements: [],
};

const validPerson = {
  handle: "Ada",
  avatar: { kind: "initials", initials: "AD", color: "#4d9de0" },
  schedule: {
    sections: [
      {
        id: "CPSC-221-101",
        courseCode: "CPSC_V 221",
        title: "Algorithms",
        component: "Lecture",
        instructors: ["Ada Instructor"],
        meetings: [{ days: ["Mon", "Wed"], startMin: 780, endMin: 840, raw: "MW 1-2" }],
      },
    ],
    importedAt: "2026-01-01T00:00:00.000Z",
  },
};

describe("user data schemas", () => {
  it("accepts the current persisted degree planner payload", () => {
    expect(degreePlanSchema.parse(validPlan)).toEqual(validPlan);
  });

  it.each([
    [{ ...validPlan, schemaVersion: 1 }, "value.schemaVersion"],
    [{ ...validPlan, termsPerYear: 2 }, "value.termsPerYear"],
    [
      {
        ...validPlan,
        years: validPlan.years.map((year, index) =>
          index === 0 ? { ...year, terms: [{ season: "w1", kind: "study", blocks: [] }] } : year,
        ),
      },
      "at least 2 items",
    ],
    [
      {
        ...validPlan,
        years: validPlan.years.map((year, index) =>
          index === 0 ? { ...year, terms: [year.terms[0], { ...year.terms[1], season: "w1" }] } : year,
        ),
      },
      "unique seasons",
    ],
    [
      {
        ...validPlan,
        years: validPlan.years.map((year, index) =>
          index === 0
            ? {
                ...year,
                terms: [{ ...year.terms[0], blocks: [{ id: "b1", code: "CPSC 110", extra: true }] }, year.terms[1]],
              }
            : year,
        ),
      },
      "blocks[0].extra",
    ],
    [{ ...validPlan, unknown: true }, "unknown"],
  ])("rejects invalid plans with a useful path (%s)", (plan, errorPath) => {
    const parsed = parseWith(degreePlanSchema, plan);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toContain(errorPath);
  });

  it("accepts saved schedules, strips extra data, and rejects malformed entries", () => {
    expect(
      savedScheduleSchema.parse({
        entries: [{ code: "CPSC 110", section: "101", term: "2026W1" }],
        activeTerm: "2026W1",
      }),
    ).toEqual({ entries: [{ code: "CPSC 110", section: "101", term: "2026W1" }], activeTerm: "2026W1" });
    expect(parseWith(savedScheduleSchema, { entries: [{ code: "CPSC 110", section: "", term: "2026W1" }] }).ok).toBe(
      false,
    );
    expect(savedScheduleSchema.parse({ entries: [], arbitrary: true })).toEqual({ entries: [] });
    expect(
      savedScheduleSchema.parse({
        entries: [{ code: "CPSC 110", section: "101", term: "2026W1", extra: true }],
        activeTerm: "2026W1",
        arbitrary: true,
      }),
    ).toEqual({ entries: [{ code: "CPSC 110", section: "101", term: "2026W1" }], activeTerm: "2026W1" });
  });

  it("accepts valid sharer data and rejects bad meeting ranges and avatar payloads", () => {
    expect(sharerPersonDataSchema.parse(validPerson)).toEqual(validPerson);
    expect(
      parseWith(sharerPersonDataSchema, {
        ...validPerson,
        schedule: {
          ...validPerson.schedule,
          sections: validPerson.schedule.sections.map((section) => ({
            ...section,
            meetings: [{ days: ["Mon"], startMin: 600, endMin: 600, raw: "bad" }],
          })),
        },
      }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("startMin to be less than endMin") });
    expect(
      parseWith(sharerPersonDataSchema, {
        ...validPerson,
        avatar: { kind: "image", color: "red", imageDataUrl: "data:image/svg+xml;base64,AAAA" },
      }).ok,
    ).toBe(false);
  });

  it.each([
    [{ kind: "emoji", color: "#123456" }, "emoji"],
    [{ kind: "emoji", emoji: "", color: "#123456" }, "emoji"],
    [{ kind: "emoji", emoji: "   ", color: "#123456" }, "emoji"],
    [{ kind: "emoji", emoji: "🌿", initials: "AD", color: "#123456" }, "initials"],
    [{ kind: "emoji", emoji: "🌿", imageDataUrl: "data:image/jpeg;base64,AAAA", color: "#123456" }, "imageDataUrl"],
    [{ kind: "initials", color: "#123456" }, "initials"],
    [{ kind: "initials", initials: "", color: "#123456" }, "initials"],
    [{ kind: "initials", initials: "   ", color: "#123456" }, "initials"],
    [{ kind: "initials", initials: "AD", emoji: "🌿", color: "#123456" }, "emoji"],
    [
      {
        kind: "initials",
        initials: "AD",
        imageDataUrl: "data:image/jpeg;base64,AAAA",
        color: "#123456",
      },
      "imageDataUrl",
    ],
    [{ kind: "image", color: "#123456" }, "imageDataUrl"],
    [{ kind: "image", imageDataUrl: "data:image/jpeg;base64,", color: "#123456" }, "imageDataUrl"],
    [{ kind: "image", imageDataUrl: "data:image/jpeg;base64,   ", color: "#123456" }, "imageDataUrl"],
    [{ kind: "image", imageDataUrl: "data:image/jpeg;base64,not-base64!", color: "#123456" }, "imageDataUrl"],
    [{ kind: "image", imageDataUrl: "data:image/jpeg;base64,AAAA====", color: "#123456" }, "imageDataUrl"],
    [{ kind: "image", emoji: "🌿", imageDataUrl: "data:image/jpeg;base64,AAAA", color: "#123456" }, "emoji"],
    [
      {
        kind: "image",
        initials: "AD",
        imageDataUrl: "data:image/svg+xml;base64,AAAA",
        color: "#123456",
      },
      "imageDataUrl",
    ],
  ])("rejects incomplete or mismatched avatar fields (%s)", (avatar) => {
    expect(parseWith(sharerPersonDataSchema, { ...validPerson, avatar }).ok).toBe(false);
  });

  it("accepts an image avatar with fallback initials", () => {
    const avatar = {
      kind: "image",
      initials: "AD",
      imageDataUrl: "data:image/jpeg;base64,AAAA",
      color: "#123456",
    };
    expect(sharerPersonDataSchema.parse({ ...validPerson, avatar }).avatar).toEqual(avatar);
  });

  it("retains profile trimming and omission semantics through the shared schema", () => {
    expect(parseProfile({ preferred_name: " Ada ", program: "  ", year: 3 })).toEqual({
      ok: true,
      value: { preferred_name: "Ada", year: 3 },
    });
    expect(parseProfile({ preferred_name: 4 })).toMatchObject({
      ok: false,
      error: expect.stringContaining("preferred_name"),
    });
  });

  it("validates persisted chat activity and citation payloads", () => {
    const citations = [{ index: 1, label: "Course", kind: "course", used: true, tool: "get_course" }];
    const activity = [
      { type: "thinking", content: "Checking course data" },
      { type: "tool_call", content: "get_course", input: { code: "CPSC 110" }, result: { credits: 3 } },
    ];
    expect(activityBlockListSchema.parse(activity)).toEqual(activity);
    expect(citationListSchema.parse(citations)).toEqual(citations);
    expect(parseWith(activityBlockListSchema, [{ type: "unknown", content: "x" }]).ok).toBe(false);
    expect(parseWith(citationListSchema, [{ ...citations[0], index: 0 }]).ok).toBe(false);
  });

  it("fits a turn's activity into what one stored answer holds", () => {
    const deep = (n: number): unknown => (n === 0 ? 1 : { a: deep(n - 1) });
    const calls = Array.from({ length: 210 }, (_, i) => ({
      type: "tool_call" as const,
      content: "search",
      input: { query: `q${i}` },
      result: { n: i },
    }));
    const activity = [
      { type: "thinking" as const, content: "x".repeat(40_000) },
      { type: "tool_call" as const, content: "get", result: deep(20) },
      ...calls,
    ];
    const before = JSON.stringify(activity);

    const fitted = fitActivity(activity);
    expect(() => activityBlockListSchema.parse(fitted)).not.toThrow();
    // Thinking goes first, then the oldest blocks; the newest stay as they were.
    expect(fitted).toHaveLength(200);
    expect(fitted.some((block) => block.type === "thinking")).toBe(false);
    expect(fitted.at(-1)).toEqual(calls.at(-1));
    expect(JSON.stringify(activity)).toBe(before);

    // A result the schema can't store is cleared rather than failing the whole save.
    expect(fitActivity([activity[1]])).toEqual([{ type: "tool_call", content: "get", result: CLEARED_TOOL_RESULT }]);
    expect(fitActivity([activity[0]])[0].content).toHaveLength(32_000);
  });
});
