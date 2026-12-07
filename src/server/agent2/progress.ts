// Degree-requirement progress for the signed-in student's saved plan, computed with the
// same rules and data files as the planner's Progress panel.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { SEASON_ORDER, type Season, type Year } from "@/src/lib/planner-model";
import {
  evaluateCategory,
  type DegreeRecord,
  type DegreeRules,
  type PlannedCourse,
  type RegistryEntry,
  type RequirementCategory,
  type StructuredRequirements,
} from "@/src/lib/program-requirements";
import { isRequirementMet, parseProgramYears, requirementKey, type ParsedProgramYears } from "@/src/lib/program-years";
import type { SearchClient } from "@/src/server/core/types";

type Rec = Record<string, unknown>;

interface PlannerData {
  registry: RegistryEntry[];
  overlay: Record<string, Omit<StructuredRequirements, "kind">>;
  rules: Record<string, DegreeRules>;
  subjectFaculty: Record<string, string>;
  records: () => Promise<Map<string, DegreeRecord>>;
}

const read = async <T>(file: string): Promise<T> =>
  JSON.parse(await readFile(join(process.cwd(), "public", "data", file), "utf8")) as T;

/** Caches a load once it succeeds; a failed load runs again on the next call. */
function cacheSuccess<T>(load: () => Promise<T>): () => Promise<T> {
  let cached: Promise<T> | undefined;
  return () => {
    if (!cached) {
      const loading = load();
      cached = loading;
      loading.catch(() => {
        if (cached === loading) cached = undefined;
      });
    }
    return cached;
  };
}

/** The planner's program registry, read once from public/data. */
export const programRegistry = cacheSuccess(() => read<RegistryEntry[]>("program_registry.json"));

/** The planner's program files, read once from public/data. */
export const plannerData = cacheSuccess(async (): Promise<PlannerData> => {
  const [registry, overlay, rules, subjectFaculty] = await Promise.all([
    programRegistry(),
    read<PlannerData["overlay"]>("program_requirements.json"),
    read<PlannerData["rules"]>("degree_rules.json"),
    read<Record<string, string>>("subject_faculties.json"),
  ]);
  return {
    registry,
    overlay,
    rules,
    subjectFaculty,
    records: cacheSuccess(() =>
      read<DegreeRecord[]>("degree_programs.json").then((list) => new Map(list.map((r) => [r.url, r]))),
    ),
  };
});

export async function programById(id: string | null | undefined): Promise<RegistryEntry | null> {
  if (!id) return null;
  const registry = await programRegistry();
  return registry.find((e) => e.id === id || e.url === id) ?? null;
}

/**
 * Whether a plan's major and minor are programs the planner offers: each is null, or a
 * registry id (or legacy calendar URL) of a non-minor program for the major and of a minor
 * for the minor. Returns what is wrong, or null when both are fine.
 */
export async function invalidPlanPrograms(major: unknown, minor: unknown): Promise<string | null> {
  const registry = await programRegistry();
  const known = (value: unknown, isMinor: boolean) =>
    value === null ||
    value === undefined ||
    (typeof value === "string" &&
      registry.some((e) => (e.id === value || e.url === value) && (e.kind === "minor") === isMinor));
  if (!known(major, false)) return `Unknown major "${String(major)}".`;
  if (!known(minor, true)) return `Unknown minor "${String(minor)}".`;
  return null;
}

/**
 * A program's year-by-year checklist, which the planner shows (and lets the student tick) only for a
 * program with no structured requirements, read from its calendar page. Null when it has none.
 */
async function checklistFor(entry: RegistryEntry): Promise<{ url: string; parsed: ParsedProgramYears } | null> {
  const d = await plannerData();
  if ([entry.id, entry.url, ...entry.source_urls].some((k) => d.overlay[k])) return null;
  const records = await d.records();
  const url = [entry.url, ...entry.source_urls].find((u) => records.has(u));
  const record = url ? records.get(url) : undefined;
  return record && url ? { url, parsed: parseProgramYears(record.text) } : null;
}

/** Whether a checklist parsed to any item. One that didn't can't say which ticks are its own. */
const readable = (parsed: ParsedProgramYears) => parsed.years.some((year) => year.items.length > 0);

/** The most ticks a saved plan keeps; a checklist has a few dozen items. */
export const MAX_CHECKED_REQUIREMENTS = 500;

/**
 * The ticked checklist items worth saving: keys of the major's or minor's checklist, as the planner
 * builds them, each once and at most MAX_CHECKED_REQUIREMENTS. Ticks left from another program or
 * made up by a client are dropped rather than refused, so an older client can still save. When the
 * major's or minor's calendar page has a checklist that parses to no items, nothing can be checked,
 * so every tick is kept as sent: a parse that fails must not delete the student's ticks.
 */
export async function knownCheckedRequirements(checked: string[], major: unknown, minor: unknown): Promise<string[]> {
  const unique = [...new Set(checked)];
  if (!unique.length) return [];
  const keys = new Set<string>();
  for (const id of [major, minor]) {
    const entry = typeof id === "string" ? await programById(id) : null;
    const checklist = entry ? await checklistFor(entry) : null;
    if (!checklist) continue;
    if (!readable(checklist.parsed)) return unique.slice(0, MAX_CHECKED_REQUIREMENTS);
    for (const year of checklist.parsed.years)
      for (const item of year.items) keys.add(requirementKey(checklist.url, year.label, item));
  }
  return unique.filter((k) => keys.has(k)).slice(0, MAX_CHECKED_REQUIREMENTS);
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\(|\)|,/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Finds a planner program by id or title; minors only when `minor` is set. Among programs
 * with the same title, the one in `faculty` wins; otherwise the caller gets the choices.
 */
export async function findProgram(
  name: string,
  minor: boolean,
  faculty?: string | null,
): Promise<RegistryEntry | string> {
  const { registry } = await plannerData();
  const pool = registry.filter((e) => (e.kind === "minor") === minor);
  const byId = pool.find((e) => e.id === name);
  if (byId) return byId;
  const q = norm(name);
  const words = q.split(" ").filter((w) => w.length > 2);
  // u:plan shows a major as "Title (Degree)"; that form names one program.
  const shown = pool.filter((e) => norm(`${e.title} (${e.degree})`) === q);
  if (shown.length === 1) return shown[0];
  const exact = shown.length ? shown : pool.filter((e) => norm(e.title) === q);
  // Only short words such as "CS" would match every program, so ask for the full title.
  if (!exact.length && !words.length)
    return `"${name}" is too short to pick a ${minor ? "minor" : "program"}; pass its full title or id.`;
  const hits = exact.length
    ? exact
    : pool.filter((e) => words.every((w) => norm(`${e.title} ${e.degree}`).includes(w)));
  const inFaculty = hits.filter((e) => e.faculty === faculty);
  if (hits.length === 1) return hits[0];
  if (inFaculty.length === 1) return inFaculty[0];
  const options = (hits.length ? hits : pool.filter((e) => words.some((w) => norm(e.title).includes(w))))
    .slice(0, 8)
    .map((e) => `${e.title} (${e.degree}, id ${e.id})`);
  return options.length
    ? `"${name}" matches several programs; pass one id: ${options.join("; ")}.`
    : `No ${minor ? "minor" : "program"} matches "${name}".`;
}

/** Course credits by code, from the course index. Unknown codes count 0, as in the planner. */
async function creditsFor(codes: string[], s: SearchClient): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!codes.length) return out;
  const indexed = codes.map((c) => c.replace(/^([A-Z]{2,4})\s/, "$1_V "));
  const res = await s.index("courses").getDocuments<{ code: string; credits: number | null }>({
    fields: ["code", "credits"],
    filter: `code IN [${indexed.map((c) => JSON.stringify(c)).join(", ")}]`,
    limit: codes.length,
  });
  for (const doc of res.results) out.set(doc.code.replace("_V ", " "), doc.credits ?? 0);
  return out;
}

const SEASON_NAMES: Record<Season, string> = {
  w1: "Winter Term 1",
  w2: "Winter Term 2",
  s1: "Summer Term 1",
  s2: "Summer Term 2",
};

/** The term in progress on a date: Sep to Dec is W1, Jan to Apr W2, May to Jun S1, Jul to Aug S2. */
export function currentSeason(now: Date): Season {
  const month = Number(now.toLocaleString("en-CA", { timeZone: "America/Vancouver", month: "numeric" }));
  return month >= 9 ? "w1" : month <= 4 ? "w2" : month <= 6 ? "s1" : "s2";
}

type Status = "completed" | "in_progress" | "planned";

const STATUS_RANK: Record<Status, number> = { planned: 0, in_progress: 1, completed: 2 };

/**
 * Sorts planned courses into completed, in progress and planned from the student's year of
 * study. A course placed in more than one term keeps its most advanced status, so a course
 * completed and retaken later still counts as completed.
 */
export function courseStatuses(years: Year[], studyYear: number | undefined, now: Date): Map<string, Status> {
  const out = new Map<string, Status>();
  const season = SEASON_ORDER.indexOf(currentSeason(now));
  years.forEach((year, i) => {
    for (const term of year.terms) {
      const order = SEASON_ORDER.indexOf(term.season);
      const status: Status = !studyYear
        ? "planned"
        : i + 1 < studyYear || (i + 1 === studyYear && order < season)
          ? "completed"
          : i + 1 === studyYear && order === season
            ? "in_progress"
            : "planned";
      for (const block of term.blocks) {
        const prev = out.get(block.code);
        if (!prev || STATUS_RANK[status] > STATUS_RANK[prev]) out.set(block.code, status);
      }
    }
  });
  return out;
}

interface Courses {
  done: PlannedCourse[];
  current: PlannedCourse[];
  all: PlannedCourse[];
}

function categoryProgress(cats: RequirementCategory[], c: Courses, subjectFaculty: Record<string, string>): Rec[] {
  return cats.map((cat) => {
    if (!cat.options.length)
      return { name: cat.name, status: "check yourself", note: (cat.notes ?? "").slice(0, 200) || undefined };
    const meets = (list: PlannedCourse[]) => evaluateCategory(cat, list, subjectFaculty).earned >= cat.credits_required;
    const planned = evaluateCategory(cat, c.all, subjectFaculty);
    const status = meets(c.done)
      ? "complete"
      : meets(c.current)
        ? "in progress"
        : planned.earned >= cat.credits_required
          ? "planned"
          : "missing";
    const options = cat.options.flatMap((o) => o.code ?? (o.subject_pattern ? `${o.subject_pattern}xx` : []));
    return {
      name: cat.name,
      status,
      credits: `${planned.earned}/${cat.credits_required}`,
      ...(planned.matched.length ? { counted: planned.matched } : {}),
      ...(status === "missing" && options.length ? { options: options.slice(0, 10) } : {}),
    };
  });
}

/** What the saved plan completes, covers and still misses for the student's major, minor and degree. */
export async function planProgress(plan: Rec, s: SearchClient, studyYear: number | undefined, now: Date): Promise<Rec> {
  const years = (plan.years as Year[] | undefined) ?? [];
  const statuses = courseStatuses(years, studyYear, now);
  const credits = await creditsFor([...statuses.keys()], s);
  const all = [...statuses.keys()].map((code) => ({ code, credits: credits.get(code) ?? 0 }));
  const done = all.filter((c) => statuses.get(c.code) === "completed");
  const courses: Courses = { done, current: all.filter((c) => statuses.get(c.code) !== "planned"), all };
  const sum = (list: PlannedCourse[]) => list.reduce((n, c) => n + c.credits, 0);
  const d = await plannerData();
  const major = await programById(plan.major as string | null);
  const minor = await programById(plan.minor as string | null);
  const studyIndex = SEASON_ORDER.indexOf(currentSeason(now));
  const out: Rec = {
    ref: "u:progress",
    title: "Your degree progress",
    basis: studyYear
      ? `Courses before Year ${studyYear}, ${SEASON_NAMES[SEASON_ORDER[studyIndex]]} count as completed, from the student's year of study. The planner doesn't record grades or transfer credit.`
      : "The student's year of study is unknown, so every course counts as planned.",
    credits: {
      completed: sum(done),
      in_progress: sum(all.filter((c) => statuses.get(c.code) === "in_progress")),
      planned_later: sum(all.filter((c) => statuses.get(c.code) === "planned")),
    },
  };
  if (!major && !minor)
    return { ...out, note: "No major is selected in the planner, so requirements can't be checked." };

  const programProgress = async (entry: RegistryEntry): Promise<Rec> => {
    const keys = [entry.id, entry.url, ...entry.source_urls];
    const structured = keys.map((k) => d.overlay[k]).find(Boolean);
    if (structured) {
      return {
        program: `${entry.title} (${entry.degree})`,
        ...(structured.total_credits ? { total_credits: structured.total_credits } : {}),
        requirements: categoryProgress(structured.categories, courses, d.subjectFaculty),
      };
    }
    const checklist = await checklistFor(entry);
    if (!checklist) return { program: `${entry.title} (${entry.degree})`, note: "No requirements on file." };
    if (!readable(checklist.parsed))
      return {
        program: `${entry.title} (${entry.degree})`,
        note: "Its calendar page lists requirements that couldn't be read, so they can't be checked here.",
      };
    const { url, parsed } = checklist;
    const checked = new Set(Array.isArray(plan.checkedRequirements) ? (plan.checkedRequirements as string[]) : []);
    const set = (list: PlannedCourse[]) => new Set(list.map((c) => c.code));
    const [doneSet, currentSet, allSet] = [set(done), set(courses.current), set(all)];
    const requirements = parsed.years.flatMap((year) =>
      year.items
        .filter((item) => item.kind === "course")
        .map((item) => ({
          name: `${year.label}: ${item.label}`,
          // A tick is the student's word, not a course in the plan, so it reads apart from course matches.
          status: isRequirementMet(item, doneSet)
            ? "complete"
            : checked.has(requirementKey(url, year.label, item))
              ? "ticked"
              : isRequirementMet(item, currentSet)
                ? "in progress"
                : isRequirementMet(item, allSet)
                  ? "planned"
                  : "missing",
        })),
    );
    return {
      program: `${entry.title} (${entry.degree})`,
      requirements,
      ...(requirements.some((r) => r.status === "ticked")
        ? {
            ticked:
              "Ticked means the student checked it off in the planner with no completed course in the plan to show it, e.g. transfer credit or a course taken elsewhere. It is the student's own word, not checked against their courses.",
          }
        : {}),
    };
  };

  if (major) {
    out.major = await programProgress(major);
    const rules = d.rules[major.degree];
    if (rules)
      out.degree = {
        degree: major.degree,
        ...(rules.total_credits ? { total_credits: rules.total_credits } : {}),
        requirements: categoryProgress(rules.categories, courses, d.subjectFaculty),
      };
  }
  if (minor) out.minor = await programProgress(minor);
  return out;
}
