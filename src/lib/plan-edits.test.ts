import { expect, it } from "vitest";
import {
  applyPlanEdits,
  areEditsApplied,
  describeEdit,
  isEditApplied,
  type EditablePlan,
  type PlanEdit,
} from "./plan-edits";

const plan: EditablePlan = {
  years: [
    {
      id: "y1",
      label: "Year 1",
      terms: [
        { season: "w1", kind: "study", blocks: [{ id: "a", code: "CPSC 110" }] },
        { season: "w2", kind: "coop", blocks: [] },
      ],
    },
  ],
  faculty: null,
  major: null,
  minor: null,
};

it("adds, moves and removes courses, creating years and summer terms as needed", () => {
  const out = applyPlanEdits(plan, [
    { action: "add", course: "CPSC 121", year: 2, term: "s1" },
    { action: "move", course: "CPSC 110", year: 2, term: "w1" },
    { action: "set_major", program: "sci-computer-science-major", title: "CS", faculty: "The Faculty of Science" },
  ]);
  if ("error" in out) throw new Error(out.error);
  expect(out.plan.years[1].terms.map((t) => [t.season, t.blocks.map((b) => b.code)])).toEqual([
    ["w1", ["CPSC 110"]],
    ["w2", []],
    ["s1", ["CPSC 121"]],
  ]);
  expect(out.plan.years[0].terms[0].blocks).toEqual([]);
  expect(out.plan).toMatchObject({ major: "sci-computer-science-major", faculty: "The Faculty of Science" });
  expect(plan.years[0].terms[0].blocks).toHaveLength(1);
  expect(isEditApplied(out.plan, { action: "move", course: "CPSC 110", year: 2, term: "w1" })).toBe(true);
  expect(isEditApplied(out.plan, { action: "remove", course: "CPSC 121" })).toBe(false);
});

it("refuses edits that don't fit the plan", () => {
  expect(applyPlanEdits(plan, [{ action: "add", course: "CPSC 110", year: 2, term: "w1" }])).toEqual({
    error: "CPSC 110 is already in Year 1.",
  });
  expect(applyPlanEdits(plan, [{ action: "remove", course: "MATH 100" }])).toEqual({
    error: "MATH 100 isn't in the plan.",
  });
  expect(applyPlanEdits(plan, [{ action: "add", course: "MATH 100", year: 1, term: "w2" }])).toEqual({
    error: "Year 1, Winter Term 2 is a co-op term.",
  });
  expect(applyPlanEdits(plan, [{ action: "add", course: "MATH 100", year: 7, term: "w1" }])).toMatchObject({
    error: expect.stringContaining("outside"),
  });
});

it("sees a plan as already edited when a course has several edits", () => {
  const edits: PlanEdit[] = [
    { action: "add", course: "CPSC 210", year: 1, term: "w1" },
    { action: "move", course: "CPSC 210", year: 2, term: "w1" },
    { action: "remove", course: "CPSC 110" },
    { action: "set_minor", program: "minor-math", title: "Math" },
  ];
  expect(areEditsApplied(plan, edits)).toBe(false);
  const out = applyPlanEdits(plan, edits);
  if ("error" in out) throw new Error(out.error);
  // Edit by edit, the add no longer matches; the plan as a whole does.
  expect(edits.map((e) => isEditApplied(out.plan, e))).toEqual([false, true, true, true]);
  expect(areEditsApplied(out.plan, edits)).toBe(true);
});

it("describes every field a major change writes, and needs both to see it as applied", () => {
  const edit: PlanEdit = {
    action: "set_major",
    program: "sci-computer-science-major",
    title: "Computer Science (Major) (BSc)",
    faculty: "The Faculty of Science",
  };
  expect(describeEdit(edit)).toBe(
    "Set your major to Computer Science (Major) (BSc) and your faculty to The Faculty of Science",
  );
  expect(isEditApplied({ ...plan, major: edit.program, faculty: "The Faculty of Arts" }, edit)).toBe(false);
  expect(isEditApplied({ ...plan, major: edit.program, faculty: edit.faculty }, edit)).toBe(true);
});
