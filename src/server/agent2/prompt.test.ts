import { describe, expect, it } from "vitest";
import { SYSTEM_PROMPT, systemPrompt } from "./prompt";

const PLAN_SAVED = "They have a saved degree plan (u:plan); get reads it and their requirement progress (u:progress).";
const PLAN_NONE = "They have no saved degree plan yet; edit_plan can propose one.";
const PLAN_FAILED = "Their degree plan (u:plan) couldn't be loaded just now; you can retry reading u:plan with get.";
const SCHEDULE_SAVED = "They have a saved timetable (u:schedule); get reads it.";
const SCHEDULE_NONE = "They have no saved timetable yet.";
const SCHEDULE_FAILED =
  "Their timetable (u:schedule) couldn't be loaded just now; you can retry reading u:schedule with get.";

const withRecords = (...lines: string[]) => [SYSTEM_PROMPT, "", "About the student:", ...lines].join("\n");

describe("systemPrompt's student records", () => {
  it("says which records are saved and how to read them", () => {
    expect(systemPrompt(null, { plan: "saved", schedule: "saved" })).toBe(withRecords(PLAN_SAVED, SCHEDULE_SAVED));
  });

  it("says plainly what isn't saved yet, without offering it to read", () => {
    const text = systemPrompt(null, { plan: "none", schedule: "none" });
    expect(text).toBe(withRecords(PLAN_NONE, SCHEDULE_NONE));
    expect(text).not.toContain("u:");
  });

  it("says a record that failed to load couldn't be loaded and can be retried, not that it is saved or missing", () => {
    const text = systemPrompt(null, { plan: true, schedule: true });
    expect(text).toBe(withRecords(PLAN_FAILED, SCHEDULE_FAILED));
    expect(text).not.toContain("saved");
  });

  it("tells each record's state apart in one prompt", () => {
    expect(systemPrompt(null, { plan: true, schedule: "none" })).toBe(withRecords(PLAN_FAILED, SCHEDULE_NONE));
    expect(systemPrompt(null, { plan: "saved", schedule: true })).toBe(withRecords(PLAN_SAVED, SCHEDULE_FAILED));
    expect(systemPrompt(null, { plan: "none", schedule: false })).toBe(withRecords(PLAN_NONE));
  });

  it("follows the profile with the records", () => {
    expect(systemPrompt({ preferred_name: "Max", year: 2 }, { plan: "saved", schedule: false })).toBe(
      withRecords("Name: Max", "Year: 2", PLAN_SAVED),
    );
  });

  it("is the fixed prompt for a student who isn't signed in", () => {
    expect(systemPrompt(null, { plan: false, schedule: false })).toBe(SYSTEM_PROMPT);
  });
});

it("keeps the fixed prompt short and states exact search and answer rules", () => {
  expect(SYSTEM_PROMPT.length).toBeLessThan(1800);
  for (const rule of [
    "Never present false data.",
    "never guess or use outside knowledge",
    "state only what records support",
    'say "I don\'t know"',
    "If records conflict, say it is uncertain and cite both.",
    "One query per item; batch separate searches in one turn.",
    "Keep the student's words; add exact names, codes and numbers",
    "omit UBC and Vancouver",
    "add no unstated details",
    "Set type for the record kind or dataset asked for.",
    "Leave it out for general questions or likely pages (policies, eligibility, schedules, deadlines, changes).",
    "Set match to exact for names, codes, numbers; meaning for plain language.",
    "Map stated constraints to filter, sort, near and date; never add unstated ones.",
    "Structured records rank above pages for the same entity; read related pages.",
    "Check more and note.",
    "Retry only missing facts; never repeat a successful lookup. Reuse earlier results.",
    "Batch get and show calls in one turn.",
    "Call get for every fact and number you state.",
    "If an excerpt lacks a fact, get a promising ref, not the first result.",
    "A page without a part returns full text if it fits.",
    "For a program, pass the full province, country or curriculum as part.",
    "Call show for every structured ref you mention",
    "search, get and walk_time never show cards",
    "Never call show for page or document (d:), food (f:), person (h:) or library-hours refs; show returns no data.",
    "Include key facts and numbers in text and cards/charts.",
    "Cite each fact with its ref",
    "If the student has a plan or timetable, get it first, then batch follow-ups.",
  ]) {
    expect(SYSTEM_PROMPT).toContain(rule);
  }
  expect(SYSTEM_PROMPT).not.toContain("two tool turns per answer");
});
