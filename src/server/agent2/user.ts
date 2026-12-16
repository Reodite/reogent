// The signed-in student's own records, read through get("u:plan"), get("u:progress") and
// get("u:schedule"), and the plan edits that edit_plan proposes.

import {
  applyPlanEdits,
  describeEdit,
  MAX_PLAN_EDITS,
  SEASONS as PLAN_TERMS,
  type EditablePlan,
  type PlanEdit,
} from "@/src/lib/plan-edits";
import type { Season } from "@/src/lib/planner-model";
import type { SearchClient } from "@/src/server/core/types";
import { currentSeason, findProgram, planProgress, programById } from "./progress";

type Rec = Record<string, unknown>;

/** Loaders for the student's saved records; each resolves to null when nothing is saved. */
export interface StudentRecords {
  plan?: () => Promise<unknown | null>;
  schedule?: () => Promise<unknown | null>;
}

const SEASONS: Record<string, string> = {
  w1: "Winter Term 1",
  w2: "Winter Term 2",
  s1: "Summer Term 1",
  s2: "Summer Term 2",
};

/** The next non-co-op term after the current one in the student's year of study. */
function nextPlanTerm(plan: Rec, studyYear: number | undefined, now: Date): Rec | undefined {
  if (!studyYear || !Number.isInteger(studyYear) || studyYear < 1) return undefined;
  const years = Array.isArray(plan.years) ? (plan.years as Rec[]) : [];
  const currentOrder = PLAN_TERMS.indexOf(currentSeason(now));
  for (let i = studyYear - 1; i < years.length; i++) {
    for (const term of (years[i].terms as Rec[] | undefined) ?? []) {
      const season = String(term.season) as Season;
      const order = PLAN_TERMS.indexOf(season);
      if (order < 0 || term.kind === "coop") continue;
      if (i === studyYear - 1 && order <= currentOrder) continue;
      const year = i + 1;
      return { year, term: season, label: `Year ${year}, ${SEASONS[season]}` };
    }
  }
  const year = studyYear + 1;
  return { year, term: "w1", label: `Year ${year}, ${SEASONS.w1}` };
}

/** A saved degree plan as one line per term. */
export function compactPlan(plan: unknown): Rec {
  const p = (plan ?? {}) as Rec;
  const years = Array.isArray(p.years) ? (p.years as Rec[]) : [];
  const terms: string[] = [];
  for (const year of years) {
    for (const term of (year.terms as Rec[] | undefined) ?? []) {
      const label = `${year.label}, ${SEASONS[String(term.season)] ?? term.season}`;
      const codes = ((term.blocks as Rec[] | undefined) ?? []).map((b) => String(b.code));
      if (term.kind === "coop") terms.push(`${label}: co-op`);
      else if (codes.length) terms.push(`${label}: ${codes.join(", ")}`);
    }
  }
  return {
    ref: "u:plan",
    title: "Your degree plan",
    ...(p.faculty ? { faculty: p.faculty } : {}),
    ...(p.major ? { major: p.major } : {}),
    ...(p.minor ? { minor: p.minor } : {}),
    ...(p.coop ? { coop: true } : {}),
    terms: terms.length ? terms : "No courses planned yet.",
  };
}

/** A saved timetable as one line per section. */
export function compactSchedule(schedule: unknown): Rec {
  const entries = ((schedule ?? {}) as Rec).entries;
  const lines = Array.isArray(entries) ? (entries as Rec[]).map((e) => `${e.code} ${e.section} (${e.term})`) : [];
  return { ref: "u:schedule", title: "Your saved timetable", sections: lines.length ? lines : "No sections saved." };
}

/** What a record lookup needs besides the loaders. */
export interface StudentContext {
  search: SearchClient;
  studyYear?: number;
  now: Date;
}

const NO_PLAN = "The student hasn't saved a degree plan.";

export async function getUserRecord(id: string, records: StudentRecords, ctx?: StudentContext): Promise<Rec> {
  if (id === "plan" && records.plan) {
    const plan = (await records.plan()) as Rec | null;
    if (!plan) return { ref: "u:plan", note: NO_PLAN };
    const [major, minor] = await Promise.all([programById(plan.major as string), programById(plan.minor as string)]);
    const shown = compactPlan({
      ...plan,
      major: major ? `${major.title} (${major.degree})` : plan.major,
      minor: minor?.title ?? plan.minor,
    });
    const next = ctx?.now ? nextPlanTerm(plan, ctx.studyYear, ctx.now) : undefined;
    // Ids let edit_plan name the same program back without a title lookup.
    return {
      ...shown,
      ...(major ? { major_id: major.id } : {}),
      ...(minor ? { minor_id: minor.id } : {}),
      ...(next ? { next_term: next } : {}),
    };
  }
  if (id === "progress" && records.plan && ctx) {
    const plan = (await records.plan()) as Rec | null;
    return plan ? planProgress(plan, ctx.search, ctx.studyYear, ctx.now) : { ref: "u:progress", note: NO_PLAN };
  }
  if (id === "schedule" && records.schedule) {
    const schedule = await records.schedule();
    return schedule ? compactSchedule(schedule) : { ref: "u:schedule", note: "The student hasn't saved a timetable." };
  }
  throw new Error(
    `u:${id} is not available. Student records: u:plan, u:progress, u:schedule (signed-in students only).`,
  );
}

const COURSE = /^([A-Za-z]{2,4})[\s_-]*(\d{3}[A-Za-z]?)$/;

/**
 * Checks proposed plan edits against the saved plan without saving anything. The student
 * applies them with the Allow button on the card this result renders.
 */
export async function proposePlanEdits(input: Rec, records: StudentRecords, s: SearchClient): Promise<Rec> {
  if (!records.plan) throw new Error("Plan edits are only available to signed-in students.");
  const plan = ((await records.plan()) as EditablePlan | null) ?? {
    years: [],
    faculty: null,
    major: null,
    minor: null,
  };
  const raw = Array.isArray(input.changes) ? (input.changes as Rec[]) : [];
  if (!raw.length) throw new Error("Pass at least one change.");
  if (raw.length > MAX_PLAN_EDITS)
    throw new Error(
      `Too many changes (${raw.length}): one edit_plan call takes at most ${MAX_PLAN_EDITS}. Split them: propose up to ${MAX_PLAN_EDITS} now and the rest after the student answers.`,
    );
  const edits: PlanEdit[] = [];
  const codes: string[] = [];
  for (const c of raw) {
    const action = String(c.action ?? "");
    if (action === "set_major" || action === "set_minor") {
      const minor = action === "set_minor";
      const name = typeof c.program === "string" ? c.program.trim() : "";
      if (minor && !name) {
        edits.push({ action: "set_minor", program: null, title: null });
        continue;
      }
      const found = await findProgram(name, minor, plan.faculty);
      if (typeof found === "string") throw new Error(found);
      edits.push(
        minor
          ? { action: "set_minor", program: found.id, title: found.title }
          : {
              action: "set_major",
              program: found.id,
              title: `${found.title} (${found.degree})`,
              faculty: found.faculty,
            },
      );
      continue;
    }
    const m = COURSE.exec(String(c.course ?? "").trim());
    if (!m) throw new Error(`"${c.course}" isn't a course code like CPSC 221.`);
    const course = `${m[1].toUpperCase()} ${m[2].toUpperCase()}`;
    if (action === "remove") {
      edits.push({ action, course });
      continue;
    }
    if (action !== "add" && action !== "move")
      throw new Error(`Unknown action "${action}". Actions: add, move, remove, set_major, set_minor.`);
    const term = String(c.term ?? "") as Season;
    if (!PLAN_TERMS.includes(term)) throw new Error(`${course}: term must be one of ${PLAN_TERMS.join(", ")}.`);
    edits.push({ action, course, year: Number(c.year), term });
    if (action === "add") codes.push(course);
  }
  if (codes.length) {
    const indexed = codes.map((c) => c.replace(" ", "_V "));
    const res = await s.index("courses").getDocuments<{ code: string }>({
      fields: ["code"],
      filter: `code IN [${indexed.map((c) => JSON.stringify(c)).join(", ")}]`,
      limit: codes.length,
    });
    const known = new Set(res.results.map((d) => d.code.replace("_V ", " ")));
    const unknown = codes.filter((c) => !known.has(c));
    if (unknown.length) throw new Error(`Not UBC Vancouver courses: ${unknown.join(", ")}.`);
  }
  const applied = applyPlanEdits(plan, edits);
  if ("error" in applied) throw new Error(applied.error);
  return {
    status: "waiting_for_allow",
    note: "Nothing is saved yet. The student sees these changes with Allow and Don't allow buttons. This turn ends here; their next message says which they pressed.",
    changes: edits.map(describeEdit),
    edits,
  };
}
