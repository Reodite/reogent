import { describe, expect, it } from "vitest";
import type { SearchClient } from "../core/types";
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
    const out = await executeTool("get", { ref: "u:plan" }, {} as SearchClient, { plan: async () => plan });
    expect(out.result).toMatchObject({ ref: "u:plan", major: "Computer Science" });
  });
});
