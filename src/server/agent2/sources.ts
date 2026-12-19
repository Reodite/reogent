// Each record type picks its own lookup behind search/get: keyword indexes for exact
// data, live APIs for dated data, and section-level search over page text.

import { isEmptyResult } from "@/src/server/core/errors";
import type { SearchClient, ToolDef } from "@/src/server/core/types";
import { defaultSession, isSession } from "@/src/server/course-records";
import { modules } from "@/src/server/modules";
import { getSessionRecord } from "@/src/server/modules/courses";
import type { DocumentDoc } from "@/src/server/modules/documents";
import { courseAverage } from "@/src/server/modules/grades";
import { PLACE_CATEGORIES } from "@/src/server/modules/places";
import { programPhrase, rankProgramMatches } from "@/src/server/modules/tuition";
import { canonicalSourceUrl } from "@/src/shared/citations/url";
import { extractCourseCodes, stripCampusSuffix } from "@/src/shared/course-code";
import type { StudentProfile } from "@/src/shared/profile";
import { Meilisearch } from "meilisearch";
import { baseKeywords, keywordWords, queryWindows, rankCandidates, type RankingCandidate } from "./ranking";
import { parseRef, ref, type Prefix } from "./refs";

type Rec = Record<string, unknown>;

const TOOLS = new Map<string, ToolDef>(modules.flatMap((m) => m.tools).map((t) => [t.spec.name, t]));

/**
 * A client that sends `signal` with every request, so an abort cancels requests in flight and
 * fails any later one before it reaches the network, however deep in a tool's helpers it is.
 * meilisearch-js lays the client's requestInit over each request's own options; its type
 * leaves out signal because one client usually serves many callers, and this one serves one
 * call. A stand-in that is not a Meilisearch client, as in tests, comes back as it is.
 */
export function withSignal(s: SearchClient, signal?: AbortSignal): SearchClient {
  if (!signal || !(s instanceof Meilisearch)) return s;
  const requestInit: RequestInit = { ...s.config.requestInit, signal };
  return new Meilisearch({ ...s.config, requestInit });
}

/**
 * Runs an existing dataset tool by name. The tool gets `signal` and a client that sends it,
 * so an abort cancels its Meilisearch requests. Shared upstream reads (src/server/live.ts)
 * are not cancelled, since other callers may wait on them; tools check the signal around them.
 */
export async function run(name: string, input: Rec, search: SearchClient, signal?: AbortSignal): Promise<Rec> {
  signal?.throwIfAborted();
  const tool = TOOLS.get(name);
  if (!tool) throw new Error(`Unknown tool ${name}`);
  // A tool may skip or reword a lookup that failed; after an abort, report the abort instead.
  const result = await tool.execute(input, withSignal(search, signal), signal).catch((error: unknown) => {
    signal?.throwIfAborted();
    throw error;
  });
  signal?.throwIfAborted();
  return result as Rec;
}

const DROP =
  /^(id|lat|lon|latitude|longitude|map_url|photo|photos|aliases|_.*|.*_sha256|source_records?|source_record_id|source_id|retrieved_at|campus|timezone|api_url|upstream_id|format|warnings|producer|routing|extraction|alternate_urls|hours_id|branch_id|booking_lid|location_term_id|selectionKey|variant|depth)$/;
const STRING_CHARS = 400;
const EXCERPT_CHARS = 2_000;

/** Drops ids, coordinates, nulls and markup; caps long strings and lists. Page excerpts keep
 * their surrounding context instead of the normal string cap. */
export function compact(value: unknown, depth = 0, stringLimit = STRING_CHARS): unknown {
  if (value === null || value === undefined || value === "") return undefined;
  if (typeof value === "string") {
    const text = value
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    return text.length > stringLimit ? `${text.slice(0, stringLimit)}…` : text || undefined;
  }
  if (Array.isArray(value)) {
    const items = value
      .slice(0, 8)
      .map((v) => compact(v, depth + 1, stringLimit))
      .filter((v) => v !== undefined);
    if (items.length === 0) return undefined;
    return value.length > 8 ? [...items, `+${value.length - 8} more`] : items;
  }
  if (typeof value === "object") {
    if (depth > 3) return undefined;
    const out: Rec = {};
    for (const [k, v] of Object.entries(value as Rec)) {
      if (DROP.test(k)) continue;
      const c = compact(v, depth + 1, k === "excerpt" ? EXCERPT_CHARS : stringLimit);
      if (c !== undefined) out[k] = c;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return value;
}

const courseRef = (code: string) => {
  const [subject = "", number = ""] = code.split(" ");
  return ref("c", `${stripCampusSuffix(subject)} ${number}`);
};

/** "MATH_V 152" reads as "MATH 152". */
const plainCodes = (text: unknown) => (typeof text === "string" ? text.replace(/\b([A-Z]{2,5})_V\b/g, "$1") : text);

function courseSummary(c: Rec): Rec {
  const sections = (c.sections as Rec[] | undefined) ?? [];
  const prerequisite = plainCodes(c.prerequisite);
  return {
    ref: courseRef(String(c.code)),
    title: c.title,
    credits: c.credits,
    description: c.description,
    prerequisite,
    ...(prerequisite ? {} : { no_prerequisites: true }),
    corequisite: plainCodes(c.corequisite),
    terms: c.terms,
    sections: sections.length || undefined,
    grade_avg: c.grade_avg,
    session: c.session,
    note: c.note,
  };
}

const withRef = (prefix: Prefix, idKey: string) => (r: Rec) => ({ ref: ref(prefix, String(r[idKey])), ...r });

const placeKey = (name: unknown) =>
  String(name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");

/** Adds supporting records whose names are not already present. */
function additionalRecords(res: Rec, seen: Set<string>, prefix: "f" | "p" = "f"): Rec[] {
  const out: Rec[] = [];
  for (const item of (res.places as Rec[]) ?? []) {
    const key = placeKey(item.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(withRef(prefix, "id")(item));
  }
  return out;
}

export const TYPES = [
  "course",
  "program",
  "building",
  "place",
  "food",
  "parking",
  "space",
  "person",
  "event",
  "date",
  "cost",
  "hours",
  "page",
] as const;
export type RecordType = (typeof TYPES)[number];

export interface SearchInput {
  query: string;
  type?: RecordType;
  near?: string;
  date?: string;
  filter?: string;
  sort?: string;
  limit?: number;
  offset?: number;
  /** How pages are matched: exact leans on keywords, meaning on the embedder. */
  match?: "exact" | "meaning";
}

export interface SearchContext {
  profile?: StudentProfile | null;
}

/** "subject:CPSC level:300 credits:3" → { subject: "CPSC", level: "300", credits: "3" } */
export function parseFilter(filter = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of filter.matchAll(/(\w+):("[^"]*"|\S+)/g)) out[m[1].toLowerCase()] = m[2].replace(/^"|"$/g, "");
  return out;
}

const num = (v: string | undefined) => {
  const text = v?.trim();
  if (!text) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
};

const isTrueFilter = (v: string | undefined) => v?.trim().toLowerCase() === "true";

const wantsNoPrereqs = (f: Record<string, string>) =>
  f.prereqs?.trim().toLowerCase() === "none" || f.no_prereqs?.trim().toLowerCase() === "true";

const STRUCTURED_FILTER_KEYS: Partial<Record<RecordType, readonly string[]>> = {
  course: ["subject", "level", "credits", "term", "faculty", "session", "prereqs", "no_prereqs", "min_avg", "max_avg"],
  program: ["degree"],
  place: ["category", "ev", "accessible", "motorcycle", "bike"],
  parking: ["category", "ev", "accessible", "motorcycle", "bike"],
  space: ["kind", "type", "capacity", "minutes", "room", "building"],
  event: ["category"],
  date: ["kind"],
};

const FILTER_KEYS: Partial<Record<RecordType, readonly string[]>> = {
  ...STRUCTURED_FILTER_KEYS,
  cost: ["kind", "student", "student_type", "year"],
};

const NUMERIC_FILTER_KEYS = new Set(["level", "credits", "min_avg", "max_avg", "capacity", "minutes", "year"]);
const BOOLEAN_FILTER_KEYS = new Set(["ev", "accessible", "motorcycle", "bike"]);
const COST_KINDS = new Set(["tuition", "estimate", "living", "fees", "housing"]);
const SPACE_KINDS = new Set(["informal", "bookable"]);
const SPACE_TYPES = new Set(["classroom", "study space"]);
const PLACE_CATEGORY_SET = new Set<string>(PLACE_CATEGORIES);
const STUDENT_TYPES = new Set(["domestic", "international"]);
const CALENDAR_KINDS = new Set(["academic", "holiday"]);
const NEAR_TYPES = new Set<RecordType>(["place", "parking", "food", "space"]);
const DATE_TYPES = new Set<RecordType>(["event", "hours", "space"]);

const COURSE_SORTS = new Set([
  "code",
  "grade_avg_desc",
  "grade_avg_asc",
  "average_desc",
  "average_asc",
  "students_desc",
  "students_asc",
]);

/** Rejects explicit filter keys or values the type cannot apply. */
function validateFilter(type: RecordType, filter: Record<string, string>): string | undefined {
  const entries = Object.entries(filter);
  if (!entries.length) return undefined;
  const allowed = FILTER_KEYS[type] ?? [];
  if (!allowed.length) return `Filter does not work with type "${type}".`;
  const unknown = entries.map(([key]) => key).filter((key) => !allowed.includes(key));
  if (unknown.length)
    return `Filter ${unknown.join(", ")} does not work with type "${type}". Allowed filters: ${allowed.join(", ")}.`;
  for (const [key, raw] of entries) {
    const value = raw.trim();
    if (!value) return `Filter "${key}" needs a value.`;
    if (NUMERIC_FILTER_KEYS.has(key) && !Number.isFinite(Number(value))) return `Filter "${key}" must be a number.`;
    if (BOOLEAN_FILTER_KEYS.has(key)) {
      const flag = value.toLowerCase();
      if (flag !== "true" && flag !== "false") return `Filter "${key}" must be true or false.`;
      if (flag === "false") return `Filter "${key}:false" is not supported; use "${key}:true" or omit it.`;
    }
    if (type === "course" && key === "prereqs" && value.toLowerCase() !== "none")
      return 'Course filter "prereqs" supports only prereqs:none.';
    if (type === "course" && key === "no_prereqs" && value.toLowerCase() !== "true")
      return 'Course filter "no_prereqs" supports only no_prereqs:true.';
    if (type === "cost" && key === "kind" && !COST_KINDS.has(value.toLowerCase()))
      return `Cost filter "kind" must be one of ${[...COST_KINDS].join(", ")}.`;
    if (type === "cost" && (key === "student" || key === "student_type") && !STUDENT_TYPES.has(value.toLowerCase()))
      return `Cost filter "${key}" must be domestic or international.`;
    if (type === "parking" && key === "category" && value.toLowerCase() !== "parking")
      return 'Type "parking" always searches parking; omit filter category.';
    if (type === "place" && key === "category" && !PLACE_CATEGORY_SET.has(value.toLowerCase()))
      return `Place filter "category" must be one of ${PLACE_CATEGORIES.join(", ")}.`;
    if (type === "space" && key === "kind" && !SPACE_KINDS.has(value.toLowerCase()))
      return 'Space filter "kind" must be informal or bookable.';
    if (type === "space" && key === "type" && !SPACE_TYPES.has(value.toLowerCase()))
      return 'Space filter "type" must be "classroom" or "study space".';
    if (type === "date" && key === "kind" && !CALENDAR_KINDS.has(value.toLowerCase()))
      return 'Date filter "kind" must be "academic" or "holiday".';
    if (key === "year" && !/^(?:19|20)\d{2}$/.test(value)) return 'Filter "year" must be a four-digit year.';
    if (type === "place" && BOOLEAN_FILTER_KEYS.has(key) && filter.category?.trim().toLowerCase() !== "parking")
      return `Filter "${key}" only works with parking; use type "parking" or filter category:parking.`;
  }
  if (type === "cost") {
    const student = filter.student?.trim().toLowerCase();
    const studentType = filter.student_type?.trim().toLowerCase();
    if (student && studentType && student !== studentType) return 'Filters "student" and "student_type" conflict.';
  }
  return undefined;
}

/** Whether the caller's structured arguments define a result set without words from the query. */
function hasStructuredSearch(q: SearchInput, filter: Record<string, string>): boolean {
  if (!q.type || q.type === "page" || !q.query.trim()) return false;
  const sort = q.sort?.trim();
  if (q.type === "course" && sort && COURSE_SORTS.has(sort)) return true;
  return (STRUCTURED_FILTER_KEYS[q.type] ?? []).some((key) => {
    const value = filter[key]?.trim();
    if (!value) return false;
    if (q.type === "place" || q.type === "parking") {
      if (BOOLEAN_FILTER_KEYS.has(key)) return isTrueFilter(value);
    }
    if (q.type === "course" && NUMERIC_FILTER_KEYS.has(key)) return num(value) !== undefined;
    if (q.type === "space" && NUMERIC_FILTER_KEYS.has(key)) return num(value) !== undefined;
    return true;
  });
}

function dateRange(date?: string): { from?: string; to?: string } {
  if (!date) return {};
  const [from, to] = date.split(/\.\.|\s+to\s+|\//).map((s) => s.trim());
  return { from, to: to || from };
}

function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Validates the date argument as real calendar dates, allowing one ordered range for events. */
function validateDateArgument(type: RecordType, date: string): string | undefined {
  const parts = type === "event" ? date.split(/\.\.|\s+to\s+|\//).map((s) => s.trim()) : [date];
  if (parts.length > 2 || !parts.every(isRealDate))
    return type === "event"
      ? "date must be one or two valid YYYY-MM-DD dates, such as 2026-08-01 or 2026-08-01..2026-09-01."
      : "date must be a valid YYYY-MM-DD date.";
  if (parts.length === 2 && parts[0] > parts[1]) return "date range must start on or before it ends.";
  return undefined;
}

/** Search records plus requested course codes that were missing or failed the filters. */
interface SearcherOutput {
  records: Rec[];
  missingCourses?: string[];
  filteredCourses?: string[];
  notes?: string[];
}

type Searcher = (
  q: SearchInput,
  f: Record<string, string>,
  s: SearchClient,
  now: Date,
  signal?: AbortSignal,
  context?: SearchContext,
) => Promise<Rec[] | SearcherOutput>;

/** The calendar year on a date in Vancouver. */
export function vancouverYear(now: Date): number {
  return Number(now.toLocaleString("en-CA", { timeZone: "America/Vancouver", year: "numeric" }));
}

// The academic year starts in September in Vancouver.
function academicStartYear(now: Date): number {
  const month = Number(now.toLocaleString("en-CA", { timeZone: "America/Vancouver", month: "numeric" }));
  const year = vancouverYear(now);
  return month < 9 ? year - 1 : year;
}

/** Characters that would break a ref's fields or a citation marker. */
const REF_UNSAFE = /[%|,;#[\]\n]/g;
const encodePart = (v: string) => v.replace(REF_UNSAFE, (c) => encodeURIComponent(c));
const decodePart = (v: string) => {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
};

/** A cost record's ref id: kind, query and, for tuition, student type and year; absent parts stay empty. */
export interface CostId {
  kind: string;
  query: string;
  student?: string;
  year?: number;
}

export function costId({ kind, query, student, year }: CostId): string {
  const parts = [kind, encodePart(query)];
  if (kind === "tuition") parts.push(student ? encodePart(student) : "", year === undefined ? "" : String(year));
  return parts.join("|");
}

export function parseCostId(id: string): CostId {
  const [kind = "", query = "", student = "", year = ""] = id.split("|");
  return {
    kind,
    query: decodePart(query),
    ...(student ? { student: decodePart(student) } : {}),
    ...(year && Number.isFinite(Number(year)) ? { year: Number(year) } : {}),
  };
}

/** find_courses returns at most this many courses, so course search can't page past it. */
export const COURSE_CAP = 50;

/** Exact course codes named in the query, ignoring one that restates a subject and level filter. */
function requestedCourseCodes(query: string, filter: Record<string, string>): string[] {
  const level = num(filter.level);
  const subject = filter.subject?.trim().toUpperCase().replace(/_V$/, "");
  return extractCourseCodes(query)
    .filter((code) => {
      const [codeSubject, number] = code.split(" ");
      if (level === undefined || Number(number) !== level) return true;
      return !!subject && codeSubject !== subject;
    })
    .slice(0, COURSE_CAP);
}

/** Checks an exact course record against the supported course search filters. */
async function matchesCourseFilters(course: Rec, f: Record<string, string>, s: SearchClient): Promise<boolean> {
  const [rawSubject = "", ...numberParts] = String(course.code ?? "").split(" ");
  const subject = stripCampusSuffix(rawSubject).toUpperCase();
  if (f.subject && subject !== f.subject.trim().toUpperCase().replace(/_V$/, "")) return false;
  const level = num(f.level);
  if (level !== undefined) {
    const digit = numberParts.join(" ").match(/\d/);
    if (!digit || Number(digit[0]) * 100 !== level) return false;
  }
  const credits = num(f.credits);
  if (credits !== undefined && num(String(course.credits ?? "")) !== credits) return false;
  if (f.term && !(Array.isArray(course.terms) && course.terms.some((term) => String(term) === f.term))) return false;
  if (wantsNoPrereqs(f) && course.prerequisite) return false;
  const min = num(f.min_avg);
  const max = num(f.max_avg);
  if (min !== undefined || max !== undefined) {
    const avg = typeof course.grade_avg === "number" ? course.grade_avg : undefined;
    if (avg === undefined || (min !== undefined && avg < min) || (max !== undefined && avg > max)) return false;
  }
  if (f.faculty) {
    let faculty = typeof course.faculty === "string" ? course.faculty : "";
    if (!faculty) {
      const session = isSession(f.session) ? f.session : defaultSession();
      const record = await getSessionRecord(s, String(course.code ?? ""), session);
      faculty = typeof record?.faculty === "string" ? record.faculty : "";
    }
    if (faculty.trim().toLowerCase() !== f.faculty.trim().toLowerCase()) return false;
  }
  return true;
}

/** Sorts exact course records with missing values last and preserves query order otherwise. */
function sortExactCourses(courses: Rec[], sort: string | undefined): Rec[] {
  const direction = sort?.endsWith("_asc") ? 1 : -1;
  const value = (course: Rec): number | undefined => {
    if (sort?.startsWith("students")) return typeof course.reported === "number" ? course.reported : undefined;
    if (sort?.startsWith("average")) return typeof course.average === "number" ? course.average : undefined;
    return typeof course.grade_avg === "number" ? course.grade_avg : undefined;
  };
  if (sort === "code") {
    return [...courses].sort((a, b) => courseRef(String(a.code)).localeCompare(courseRef(String(b.code))));
  }
  if (
    !["grade_avg_desc", "grade_avg_asc", "average_desc", "average_asc", "students_desc", "students_asc"].includes(
      sort ?? "",
    )
  )
    return courses;
  return [...courses].sort((a, b) => {
    const left = value(a);
    const right = value(b);
    if (left === undefined && right === undefined) return 0;
    if (left === undefined) return 1;
    if (right === undefined) return -1;
    return (left - right) * direction;
  });
}

// A student-type word needs a student or cost context, so program names like "International Economics" keep their wording.
const STUDENT_NOUN = "(?:students?|undergrad(?:uate)?s?|tuition|fees?|rates?|cohorts?|applicants?)";
const COST_NOUN = "(?:tuition|fees?|rates?|costs?|cohorts?)";
const TRAILING_CONTEXT = "(?=\\s*(?:[?.!,;]|$)|\\s+(?:for\\b|(?:in\\s+)?20\\d{2}\\b))";
const STUDENT_TYPE_MENTION = new RegExp(
  `\\b(?:international|domestic)\\s+${STUDENT_NOUN}\\b|\\b(?:domestic|international)\\s*(?:and|or|\\/|vs\\.?|versus)\\s*(?:international|domestic)\\s+${STUDENT_NOUN}\\b|\\b${COST_NOUN}\\s+(?:(?:for|of|to)\\s+)?(?:an?\\s+)?(?:international|domestic)(?:\\s+${STUDENT_NOUN})?\\b${TRAILING_CONTEXT}|\\b${COST_NOUN}\\s+(?:(?:for|of|to)\\s+)?(?:an?\\s+)?(?:domestic|international)\\s*(?:and|or|\\/|vs\\.?|versus)\\s*(?:international|domestic)(?:\\s+${STUDENT_NOUN})?\\b${TRAILING_CONTEXT}`,
  "gi",
);

/** Reads the student type a cost question states and masks that wording before matching a program name. */
function studentTypeInQuery(query: string): {
  stated?: "international" | "domestic";
  both: boolean;
  programText: string;
} {
  const types = new Set<"international" | "domestic">();
  const programText = query.replace(STUDENT_TYPE_MENTION, (mention) => {
    for (const match of mention.matchAll(/\b(international|domestic)\b/gi)) {
      types.add(match[1].toLowerCase() as "international" | "domestic");
    }
    return " ";
  });
  const stated = types.size === 1 ? [...types][0] : undefined;
  return { stated, both: types.size > 1, programText };
}

/** Picks the cost lookup kind from an explicit filter or a plain-language question. */
function inferCostKind(query: string, filter: Record<string, string>, hasStudent: boolean): string {
  if (filter.kind) return filter.kind.trim().toLowerCase();
  const text = query.toLowerCase();
  if (/\bper[ -](?:credit|unit)\b/.test(text)) return "tuition";
  if (/\b(?:housing|residence)\b/.test(text)) return "housing";
  if (/\b(?:living|rent|grocer(?:y|ies)|meal plan)\b/.test(text)) return "living";
  if (/\b(?:student|ancillary) fees?\b/.test(text)) return "fees";
  if (/\btuition\b/.test(text)) return "tuition";
  if (/\bfees?\b/.test(text)) return "fees";
  if (/\b(?:estimate|roughly|approx(?:imate(?:ly)?)?|first[ -]year|total)\b/.test(text)) return "estimate";
  return hasStudent ? "tuition" : "estimate";
}

/** Library hours records read back through get as p:hours/<branch title>. */
export const HOURS_ID = "hours/";

/** Bookable room results carry live availability and have no card or stored record. */
export const BOOKABLE_SPACE_ID = "bookable/";

/** Orders records with walking distance first, keeping records without a distance after them. */
function nearOrder(records: Rec[]): Rec[] {
  const distance = (record: Rec): number => {
    if (typeof record.walk_meters === "number" && Number.isFinite(record.walk_meters)) return record.walk_meters;
    if (typeof record.walk_minutes === "number" && Number.isFinite(record.walk_minutes))
      return record.walk_minutes * 80;
    return Number.POSITIVE_INFINITY;
  };
  return records
    .map((record, index) => ({ record, index, distance: distance(record) }))
    .sort((a, b) => a.distance - b.distance || a.index - b.index)
    .map(({ record }) => record);
}

/** Rows to request for the caller's page plus one lookahead row, capped at the tool limit. */
function poolLimit(q: SearchInput, cap: number, base: number): { limit: number; capped: boolean } {
  const wanted = (q.offset ?? 0) + (q.limit ?? 5) + 1;
  return { limit: Math.min(cap, Math.max(base, wanted)), capped: wanted > cap };
}

function capNote(label: string, cap: number): string {
  return `${label} lookups return at most ${cap} matches each; add filters or a narrower query to see more.`;
}

const SEARCHERS: Record<RecordType, Searcher> = {
  async course(q, f, s, _now, signal) {
    const codes = requestedCourseCodes(q.query, f);
    let courseNote: string | undefined;
    const ordinaryPromise = run(
      "find_courses",
      {
        query: keywords(q.query),
        subject: f.subject,
        level: num(f.level),
        credits: num(f.credits),
        term: f.term,
        faculty: f.faculty,
        session: f.session,
        has_no_prereqs: wantsNoPrereqs(f) ? true : undefined,
        min_grade_avg: num(f.min_avg),
        max_grade_avg: num(f.max_avg),
        sort: q.sort === "distance" || q.sort === "date" ? undefined : q.sort,
        // One extra tells whether there is a next page.
        limit: Math.min((q.offset ?? 0) + (q.limit ?? 5) + 1, COURSE_CAP),
      },
      s,
      signal,
    ).then(
      (res) => {
        courseNote = typeof res.note === "string" && res.note.trim() ? res.note : undefined;
        return ((res.courses as Rec[]) ?? []).map(courseSummary);
      },
      (error: unknown) => {
        signal?.throwIfAborted();
        if (codes.length && isEmptyResult(error)) return [];
        throw error;
      },
    );
    if (!codes.length) {
      const ordinary = await ordinaryPromise;
      return courseNote ? { records: ordinary, notes: [courseNote] } : ordinary;
    }
    const [ordinary, fetched] = await Promise.all([
      ordinaryPromise,
      Promise.all(
        codes.map(async (code) => {
          try {
            const course = await run(
              "get_course",
              { course_code: code, ...(f.session ? { session: f.session } : {}) },
              s,
              signal,
            );
            return { code, course };
          } catch (error: unknown) {
            signal?.throwIfAborted();
            if (isEmptyResult(error)) return { code, course: null };
            throw error;
          }
        }),
      ),
    ]);
    const needsPooled =
      q.sort === "grade_avg_desc" || q.sort === "grade_avg_asc" || f.min_avg !== undefined || f.max_avg !== undefined;
    const checked = await Promise.all(
      fetched.map(async (item) => {
        let course = item.course;
        if (course && needsPooled) {
          const [subject = "", ...numberParts] = String(course.code ?? "").split(" ");
          const pooled = await courseAverage(s, subject, numberParts.join(" "));
          if (pooled !== null) course = { ...course, grade_avg: pooled };
          else if (f.min_avg !== undefined || f.max_avg !== undefined) {
            const { grade_avg: _sessionAverage, ...withoutAverage } = course;
            course = withoutAverage;
          }
        }
        return { ...item, course, keep: course !== null && (await matchesCourseFilters(course, f, s)) };
      }),
    );
    const exact = sortExactCourses(
      checked.flatMap((item): Rec[] => (item.keep && item.course ? [item.course] : [])),
      q.sort,
    ).map(courseSummary);
    const seen = new Set(exact.map((course) => String(course.ref)));
    const records = [...exact, ...ordinary.filter((course) => !seen.has(String(course.ref)))];
    const ordered =
      q.sort === "grade_avg_desc" || q.sort === "grade_avg_asc" ? sortExactCourses(records, q.sort) : records;
    return {
      records: ordered,
      missingCourses: checked.filter((item) => item.course === null).map((item) => item.code),
      filteredCourses: checked.filter((item) => item.course !== null && !item.keep).map((item) => item.code),
      ...(courseNote ? { notes: [courseNote] } : {}),
    };
  },
  async program(q, f, s, _now, signal) {
    const pool = poolLimit(q, 30, 20);
    const windows = queryWindows(q.query, { lengths: [2, 3], limit: 4 }).filter(
      (window) => window.toLowerCase() !== q.query.trim().toLowerCase(),
    );
    const queries = [...new Set([q.query, ...windows])];
    const batches = await Promise.all(
      queries.map((query) =>
        run("find_programs", { query, degree: f.degree, limit: pool.limit }, s, signal).catch((error: unknown) => {
          signal?.throwIfAborted();
          if (isEmptyResult(error)) return { programs: [] };
          throw error;
        }),
      ),
    );
    const degree = f.degree?.trim().toLowerCase();
    const matchesDegree = (program: Rec) =>
      !degree ||
      (Array.isArray(program.degrees) &&
        program.degrees.some((value) => String(value).trim().toLowerCase() === degree));
    const byId = new Map<string, Rec>();
    for (const res of batches) {
      for (const program of (res.programs as Rec[]) ?? []) {
        if (!matchesDegree(program)) continue;
        const item = { ref: ref("g", String(program.id)), ...program };
        if (!byId.has(String(item.ref))) byId.set(String(item.ref), item);
      }
    }
    const ranked = rankProgramMatches([...byId.values()], q.query);
    return pool.capped && ranked.length >= pool.limit
      ? { records: ranked, notes: [capNote("Program", pool.limit)] }
      : ranked;
  },
  async building(q, _f, s, _now, signal) {
    const query = keywords(q.query) || q.query;
    const res = await run("find_building", { query }, s, signal);
    const tokens = new Set(
      query
        .split(/\s+/)
        .map((token) => token.replace(/[^\p{L}\p{N}_-]+/gu, "").toLowerCase())
        .filter(Boolean),
    );
    const matchedAlias = (Array.isArray(res.aliases) ? res.aliases : [])
      .map(String)
      .find((alias) => tokens.has(alias.toLowerCase()));
    return [{ ref: ref("b", String(res.code)), ...res, ...(matchedAlias ? { matched_alias: matchedAlias } : {}) }];
  },
  async place(q, f, s, _now, signal) {
    const category = f.category?.trim().toLowerCase();
    const parking = category === "parking";
    const field = parking ? "parking" : "places";
    const pool = poolLimit(q, 30, 20);
    const runPlaces = (query: string) =>
      run(
        "find_places",
        {
          query: query || undefined,
          category,
          near_building: q.near,
          ev_charging: isTrueFilter(f.ev) || undefined,
          accessible_stalls: isTrueFilter(f.accessible) || undefined,
          motorcycle: isTrueFilter(f.motorcycle) || undefined,
          bike_cage: isTrueFilter(f.bike) || undefined,
          limit: pool.limit,
        },
        s,
        signal,
      );
    const rankedPlaces = (places: Iterable<Rec>): Rec[] => {
      const list = [...places];
      if (q.near) return nearOrder(list);
      return rankCandidates(
        list.map((place) => ({
          key: String(place.id ?? place.name ?? ""),
          title: [place.name, place.abbreviation].filter(Boolean).join(" "),
          body: [place.service_type, place.contact, place.hours].filter(Boolean).join(" "),
          structured: true,
          record: place,
        })),
        q.query,
      ).map((candidate) => candidate.record);
    };
    const collect = (batches: readonly Rec[], into: Map<string, Rec>): void => {
      for (const batch of batches) {
        if (String(batch.note ?? "").startsWith("No match for ")) continue;
        for (const place of (batch[field] as Rec[]) ?? []) {
          const id = String(place.id ?? place.name ?? "");
          if (id && !into.has(id)) into.set(id, place);
        }
      }
    };
    let res: Rec;
    try {
      res = await runPlaces(q.query);
    } catch (error) {
      signal?.throwIfAborted();
      if (!isEmptyResult(error)) throw error;
      res = { [field]: [] };
    }
    let ranVariants = false;
    if (q.query.trim() && String(res.note ?? "").startsWith("No match for ")) {
      ranVariants = true;
      const variants = [...new Set([keywords(q.query), ...queryWindows(q.query, { limit: 6 })])]
        .map((variant) => variant.trim())
        .filter((text) => text && text.toLowerCase() !== q.query.trim().toLowerCase())
        .sort((a, b) => a.split(/\s+/).length - b.split(/\s+/).length || a.length - b.length);
      const batches = await Promise.all(
        variants.map((text) =>
          runPlaces(text).catch((error: unknown) => {
            signal?.throwIfAborted();
            if (isEmptyResult(error)) return { [field]: [] } as Rec;
            throw error;
          }),
        ),
      );
      const byId = new Map<string, Rec>();
      collect(batches, byId);
      if (byId.size) {
        res = { ...res, [field]: rankedPlaces(byId.values()), note: undefined };
      }
    }
    if (!ranVariants && q.query.trim() && keywordWords(q.query).length > 1) {
      const probes = queryWindows(q.query, { lengths: [1], limit: 2 });
      const batches = await Promise.all(
        probes.map((text) =>
          runPlaces(text).catch((error: unknown) => {
            signal?.throwIfAborted();
            if (isEmptyResult(error)) return { [field]: [] } as Rec;
            throw error;
          }),
        ),
      );
      const byId = new Map<string, Rec>();
      const base = ((res[field] as Rec[]) ?? []).filter((place) => {
        const id = String(place.id ?? place.name ?? "");
        if (!id || byId.has(id)) return false;
        byId.set(id, place);
        return true;
      });
      const before = byId.size;
      collect(batches, byId);
      if (byId.size > before) {
        res = { ...res, [field]: rankedPlaces(byId.values()) };
      } else if (base.length) {
        res = { ...res, [field]: base };
      }
    }
    const mapped: Rec[] = ((res[field] as Rec[]) ?? []).map(withRef(parking ? "z" : "p", "id"));
    const results: Rec[] = q.near ? nearOrder(mapped) : mapped;
    const notes = typeof res.note === "string" && res.note.trim() ? [res.note] : [];
    if (pool.capped && results.length >= pool.limit) notes.push(capNote(parking ? "Parking" : "Place", pool.limit));
    const output = (records: Rec[]): Rec[] | SearcherOutput => (notes.length ? { records, notes } : records);
    if (parking || !q.query.trim() || (category && category !== "cafe" && category !== "restaurant")) {
      return output(results);
    }
    const food = await run("find_food", { query: q.query, near_building: q.near, limit: pool.limit }, s, signal).catch(
      (error: unknown) => {
        signal?.throwIfAborted();
        if (!isEmptyResult(error)) notes.push("Food lookup failed; place results may be incomplete.");
        return {} as Rec;
      },
    );
    const combined = [...results, ...additionalRecords(food, new Set(results.map((r) => placeKey(r.name))))];
    return output(q.near ? nearOrder(combined) : combined);
  },
  async food(q, _f, s, _now, signal) {
    const pool = poolLimit(q, 30, 20);
    const res = await run(
      "find_food",
      { query: q.query || undefined, near_building: q.near, limit: pool.limit },
      s,
      signal,
    ).catch((error: unknown) => {
      signal?.throwIfAborted();
      if (!isEmptyResult(error)) throw error;
      return { places: [] } as Rec;
    });
    const foodResults: Rec[] = ((res.places as Rec[]) ?? []).map(withRef("f", "id"));
    const notes: string[] = [];
    if (pool.capped && foodResults.length >= pool.limit) notes.push(capNote("Food", pool.limit));
    if (!q.query.trim()) return notes.length ? { records: foodResults, notes } : foodResults;
    const places = await run(
      "find_places",
      { query: q.query, near_building: q.near, limit: pool.limit },
      s,
      signal,
    ).catch((error: unknown) => {
      signal?.throwIfAborted();
      if (!isEmptyResult(error)) notes.push("Place lookup failed; food results may be incomplete.");
      return {} as Rec;
    });
    const placeResults: Rec[] = ((places.places as Rec[]) ?? []).map(withRef("p", "id"));
    const results = q.near
      ? nearOrder([...placeResults, ...additionalRecords(res, new Set(placeResults.map((r) => placeKey(r.name))), "f")])
      : [...foodResults, ...additionalRecords(places, new Set(foodResults.map((r) => placeKey(r.name))), "p")];
    if (typeof places.note === "string" && places.note.trim()) notes.push(places.note);
    return notes.length ? { records: results, notes } : results;
  },
  async parking(q, f, s, now, signal, context) {
    return SEARCHERS.place(q, { ...f, category: "parking" }, s, now, signal, context);
  },
  async space(q, f, s, _now, signal) {
    const kind = f.kind?.trim().toLowerCase();
    const bookable = kind === "bookable" || !!q.date || f.minutes !== undefined || f.room !== undefined;
    const pool = poolLimit(q, 30, 20);
    const res = await run(
      "find_study_spaces",
      {
        query: q.query || undefined,
        building: q.near || f.building,
        date: q.date,
        kind: bookable ? "bookable" : kind,
        space_type: bookable ? undefined : f.type?.trim().toLowerCase(),
        min_capacity: num(f.capacity),
        min_minutes: bookable ? num(f.minutes) : undefined,
        room: f.room?.trim() || undefined,
        limit: pool.limit,
      },
      s,
      signal,
    );
    if (res.kind === "bookable" || res.kind === "schedule") {
      const rooms = res.kind === "schedule" ? [res] : ((res.rooms as Rec[]) ?? []);
      const records = rooms.map((room) => {
        const key =
          res.kind === "schedule" ? encodeURIComponent(String(room.room ?? "")) : String(room.eid ?? room.room ?? "");
        const { kind: _kind, ...rest } = room;
        return {
          ref: ref("s", `${BOOKABLE_SPACE_ID}${key}`),
          ...(room.room ? { title: String(room.room) } : {}),
          ...rest,
          kind: res.kind,
          ...(res.date ? { date: res.date } : {}),
          ...(res.fetched_at ? { fetched_at: res.fetched_at } : {}),
        };
      });
      if (pool.capped && records.length >= pool.limit) return { records, notes: [capNote("Study space", pool.limit)] };
      return records;
    }
    const records = ((res.spaces as Rec[]) ?? []).map((r) => ({
      ...withRef("s", "id")(r),
      ...(res.kind ? { kind: res.kind } : {}),
    }));
    return pool.capped && records.length >= pool.limit
      ? { records, notes: [capNote("Study space", pool.limit)] }
      : records;
  },
  async person(q, _f, s, _now, signal) {
    const pool = poolLimit(q, 20, 20);
    const records = (
      ((await run("find_person", { query: q.query, limit: pool.limit }, s, signal)).people as Rec[]) ?? []
    ).map(withRef("h", "id"));
    return pool.capped && records.length >= pool.limit ? { records, notes: [capNote("Person", pool.limit)] } : records;
  },
  async event(q, f, s, _now, signal) {
    const { from, to } = dateRange(q.date);
    const filler = new Set(
      "campus event events happening happen week weekend today tonight tomorrow upcoming list show any around nearby me my".split(
        " ",
      ),
    );
    const words = keywordWords(q.query).filter((word) => !filler.has(word.toLowerCase()));
    const pool = poolLimit(q, 30, 30);
    const res = await run(
      "find_events",
      {
        query: words.length ? words.join(" ") : undefined,
        from_date: from,
        to_date: to,
        category: f.category,
        limit: pool.limit,
      },
      s,
      signal,
    );
    const records = ((res.events as Rec[]) ?? []).map((e) => ({
      ...withRef("e", "id")(e),
      text: String(e.text ?? "").slice(0, 200),
    }));
    return pool.capped && records.length >= pool.limit ? { records, notes: [capNote("Event", pool.limit)] } : records;
  },
  async date(q, f, s, _now, signal) {
    const pool = poolLimit(q, 66, 20);
    const res = await run(
      "get_key_dates",
      { query: q.query || undefined, kind: f.kind?.trim().toLowerCase(), limit: pool.limit },
      s,
      signal,
    );
    const records = ((res.dates as Rec[]) ?? []).map((d) => ({ ...withRef("k", "id")(d), url: d.source_url }));
    return pool.capped && records.length >= pool.limit
      ? { records, notes: [capNote("Key date", pool.limit)] }
      : records;
  },
  async cost(q, f, s, now, signal, context) {
    const query = q.query;
    const profile = context?.profile ?? undefined;
    const asked = studentTypeInQuery(query);
    const filterStudent = (f.student ?? f.student_type)?.trim().toLowerCase();
    const student = filterStudent ?? (asked.both ? undefined : (asked.stated ?? profile?.student_type));
    const queryYear = /\b(20\d{2})\b/.exec(query)?.[1];
    const profileYear =
      profile?.year && Number.isFinite(Number(profile.year))
        ? academicStartYear(now) - Number(profile.year) + 1
        : undefined;
    const statedYear = num(f.year) ?? num(queryYear);
    const year = statedYear ?? profileYear ?? vancouverYear(now);
    const kind = inferCostKind(query, f, !!student);
    if (kind !== "tuition" && f.year !== undefined)
      throw new Error('Cost filter "year" only works with kind "tuition".');
    if (kind !== "tuition" && kind !== "fees" && (f.student !== undefined || f.student_type !== undefined))
      throw new Error('Cost filters "student" and "student_type" only work with kind "tuition" or "fees".');
    const profileProgram = profile?.program?.trim() || undefined;
    const namedProgram = programPhrase(asked.programText).join(" ");
    // A named program in the question wins; otherwise a signed-in student's profile fills it in.
    const programQuery = namedProgram || profileProgram || asked.programText.trim();
    const profileUsed =
      ((kind === "tuition" || kind === "fees") &&
        !filterStudent &&
        !asked.both &&
        asked.stated === undefined &&
        profile?.student_type !== undefined) ||
      (kind === "tuition" && statedYear === undefined && profileYear !== undefined) ||
      ((kind === "tuition" || kind === "estimate") && !namedProgram && profileProgram !== undefined);
    const lookup = async (studentType: string | undefined): Promise<Rec> => {
      const res = await run(
        "get_costs",
        {
          kind,
          program_slug: kind === "tuition" ? programQuery : undefined,
          student_type: kind === "tuition" ? studentType : undefined,
          cohort_year: kind === "tuition" ? year : undefined,
          program: kind === "estimate" ? programQuery : undefined,
          item: kind === "living" ? query || undefined : undefined,
          query: kind === "fees" || kind === "housing" ? query : undefined,
          fees_student_type: kind === "fees" ? studentType : undefined,
        },
        s,
        signal,
      );
      const resolvedProgram = typeof res.program_slug === "string" ? res.program_slug : query;
      const id = costId({
        kind,
        query: kind === "tuition" ? resolvedProgram : query,
        student: studentType,
        year: kind === "tuition" ? year : undefined,
      });
      return {
        ref: ref("t", id),
        title: `${kind} ${query}`.trim(),
        ...(profileUsed ? { profile_used: true } : {}),
        ...res,
      };
    };
    if (kind === "tuition" && !student) {
      const [domestic, international] = await Promise.all([lookup("domestic"), lookup("international")]);
      if (domestic.found === false && international.found === false) return [domestic];
      return [domestic, international].filter((record) => record.found !== false);
    }
    return [await lookup(student)];
  },
  async hours(q, _f, s, _now, signal) {
    const pool = poolLimit(q, 30, 20);
    const res = await run(
      "get_library_hours",
      { query: q.query || undefined, date: q.date, limit: pool.limit },
      s,
      signal,
    );
    const records = ((res.branches as Rec[]) ?? []).map(hoursRecord);
    return pool.capped && records.length >= pool.limit
      ? { records, notes: [capNote("Library hours", pool.limit)] }
      : records;
  },
  async page(q, _f, s, _now, signal) {
    return searchPages(q, s, signal);
  },
};

function hoursRecord(b: Rec): Rec {
  const day = (b.scheduled ?? {}) as Rec;
  const facts = (b.facts ?? {}) as Rec;
  return {
    ref: ref("p", `${HOURS_ID}${encodePart(String(b.title))}`),
    title: b.title,
    date: day.date,
    status: day.status,
    opens: day.opens,
    closes: day.closes,
    hours: day.hours_text,
    address: facts.address_text,
    url: day.source_url ?? b.source_url,
  };
}

/** One library branch's hours by title; part may name another date as YYYY-MM-DD. */
async function getHours(title: string, part: string | undefined, s: SearchClient, signal?: AbortSignal): Promise<Rec> {
  const requested = part?.trim();
  if (requested && !/^\d{4}-\d{2}-\d{2}$/.test(requested))
    throw new Error(`Library hours date "${requested}" must use YYYY-MM-DD format.`);
  const date = requested || undefined;
  const res = await run("get_library_hours", { query: title, date, limit: 20 }, s, signal);
  const branches = (res.branches as Rec[]) ?? [];
  const branch = branches.find((b) => String(b.title) === title);
  if (!branch) throw new Error(`No library branch named "${title}".`);
  return {
    ...(compact(hoursRecord(branch)) as Rec),
    parts: "dates in YYYY-MM-DD format",
  };
}

const PAGE_INDEXES = ["documents", "pages"] as const;
const PAGE_FIELDS = ["original_id", "id", "title", "source_url", "url", "source_modified_at", "date", "content_sha256"];
// The base pool lets reranking recover strong hits the engine ranks lower; focused probes recover
// documents that a natural-language query drops or cannot prefix-match.
const PAGE_BASE_LIMIT = 50;
const PAGE_PROBE_COUNT = 4;
const PAGE_PROBE_LIMIT = 20;
const PAGE_CROP_WORDS = 100;
const PAGE_FALLBACK_LIMIT = 5;
const PAGE_MAX_CROPS = 3;
const ENTITY_VARIANTS = 8;
const ENTITY_VARIANT_LIMIT = 20;

/** Keeps the meaningful words. Common words make keyword search slow and noisy over long pages. */
export function keywords(query: string): string {
  return keywordWords(query).join(" ");
}

/** How far hybrid page search leans on meaning over keywords; any other match keeps the even split. */
export function semanticRatio(match: unknown): number {
  return match === "exact" ? 0.1 : match === "meaning" ? 0.9 : 0.5;
}

interface SearchCandidate extends RankingCandidate {
  key: string;
  record: Rec;
  crops?: string[];
}

function addCandidate(byKey: Map<string, SearchCandidate>, candidate: SearchCandidate): void {
  const existing = byKey.get(candidate.key);
  if (!existing) {
    byKey.set(candidate.key, candidate);
    return;
  }
  existing.engineScore = Math.max(existing.engineScore ?? 0, candidate.engineScore ?? 0);
  if (candidate.engineRank !== undefined) {
    existing.engineRank =
      existing.engineRank === undefined ? candidate.engineRank : Math.min(existing.engineRank, candidate.engineRank);
  }
  if (candidate.body && !existing.body.includes(candidate.body)) {
    existing.body = existing.body ? `${existing.body} ${candidate.body}` : candidate.body;
  }
  if (candidate.crops?.length) {
    const crops = existing.crops ?? [];
    for (const crop of candidate.crops) {
      if (!crop.trim() || crops.some((old) => old === crop || old.includes(crop) || crop.includes(old))) continue;
      if (crops.length < PAGE_MAX_CROPS) crops.push(crop);
    }
    existing.crops = crops;
    if (crops.length) existing.record.excerpt = crops.join("\n\n");
  }
  if (candidate.dedupeKeys?.length) {
    existing.dedupeKeys = [...new Set([...(existing.dedupeKeys ?? []), ...candidate.dedupeKeys])];
  }
}

function pageCandidate(hit: Rec, engineRank?: number): SearchCandidate {
  const formatted = (hit._formatted ?? {}) as Rec;
  const raw = formatted.search_sections ?? formatted.text;
  const crops = (typeof raw === "string" ? [raw] : Object.values((raw as Rec) ?? {}))
    .map(String)
    .map((text) => cleanMarkdown(text))
    .filter((text) => text.trim());
  const body = crops.join(" ");
  const excerpt = crops.join("\n\n");
  const title = String(hit.title ?? "");
  const url = String(hit.source_url ?? hit.url ?? "");
  const id = hit.original_id ? `doc/${hit.original_id}` : `page/${hit.id}`;
  const dedupeKeys: string[] = [];
  if (hit.content_sha256) dedupeKeys.push(`sha:${String(hit.content_sha256)}`);
  const canonical = canonicalSourceUrl(url);
  if (canonical) dedupeKeys.push(`url:${canonical}`);
  if (body) {
    const normTitle = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    const normBody = body
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "")
      .slice(0, 140);
    dedupeKeys.push(`text:${normTitle}|${normBody}`);
  }
  return {
    key: `d:${id}`,
    title,
    body,
    crops,
    engineScore: Number(hit._rankingScore ?? 0) || 0,
    engineRank,
    dedupeKeys,
    record: {
      ref: ref("d", id),
      title: hit.title,
      url,
      updated: String(hit.source_modified_at ?? hit.date ?? "").slice(0, 10) || undefined,
      excerpt: excerpt || undefined,
    },
  };
}

interface PageFetch {
  candidates: SearchCandidate[];
  notes?: string[];
}

/** Keyword or hybrid page search over both page indexes, plus focused pair probes. */
async function fetchPageCandidates(q: SearchInput, s: SearchClient, signal?: AbortSignal): Promise<PageFetch> {
  signal?.throwIfAborted();
  const embedder = process.env.MEILI_EMBEDDER;
  const baseQuery = baseKeywords(q.query);
  const wantedPage = clampInt(q.offset, 0, 0, MAX_OFFSET) + clampInt(q.limit, 20, 1, 20);
  const baseLimit = Math.max(PAGE_BASE_LIMIT, wantedPage + 1);
  const base = s.multiSearch(
    {
      federation: { limit: baseLimit, offset: 0 },
      queries: PAGE_INDEXES.map((indexUid) => ({
        indexUid,
        q: embedder ? q.query : baseQuery,
        attributesToCrop: indexUid === "documents" ? ["search_sections"] : ["text"],
        cropLength: PAGE_CROP_WORDS,
        attributesToRetrieve: PAGE_FIELDS,
        showRankingScore: true,
        ...(embedder ? { hybrid: { embedder, semanticRatio: semanticRatio(q.match) } } : {}),
      })),
    },
    { signal },
  );
  const probes = queryWindows(q.query, { lengths: [2], limit: PAGE_PROBE_COUNT + 1 })
    .filter((window) => window.toLowerCase() !== baseQuery.toLowerCase())
    .slice(0, PAGE_PROBE_COUNT);
  let probeError: unknown;
  const probeRequest = probes.length
    ? s
        .multiSearch(
          {
            queries: PAGE_INDEXES.flatMap((indexUid) =>
              probes.map((probe) => ({
                indexUid,
                q: probe,
                limit: PAGE_PROBE_LIMIT,
                matchingStrategy: "all" as const,
                showRankingScore: true,
                attributesToCrop: indexUid === "documents" ? ["search_sections"] : ["text"],
                cropLength: PAGE_CROP_WORDS,
                attributesToRetrieve: PAGE_FIELDS,
              })),
            ),
          },
          { signal },
        )
        .then((result) => (result as unknown as { results?: Rec[] }).results ?? [])
        .catch((error: unknown) => {
          // Probes are supplemental when the base pool has hits; an abort still fails the call.
          signal?.throwIfAborted();
          probeError = error;
          return [] as Rec[];
        })
    : Promise.resolve([] as Rec[]);
  const [baseResult, probeResults] = await Promise.all([base, probeRequest]);
  const baseHits = (baseResult.hits ?? []) as Rec[];
  if (probeError && baseHits.length === 0) throw probeError;
  const byKey = new Map<string, SearchCandidate>();
  for (const [rank, hit] of baseHits.entries()) {
    addCandidate(byKey, pageCandidate(hit, rank));
  }
  for (const result of probeResults) {
    const indexUid = String(result.indexUid ?? "");
    if (indexUid !== "documents" && indexUid !== "pages") continue;
    for (const [rank, hit] of ((result.hits ?? []) as Rec[]).entries()) addCandidate(byKey, pageCandidate(hit, rank));
  }
  return {
    candidates: [...byKey.values()],
    ...(probeError ? { notes: ["Some page probes failed; page results may be incomplete."] } : {}),
  };
}

/** Keyword or hybrid page search with duplicate collapse, function words removed from the query. */
async function searchPages(q: SearchInput, s: SearchClient, signal?: AbortSignal): Promise<SearcherOutput> {
  const { candidates, notes } = await fetchPageCandidates(q, s, signal);
  const records = rankCandidates(candidates, q.query).map((candidate) => candidate.record);
  return notes?.length ? { records, notes } : { records };
}

const rawText = (value: unknown): string => (typeof value === "string" ? value : "");
const plainText = (value: unknown): string => String(plainCodes(rawText(value)) ?? "");

interface EntityIndex {
  record: (hit: Rec) => Rec;
  title: (hit: Rec) => string;
  body: (hit: Rec) => string;
}

/** Entity indexes searched alongside pages when no type is given. */
const ENTITIES: Record<string, EntityIndex> = {
  courses: {
    record: courseSummary,
    title: (hit) => `${plainText(hit.code)} ${rawText(hit.title)}`.trim(),
    body: (hit) =>
      [
        plainText(hit.description),
        plainText(hit.prerequisite),
        plainText(hit.corequisite),
        Array.isArray(hit.terms) ? hit.terms.join(" ") : "",
      ]
        .filter(Boolean)
        .join(" "),
  },
  admission_programs: {
    record: (hit) => ({ ref: ref("g", String(hit.id)), name: hit.name, summary: hit.summary, url: hit.url }),
    title: (hit) =>
      [rawText(hit.name), ...(Array.isArray(hit.degrees) ? hit.degrees.map(String) : [])].filter(Boolean).join(" "),
    body: (hit) =>
      [rawText(hit.summary), ...(Array.isArray(hit.interests) ? hit.interests.map(String) : [])]
        .filter(Boolean)
        .join(" "),
  },
  buildings: {
    record: (hit) => ({ ref: ref("b", String(hit.code)), code: hit.code, name: hit.name }),
    title: (hit) =>
      [rawText(hit.code), rawText(hit.name), ...(Array.isArray(hit.aliases) ? hit.aliases.map(String) : [])]
        .filter(Boolean)
        .join(" "),
    body: () => "",
  },
  poi: {
    record: (hit) => ({ ref: ref("p", String(hit.id)), ...hit }),
    title: (hit) => [rawText(hit.name), rawText(hit.abbreviation)].filter(Boolean).join(" "),
    body: (hit) => [rawText(hit.service_type), rawText(hit.hours)].filter(Boolean).join(" "),
  },
  food: {
    record: (hit) => ({ ref: ref("f", String(hit.id)), ...hit }),
    title: (hit) => rawText(hit.name),
    body: (hit) => rawText(hit.text),
  },
};

/** Focused all-term probes across the entity indexes; multi-word and code-like windows rank first. */
async function fetchEntityCandidates(
  q: SearchInput,
  s: SearchClient,
  signal?: AbortSignal,
): Promise<SearchCandidate[]> {
  const variants = queryWindows(q.query, { limit: ENTITY_VARIANTS });
  if (!variants.length) return [];
  const queries = Object.keys(ENTITIES).flatMap((indexUid) =>
    variants.map((variant) => ({
      indexUid,
      q: variant,
      limit: ENTITY_VARIANT_LIMIT,
      matchingStrategy: "all" as const,
      showRankingScore: true,
    })),
  );
  const response = (await s.multiSearch({ queries }, { signal })) as unknown as { results?: Rec[] };
  const byKey = new Map<string, SearchCandidate>();
  for (const result of response.results ?? []) {
    const source = ENTITIES[String(result.indexUid ?? "")];
    if (!source) continue;
    for (const [rank, hit] of ((result.hits ?? []) as Rec[]).entries()) {
      const record = source.record(hit);
      const key = String(record.ref ?? "");
      if (!key) continue;
      addCandidate(byKey, {
        key,
        title: source.title(hit),
        body: source.body(hit),
        engineScore: Number(hit._rankingScore ?? 0) || 0,
        engineRank: rank,
        dedupeKeys: [key],
        structured: true,
        record,
      });
    }
  }
  return [...byKey.values()];
}

/** Pages and main entity indexes share one ranked list; duplicate mirrors keep one copy. */
async function searchAll(q: SearchInput, s: SearchClient, signal?: AbortSignal): Promise<SearcherOutput> {
  signal?.throwIfAborted();
  const [pageResult, entityResult] = await Promise.allSettled([
    fetchPageCandidates(q, s, signal),
    fetchEntityCandidates(q, s, signal),
  ]);
  signal?.throwIfAborted();
  const failures = [pageResult, entityResult].flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  const pageFetch = pageResult.status === "fulfilled" ? pageResult.value : { candidates: [] };
  const pages = pageFetch.candidates;
  const entities = entityResult.status === "fulfilled" ? entityResult.value : [];
  if (pages.length === 0 && entities.length === 0 && failures.length > 0) throw failures[0];
  const byKey = new Map<string, SearchCandidate>();
  for (const candidate of [...pages, ...entities]) addCandidate(byKey, candidate);
  const records = rankCandidates([...byKey.values()], q.query).map((candidate) => candidate.record);
  const notes = [...(pageFetch.notes ?? [])];
  if (failures.length) notes.push("Some search sources failed; these results may be incomplete.");
  return { records, ...(notes.length ? { notes } : {}) };
}

const MAX_OFFSET = 100;

/** A whole number within [min, max], or the fallback when the value isn't a finite number. */
function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < min) return fallback;
  return Math.min(Math.floor(n), max);
}

/**
 * Runs a search and returns at most `limit` compact records plus how to get more. `now` is
 * the caller's clock, for searches that depend on the date; `signal` stops it between lookups.
 */
export async function search(
  q: SearchInput,
  s: SearchClient,
  now: Date = new Date(),
  signal?: AbortSignal,
  context?: SearchContext,
): Promise<Rec> {
  if (typeof q.query !== "string") return { error: "query must be text." };
  const wrong = (["type", "filter", "near", "date", "sort"] as const).filter(
    (k) => q[k] !== undefined && q[k] !== null && typeof q[k] !== "string",
  );
  if (wrong.length) return { error: `${wrong.join(", ")} must be text.` };
  if (q.match !== undefined && q.match !== null && q.match !== "exact" && q.match !== "meaning")
    return { error: 'match must be "exact" or "meaning".' };
  if (q.type && !Object.hasOwn(SEARCHERS, q.type))
    return { error: `Unknown type "${q.type}". Types: ${TYPES.join(", ")}.` };
  const filterText = q.filter?.trim() ?? "";
  if (filterText) {
    const leftover = filterText.replace(/(\w+):("[^"]*"|\S+)/g, " ").trim();
    if (leftover)
      return {
        error: `Filter text "${leftover}" is not a key:value pair. Use key:value pairs such as "subject:CPSC level:300".`,
      };
  }
  const filter = parseFilter(q.filter);
  if (q.type) {
    const filterError = validateFilter(q.type, filter);
    if (filterError) return { error: filterError };
  }
  const near = q.near?.trim();
  const date = q.date?.trim();
  const sort = q.sort?.trim();
  if (q.type) {
    if (near && !NEAR_TYPES.has(q.type)) return { error: `near does not work with type "${q.type}".` };
    if (date && !DATE_TYPES.has(q.type)) return { error: `date does not work with type "${q.type}".` };
    if (date) {
      const dateError = validateDateArgument(q.type, date);
      if (dateError) return { error: dateError };
    }
    if (sort) {
      if (q.type !== "course") return { error: 'sort only works with type "course".' };
      if (sort !== "relevance" && !COURSE_SORTS.has(sort))
        return { error: `Unknown course sort "${sort}". Use relevance, ${[...COURSE_SORTS].join(", ")}.` };
    }
    if (q.match !== undefined && q.type !== "page") return { error: 'match only works with type "page".' };
    if (q.type === "space" && near && filter.building && near.toLowerCase() !== filter.building.trim().toLowerCase())
      return { error: "Use near or filter building, not both." };
    if (q.type === "space") {
      const spaceKind = filter.kind?.trim().toLowerCase();
      const bookable = spaceKind === "bookable" || !!date || filter.minutes !== undefined || filter.room !== undefined;
      if (spaceKind === "informal" && (!!date || filter.minutes !== undefined || filter.room !== undefined))
        return { error: 'Space filters "minutes", "room" and date need filter kind:bookable.' };
      if (bookable && filter.type) return { error: 'Space filter "type" only works with kind:informal.' };
    }
  }
  const requestedOffset = q.offset === undefined ? undefined : Number(q.offset);
  if (requestedOffset !== undefined && Number.isFinite(requestedOffset) && Math.floor(requestedOffset) > MAX_OFFSET)
    return { error: `offset must be at most ${MAX_OFFSET}.` };
  const requestedCourses = q.type === "course" ? requestedCourseCodes(q.query, filter) : [];
  const exactCodes = requestedCourses.length;
  const exactLimit = exactCodes > 5 ? Math.min(exactCodes, 20) : 5;
  const limit = Math.max(clampInt(q.limit, exactLimit, 1, 20), exactCodes > 5 ? exactLimit : 1);
  const offset = clampInt(q.offset, 0, 0, MAX_OFFSET);
  if (q.type === "course" && offset >= COURSE_CAP)
    return {
      results: [],
      note: `Course search stops at the first ${COURSE_CAP} matches, so offset ${offset} is past the end.`,
    };
  let records: Rec[];
  let searchNotes: string[] = [];
  let relatedPages: Rec[] = [];
  let usedFallback = false;
  let missingCourses: string[] = [];
  let filteredCourses: string[] = [];
  if (q.type) {
    const type = q.type;
    const runTyped = async (query: string): Promise<SearcherOutput> => {
      try {
        const result = await SEARCHERS[type](
          {
            ...q,
            query,
            limit,
            offset,
            near: near || undefined,
            date: date || undefined,
            sort: sort || undefined,
          },
          filter,
          s,
          now,
          signal,
          context,
        );
        return Array.isArray(result) ? { records: result } : result;
      } catch (error) {
        if (isEmptyResult(error)) return { records: [] };
        throw error;
      }
    };
    const first = await runTyped(q.query);
    records = first.records;
    missingCourses = first.missingCourses ?? [];
    filteredCourses = first.filteredCourses ?? [];
    searchNotes = first.notes ?? [];
    if (records.length === 0 && hasStructuredSearch(q, filter)) {
      usedFallback = true;
      const fallback = await runTyped("");
      records = fallback.records;
      searchNotes = [...searchNotes, ...(fallback.notes ?? [])];
    }
    if (!usedFallback && q.type !== "page" && offset === 0 && q.query.trim()) {
      try {
        const fetchedPages = await searchPages({ ...q, type: undefined }, s, signal);
        relatedPages = fetchedPages.records.slice(0, PAGE_FALLBACK_LIMIT);
        if (fetchedPages.notes?.length) searchNotes.push(...fetchedPages.notes);
      } catch (error) {
        signal?.throwIfAborted();
        if (records.length === 0) throw error;
        searchNotes.push("Related page search failed; results may be incomplete.");
      }
    }
  } else {
    // The untyped search runs over pages and a few entity indexes that take none of these,
    // so refuse them rather than return results that silently ignore them.
    if (sort) return { error: 'sort only works with type "course".' };
    const unused = [filterText && "filter", near && "near", date && "date"].filter(Boolean);
    if (unused.length) return { error: `${unused.join(", ")} only work with a type.` };
    const all = await searchAll(q, s, signal);
    records = all.records;
    searchNotes = all.notes ?? [];
  }
  if (missingCourses.length) {
    const requested = new Set(requestedCourses);
    records = records.filter((record) => {
      const parsed = parseRef(String(record.ref ?? ""));
      return parsed?.prefix === "c" && requested.has(parsed.id.toUpperCase());
    });
  }
  const page = records.slice(offset, offset + limit).map((r) => compact(r) as Rec);
  const nextOffset = offset + limit;
  const hasMore = records.length > nextOffset;
  const more = hasMore && nextOffset <= MAX_OFFSET ? `offset ${nextOffset}` : undefined;
  const related = relatedPages.map((r) => compact(r) as Rec);
  // At the cap a full list may hide more matches that no offset reaches.
  const capped = q.type === "course" && !more && records.length >= COURSE_CAP;
  const fallbackConstraints = [
    q.filter?.trim() ? "filter" : "",
    q.sort?.trim() && q.sort.trim() !== "relevance" ? "sort" : "",
  ].filter(Boolean);
  const missingLabel =
    missingCourses.slice(0, 5).join(", ") + (missingCourses.length > 5 ? ` and ${missingCourses.length - 5} more` : "");
  const filteredLabel =
    filteredCourses.slice(0, 5).join(", ") +
    (filteredCourses.length > 5 ? ` and ${filteredCourses.length - 5} more` : "");
  const notes = [
    ...searchNotes,
    usedFallback && page.length > 0
      ? `No records matched the query words; results use only the ${fallbackConstraints.join(" and ") || "filters"}.`
      : undefined,
    capped ? `Course search stops at the first ${COURSE_CAP} matches; there may be more.` : undefined,
    missingCourses.length ? `No exact course match for ${missingLabel}.` : undefined,
    filteredCourses.length ? `${filteredLabel} did not match the search filters.` : undefined,
    page.length === 0 &&
    records.length === 0 &&
    !missingCourses.length &&
    !filteredCourses.length &&
    searchNotes.length === 0 &&
    related.length === 0
      ? "No matches."
      : undefined,
    page.length === 0 && records.length > 0
      ? `Offset ${offset} is past the ${records.length} matches returned; start from offset 0 or a new query.`
      : undefined,
    hasMore && !more ? `Further results exist, but search offsets stop at ${MAX_OFFSET}; narrow the query.` : undefined,
    related.length
      ? records.length === 0
        ? `No matching ${q.type} records; related pages matched.`
        : "Related pages matched too."
      : undefined,
  ].filter((note): note is string => !!note);
  return {
    results: page,
    ...(related.length ? { pages: related } : {}),
    ...(more ? { more } : {}),
    ...(notes.length ? { note: notes.join(" ") } : {}),
  };
}

/** Drops markdown escapes, images and link targets, which cost tokens and add nothing to read. */
export function cleanMarkdown(text: string): string {
  return text
    .replace(/!?\[Image\]\([^)]*\)\n?/gi, "")
    .replace(/\[([^\]]*)\]\((?:https?:|mailto:|#|\/)[^)]*\)/g, "$1")
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1")
    .replace(/\*\*/g, "")
    .replace(/\n{3,}/g, "\n\n");
}

const PART_TOKENS = 800;
/** A page is returned whole when all its parts fit in this many characters. */
const PAGE_FULL_CHARS = 32_000;

/** Splits markdown at headings into parts of roughly PART_TOKENS tokens. */
export function splitParts(raw: string): { name: string; text: string }[] {
  const markdown = cleanMarkdown(raw);
  const sections: { name: string; text: string }[] = [];
  let current = { name: "intro", text: "" };
  for (const line of markdown.split("\n")) {
    const heading = /^#{1,4}\s+(.+)/.exec(line);
    if (heading && current.text.trim()) {
      sections.push(current);
      current = { name: heading[1].trim().slice(0, 60), text: "" };
    } else if (heading) current.name = heading[1].trim().slice(0, 60);
    current.text += `${line}\n`;
  }
  if (current.text.trim()) sections.push(current);
  const limit = PART_TOKENS * 4;
  const parts: { name: string; text: string }[] = [];
  for (const sec of sections) {
    const last = parts[parts.length - 1];
    if (last && last.text.length + sec.text.length < limit / 2) last.text += sec.text;
    else
      for (let i = 0; i < sec.text.length; i += limit)
        parts.push({ name: i ? `${sec.name} (${i / limit + 1})` : sec.name, text: sec.text.slice(i, i + limit) });
  }
  const names = new Map<string, number>();
  return parts.map((p) => {
    const n = (names.get(p.name) ?? 0) + 1;
    names.set(p.name, n);
    return n > 1 ? { ...p, name: `${p.name} ${n}` } : p;
  });
}

function pickPart(parts: { name: string; text: string }[], part?: string) {
  if (!part) return parts[0];
  const want = part.toLowerCase();
  return (
    parts.find((p) => p.name.toLowerCase() === want) ??
    parts.find((p) => p.name.toLowerCase().includes(want)) ??
    parts[Number(part) - 1]
  );
}

function isMissingDocumentError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as Error & { code?: unknown }).code;
  if (typeof code === "string") return code === "document_not_found";
  return /\bdocument\b.*\bnot found\b/i.test(error.message) || /\bnot found\b.*\bdocument\b/i.test(error.message);
}

async function getPage(id: string, part: string | undefined, s: SearchClient, signal?: AbortSignal): Promise<Rec> {
  const [index, key] = [id.slice(0, id.indexOf("/")), id.slice(id.indexOf("/") + 1)];
  let title: string;
  let url: string;
  let markdown: string;
  let updated: unknown;
  const missingPage = (error: unknown): never => {
    signal?.throwIfAborted();
    if (isMissingDocumentError(error))
      throw new Error(`No page for "${ref("d", id)}". Use the full ref exactly as shown in a search result.`);
    throw error;
  };
  if (index === "doc") {
    const doc = (await run("get_document", { article_id: key }, s, signal).catch(
      missingPage,
    )) as unknown as DocumentDoc;
    title = doc.title;
    url = doc.source_url;
    markdown = doc.content_markdown;
    updated = doc.source_modified_at;
  } else {
    signal?.throwIfAborted();
    const doc = (await withSignal(s, signal)
      .index("pages")
      .getDocument(documentId(key, ref("d", id)))
      .catch(missingPage)) as unknown as Rec;
    title = String(doc.title);
    url = String(doc.url);
    markdown = String(doc.text ?? "");
    updated = doc.date;
  }
  const parts = splitParts(markdown);
  if (!part) {
    const texts = parts.map((p) => p.text.trim()).filter(Boolean);
    const whole = texts.join("\n\n");
    if (whole.length <= PAGE_FULL_CHARS) {
      return {
        ref: ref("d", id),
        title,
        url,
        ...(updated ? { updated: String(updated).slice(0, 10) } : {}),
        text: whole,
      };
    }
    const kept: string[] = [];
    let size = 0;
    for (const text of texts) {
      const next = size + (kept.length ? 2 : 0) + text.length;
      if (kept.length && next > PAGE_FULL_CHARS) break;
      kept.push(text);
      size = next;
    }
    return {
      ref: ref("d", id),
      title,
      url,
      ...(updated ? { updated: String(updated).slice(0, 10) } : {}),
      part: `first ${kept.length} of ${parts.length} parts`,
      text: kept.join("\n\n"),
      parts: parts.map((p) => p.name),
      note: "This page is longer than one result; parts are listed.",
    };
  }
  const chosen = pickPart(parts, part);
  if (!chosen) throw new Error(`No part "${part}". Parts: ${parts.map((p) => p.name).join("; ")}`);
  return {
    ref: ref("d", id),
    title,
    url,
    ...(updated ? { updated: String(updated).slice(0, 10) } : {}),
    part: chosen.name,
    text: chosen.text.trim(),
    ...(parts.length > 1 ? { parts: parts.map((p) => p.name) } : {}),
  };
}

async function getCourse(code: string, part: string | undefined, s: SearchClient, signal?: AbortSignal): Promise<Rec> {
  if (part === "prereqs") {
    const [treeResult, courseResult] = await Promise.allSettled([
      run("get_prereq_tree", { course_code: code }, s, signal),
      run("get_course", { course_code: code }, s, signal),
    ]);
    signal?.throwIfAborted();
    if (treeResult.status === "rejected" && courseResult.status === "rejected") throw treeResult.reason;
    const tree = treeResult.status === "fulfilled" ? treeResult.value : undefined;
    const c = courseResult.status === "fulfilled" ? courseResult.value : undefined;
    const nodes = (tree?.nodes as Rec[] | undefined) ?? [];
    if (!c && (!tree || tree.found === false || nodes.length === 0)) {
      if (courseResult.status === "rejected") throw courseResult.reason;
      throw new Error(`No course found with code "${code}"`);
    }
    const titles = new Map(
      nodes
        .filter((node) => typeof node.code === "string")
        .map((node) => [String(node.code), node.title ? `${node.code} ${node.title}` : String(node.code)]),
    );
    const direct = (text: string | undefined): string[] => {
      const codes = new Set(extractCourseCodes(text ?? ""));
      return [...codes].map((code) => titles.get(code) ?? code).slice(0, 40);
    };
    const prerequisite = plainCodes(c?.prerequisite) as string | undefined;
    const corequisite = plainCodes(c?.corequisite) as string | undefined;
    const directFromTree = nodes
      .filter((node) => node.kind === "course" && node.depth === 1 && typeof node.code === "string")
      .map((node) => titles.get(String(node.code)) ?? String(node.code))
      .slice(0, 40);
    return {
      ref: ref("c", code),
      part,
      prerequisite_courses: c ? direct(prerequisite) : directFromTree,
      ...(corequisite ? { corequisite_courses: direct(corequisite) } : {}),
      ...(prerequisite ? { prerequisite_text: prerequisite } : {}),
      ...(corequisite ? { corequisite_text: corequisite } : {}),
    };
  }
  const c = await run("get_course", { course_code: code, include_grades: part === "grades" }, s, signal);
  const base = courseSummary(c);
  if (part === "sections") {
    return { ref: base.ref, part, sections: compact(((c.sections as Rec[]) ?? []).slice(0, 40)) };
  }
  if (part === "grades") {
    return {
      ref: base.ref,
      part,
      session: c.session,
      grade_avg: c.grade_avg,
      grade_summary: c.grade_summary,
      distribution: (c.grade_distribution as Rec | undefined)?.buckets,
      note: c.note,
    };
  }
  return { ...base, session: c.session, note: c.note, parts: ["sections", "grades", "prereqs"] };
}

async function getProgram(id: string, part: string | undefined, s: SearchClient, signal?: AbortSignal): Promise<Rec> {
  signal?.throwIfAborted();
  const doc = (await withSignal(s, signal)
    .index("admission_programs")
    .getDocument(documentId(id, ref("g", id)))) as unknown as Rec;
  const base = { ref: ref("g", id), title: doc.name, url: doc.url };
  if (!part) {
    return {
      ...base,
      ...(compact({ summary: doc.summary, degrees: doc.degrees, duration: doc.duration, note: doc.note }) as Rec),
      parts: "admission requirements by province, country or curriculum",
    };
  }
  const req = await run("get_admission_requirements", { program: String(doc.name), location: part }, s, signal).catch(
    (error: Error) => {
      // An abort is not a wrong location.
      signal?.throwIfAborted();
      throw new Error(error.message);
    },
  );
  const compacted = compact(req) as Rec;
  const requirements = Array.isArray(req.requirements)
    ? req.requirements.map((item) => compact(item)).filter((item) => item !== undefined)
    : undefined;
  return { ...base, part, ...compacted, ...(requirements ? { requirements } : {}) };
}

/** Meilisearch document ids are letters, digits, _ and -, at most 511 bytes. */
const DOCUMENT_ID = /^[A-Za-z0-9_-]{1,511}$/;

/** A ref's id as a Meilisearch document id; refuses anything else so it can't reach another API path. */
function documentId(id: string, r: string): string {
  if (!DOCUMENT_ID.test(id)) throw new Error(`"${r}" is not a ref search gave out.`);
  return id;
}

const DIRECT_INDEX: Partial<Record<Prefix, string>> = {
  b: "buildings",
  p: "poi",
  z: "parking",
  f: "food",
  s: "study_spaces",
  h: "people",
  k: "key_dates",
};

/** Reads one record by ref; `signal` stops it between lookups. */
export async function get(
  full: string,
  given: string | undefined,
  s: SearchClient,
  signal?: AbortSignal,
): Promise<Rec> {
  // "c:CPSC 110#grades" names a part as show does; refs never carry a raw "#" otherwise.
  const hash = full.indexOf("#");
  const r = hash === -1 ? full : full.slice(0, hash);
  const part = given?.trim() || (hash === -1 ? undefined : full.slice(hash + 1).trim() || undefined);
  const parsed = parseRef(r);
  if (!parsed) throw new Error(`"${r}" is not a ref.`);
  const { prefix, id } = parsed;
  if (prefix === "c") return getCourse(id, part, s, signal);
  if (prefix === "d") return getPage(id, part, s, signal);
  if (prefix === "g") return getProgram(id, part, s, signal);
  if (prefix === "p" && id.startsWith(HOURS_ID))
    return getHours(decodePart(id.slice(HOURS_ID.length)), part, s, signal);
  if (prefix === "s" && id.startsWith(BOOKABLE_SPACE_ID))
    throw new Error(
      `Bookable room availability for ${r} has no stored record; use the availability from the search result.`,
    );
  if (prefix === "b") {
    const b = await run("find_building", { query: id }, s, signal);
    return compact({ ref: r, ...b }) as Rec;
  }
  const index = DIRECT_INDEX[prefix];
  if (!index) throw new Error(`Records of type ${prefix} have nothing more to read; the search result is complete.`);
  signal?.throwIfAborted();
  const doc = (await withSignal(s, signal)
    .index(index)
    .getDocument(documentId(id, r))
    .catch((error: unknown) => {
      signal?.throwIfAborted();
      if (isMissingDocumentError(error)) return null;
      throw error;
    })) as unknown as Rec | null;
  if (!doc) throw new Error(`Nothing more to read for ${r}; its search record is complete.`);
  return compact({ ref: r, ...doc }) as Rec;
}
