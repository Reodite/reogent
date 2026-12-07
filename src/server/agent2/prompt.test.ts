import { describe, expect, it } from "vitest";
import { SYSTEM_PROMPT, systemPrompt } from "./prompt";

describe("systemPrompt's student records", () => {
  it("offers saved records to read", () => {
    const text = systemPrompt(null, { plan: "saved", schedule: "saved" });
    expect(text).toContain(
      "You can read their degree plan (u:plan), requirement progress (u:progress) and timetable (u:schedule) with get.",
    );
    expect(text).not.toContain("no saved");
  });

  it("says plainly what isn't saved yet, without offering it to read", () => {
    const text = systemPrompt(null, { plan: "none", schedule: "none" });
    expect(text).toContain("They have no saved degree plan yet; edit_plan can propose one.");
    expect(text).toContain("They have no saved timetable yet.");
    expect(text).not.toContain("u:plan");
    expect(text).not.toContain("u:progress");
    expect(text).not.toContain("u:schedule");
  });

  it("offers a record that couldn't be loaded without claiming it exists", () => {
    const text = systemPrompt(null, { plan: true, schedule: false });
    expect(text).toContain("You can read their degree plan (u:plan), requirement progress (u:progress) with get.");
    expect(text).not.toContain("u:schedule");
    expect(text).not.toContain("no saved");
  });

  it("is the fixed prompt for a student who isn't signed in", () => {
    expect(systemPrompt(null, { plan: false, schedule: false })).toBe(SYSTEM_PROMPT);
  });
});
