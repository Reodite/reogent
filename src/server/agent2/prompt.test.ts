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

it("asks for batched lookups in two tool turns and no cards for pages", () => {
  expect(SYSTEM_PROMPT).toContain("two tool turns per answer");
  expect(SYSTEM_PROMPT).toContain("run every search the question needs together");
  expect(SYSTEM_PROMPT).toContain("Set type when the question asks for a specific record type or dataset");
  expect(SYSTEM_PROMPT).toContain("Call show with every structured ref your answer mentions");
  expect(SYSTEM_PROMPT).toContain("never show cards");
  expect(SYSTEM_PROMPT).toContain("Never call show for a page or document ref (d:)");
});
