// Degree-plan edits the assistant proposes. The server only checks and describes them;
// the browser applies them after the student presses Allow, so nothing changes without
// that press.
import { createPlannerId, createPlannerYear, MAX_YEARS, SEASON_ORDER, type Season, type Year } from "./planner-model";

export type PlanEdit =
  | { action: "add"; course: string; year: number; term: Season }
  | { action: "move"; course: string; year: number; term: Season }
  | { action: "remove"; course: string }
  | { action: "set_major"; program: string; title: string; faculty: string }
  | { action: "set_minor"; program: string | null; title: string | null };

/** The plan fields an edit touches; the saved plan and the planner store both have them. */
export interface EditablePlan {
  years: Year[];
  faculty: string | null;
  major: string | null;
  minor: string | null;
}

const TERM_NAMES: Record<Season, string> = {
  w1: "Winter Term 1",
  w2: "Winter Term 2",
  s1: "Summer Term 1",
  s2: "Summer Term 2",
};

export const SEASONS = SEASON_ORDER;

/** The most changes one proposal may hold; a longer list has to be split into several. */
export const MAX_PLAN_EDITS = 10;

export function describeEdit(edit: PlanEdit): string {
  switch (edit.action) {
    case "add":
      return `Add ${edit.course} to Year ${edit.year}, ${TERM_NAMES[edit.term]}`;
    case "move":
      return `Move ${edit.course} to Year ${edit.year}, ${TERM_NAMES[edit.term]}`;
    case "remove":
      return `Remove ${edit.course}`;
    case "set_major":
      // Names every field the edit writes: the major and the faculty it belongs to.
      return edit.faculty
        ? `Set your major to ${edit.title} and your faculty to ${edit.faculty}`
        : `Set your major to ${edit.title}`;
    case "set_minor":
      return edit.title ? `Set your minor to ${edit.title}` : "Clear your minor";
  }
}

function locate(years: Year[], course: string): { year: number; season: Season } | null {
  for (const [i, year] of years.entries())
    for (const term of year.terms)
      if (term.blocks.some((b) => b.code === course)) return { year: i + 1, season: term.season };
  return null;
}

/** Applies edits in order. Returns the new plan, or the first edit that can't apply and why. */
export function applyPlanEdits<P extends EditablePlan>(plan: P, edits: PlanEdit[]): { plan: P } | { error: string } {
  let years: Year[] = structuredClone(plan.years);
  let { faculty, major, minor } = plan;
  for (const edit of edits) {
    if (edit.action === "set_major") {
      major = edit.program;
      faculty = edit.faculty;
      continue;
    }
    if (edit.action === "set_minor") {
      minor = edit.program;
      continue;
    }
    const at = locate(years, edit.course);
    if (edit.action === "add" && at) return { error: `${edit.course} is already in Year ${at.year}.` };
    if (edit.action !== "add" && !at) return { error: `${edit.course} isn't in the plan.` };
    if (edit.action !== "add")
      years = years.map((y) => ({
        ...y,
        terms: y.terms.map((t) => ({ ...t, blocks: t.blocks.filter((b) => b.code !== edit.course) })),
      }));
    if (edit.action === "remove") continue;
    if (!Number.isInteger(edit.year) || edit.year < 1 || edit.year > MAX_YEARS)
      return { error: `Year ${edit.year} is outside the plan's 1 to ${MAX_YEARS} years.` };
    if (!SEASONS.includes(edit.term)) return { error: `Unknown term ${edit.term}.` };
    while (years.length < edit.year) years.push(createPlannerYear(years.length));
    const year = years[edit.year - 1];
    let term = year.terms.find((t) => t.season === edit.term);
    if (!term) {
      term = { season: edit.term, kind: "study", blocks: [] };
      year.terms = [...year.terms, term].sort((a, b) => SEASONS.indexOf(a.season) - SEASONS.indexOf(b.season));
    }
    if (term.kind !== "study") return { error: `Year ${edit.year}, ${TERM_NAMES[edit.term]} is a co-op term.` };
    term.blocks.push({ id: createPlannerId(), code: edit.course });
  }
  return { plan: { ...plan, years, faculty, major, minor } };
}

/**
 * Whether the plan already looks as it would after all the edits. Only the last edit of
 * each course (or of the major or minor) counts, so [add X to Year 1, move X to Year 2] is
 * applied when X is in Year 2.
 */
export function areEditsApplied(plan: EditablePlan, edits: PlanEdit[]): boolean {
  const last = new Map<string, PlanEdit>();
  for (const edit of edits) {
    const key = edit.action === "set_major" || edit.action === "set_minor" ? edit.action : `course:${edit.course}`;
    last.set(key, edit);
  }
  return [...last.values()].every((edit) => isEditApplied(plan, edit));
}

/** Whether the plan already reflects an edit, so a reloaded card can show it as applied. */
export function isEditApplied(plan: EditablePlan, edit: PlanEdit): boolean {
  switch (edit.action) {
    case "add":
    case "move": {
      const at = locate(plan.years, edit.course);
      return !!at && at.year === edit.year && at.season === edit.term;
    }
    case "remove":
      return !locate(plan.years, edit.course);
    case "set_major":
      return plan.major === edit.program && (!edit.faculty || plan.faculty === edit.faculty);
    case "set_minor":
      return plan.minor === edit.program;
  }
}
