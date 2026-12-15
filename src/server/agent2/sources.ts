// Each record type picks its own lookup behind search/get: keyword indexes for exact
// data, live APIs for dated data, and section-level search over page text.

import type { SearchClient, ToolDef } from "@/src/server/core/types";
import { modules } from "@/src/server/modules";
import type { DocumentDoc } from "@/src/server/modules/documents";
import { stripCampusSuffix } from "@/src/shared/course-code";
import { Meilisearch } from "meilisearch";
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

/** Drops ids, coordinates, nulls and markup; caps long strings and lists. */
export function compact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || value === "") return undefined;
  if (typeof value === "string") {
    const text = value
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    return text.length > 400 ? `${text.slice(0, 400)}…` : text || undefined;
  }
  if (Array.isArray(value)) {
    const items = value
      .slice(0, 8)
      .map((v) => compact(v, depth + 1))
      .filter((v) => v !== undefined);
    if (items.length === 0) return undefined;
    return value.length > 8 ? [...items, `+${value.length - 8} more`] : items;
  }
  if (typeof value === "object") {
    if (depth > 3) return undefined;
    const out: Rec = {};
    for (const [k, v] of Object.entries(value as Rec)) {
      if (DROP.test(k)) continue;
      const c = compact(v, depth + 1);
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
  return {
    ref: courseRef(String(c.code)),
    title: c.title,
    credits: c.credits,
    description: c.description,
    prerequisite: plainCodes(c.prerequisite),
    corequisite: plainCodes(c.corequisite),
    terms: c.terms,
    sections: sections.length || undefined,
    grade_avg: c.grade_avg,
  };
}

const withRef = (prefix: Prefix, idKey: string) => (r: Rec) => ({ ref: ref(prefix, String(r[idKey])), ...r });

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

/** "subject:CPSC level:300 credits:3" → { subject: "CPSC", level: "300", credits: "3" } */
export function parseFilter(filter = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of filter.matchAll(/(\w+):("[^"]*"|\S+)/g)) out[m[1].toLowerCase()] = m[2].replace(/^"|"$/g, "");
  return out;
}

const num = (v: string | undefined) => (v === undefined || Number.isNaN(Number(v)) ? undefined : Number(v));

function dateRange(date?: string): { from?: string; to?: string } {
  if (!date) return {};
  const [from, to] = date.split(/\.\.|\s+to\s+|\//).map((s) => s.trim());
  return { from, to: to || from };
}

type Searcher = (
  q: SearchInput,
  f: Record<string, string>,
  s: SearchClient,
  now: Date,
  signal?: AbortSignal,
) => Promise<Rec[]>;

/** The calendar year on a date in Vancouver. */
export function vancouverYear(now: Date): number {
  return Number(now.toLocaleString("en-CA", { timeZone: "America/Vancouver", year: "numeric" }));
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

/** Library hours records read back through get as p:hours/<branch title>. */
export const HOURS_ID = "hours/";

const SEARCHERS: Record<RecordType, Searcher> = {
  async course(q, f, s, _now, signal) {
    const res = await run(
      "find_courses",
      {
        query: q.query,
        subject: f.subject,
        level: num(f.level),
        credits: num(f.credits),
        term: f.term,
        faculty: f.faculty,
        session: f.session,
        has_no_prereqs: f.prereqs === "none" || f.no_prereqs === "true" ? true : undefined,
        min_grade_avg: num(f.min_avg),
        max_grade_avg: num(f.max_avg),
        sort: q.sort === "distance" || q.sort === "date" ? undefined : q.sort,
        // One extra tells whether there is a next page.
        limit: Math.min((q.offset ?? 0) + (q.limit ?? 5) + 1, COURSE_CAP),
      },
      s,
      signal,
    );
    return ((res.courses as Rec[]) ?? []).map(courseSummary);
  },
  async program(q, f, s, _now, signal) {
    const res = await run("find_programs", { query: q.query, degree: f.degree, limit: 20 }, s, signal);
    return ((res.programs as Rec[]) ?? []).map((p) => ({ ref: ref("g", String(p.id)), ...p }));
  },
  async building(q, _f, s, _now, signal) {
    const res = await run("find_building", { query: q.query }, s, signal);
    return [{ ref: ref("b", String(res.code)), ...res }];
  },
  async place(q, f, s, _now, signal) {
    const res = await run(
      "find_places",
      {
        query: q.query || undefined,
        category: f.category,
        near_building: q.near,
        ev_charging: f.ev === "true" || undefined,
        accessible_stalls: f.accessible === "true" || undefined,
        motorcycle: f.motorcycle === "true" || undefined,
        bike_cage: f.bike === "true" || undefined,
        limit: 20,
      },
      s,
      signal,
    );
    const parking = f.category === "parking";
    return ((res[parking ? "parking" : "places"] as Rec[]) ?? []).map(withRef(parking ? "z" : "p", "id"));
  },
  async food(q, _f, s, _now, signal) {
    const res = await run("find_food", { query: q.query || undefined, near_building: q.near, limit: 20 }, s, signal);
    return ((res.places as Rec[]) ?? []).map(withRef("f", "id"));
  },
  async parking(q, f, s, now, signal) {
    return SEARCHERS.place(q, { ...f, category: "parking" }, s, now, signal);
  },
  async space(q, f, s, _now, signal) {
    const res = await run(
      "find_study_spaces",
      {
        query: q.query || undefined,
        building: q.near ?? f.building,
        date: q.date,
        kind: f.kind,
        space_type: f.type,
        min_capacity: num(f.capacity),
        min_minutes: num(f.minutes),
        room: f.room,
        limit: 20,
      },
      s,
      signal,
    );
    return ((res.spaces as Rec[]) ?? []).map((r) => ({
      ...withRef("s", "id")(r),
      ...(res.kind ? { kind: res.kind } : {}),
    }));
  },
  async person(q, _f, s, _now, signal) {
    const res = await run("find_person", { query: q.query, limit: 20 }, s, signal);
    return ((res.people as Rec[]) ?? []).map(withRef("h", "id"));
  },
  async event(q, f, s, _now, signal) {
    const { from, to } = dateRange(q.date);
    const res = await run(
      "find_events",
      { query: q.query || undefined, from_date: from, to_date: to, category: f.category, limit: 30 },
      s,
      signal,
    );
    return ((res.events as Rec[]) ?? []).map((e) => ({
      ...withRef("e", "id")(e),
      text: String(e.text ?? "").slice(0, 200),
    }));
  },
  async date(q, f, s, _now, signal) {
    const res = await run("get_key_dates", { query: q.query || undefined, kind: f.kind, limit: 20 }, s, signal);
    return ((res.dates as Rec[]) ?? []).map((d) => ({ ...withRef("k", "id")(d), url: d.source_url }));
  },
  async cost(q, f, s, now, signal) {
    const student = f.student ?? f.student_type;
    const kind = f.kind ?? (student ? "tuition" : "estimate");
    const year = num(f.year) ?? vancouverYear(now);
    const res = await run(
      "get_costs",
      {
        kind,
        program_slug: kind === "tuition" ? q.query : undefined,
        student_type: kind === "tuition" ? student : undefined,
        cohort_year: kind === "tuition" ? year : undefined,
        program: kind === "estimate" ? q.query : undefined,
        item: kind === "living" ? q.query || undefined : undefined,
        query: kind === "fees" || kind === "housing" ? q.query : undefined,
        fees_student_type: kind === "fees" ? student : undefined,
      },
      s,
      signal,
    );
    const id = costId({ kind, query: q.query, student, year: kind === "tuition" ? year : undefined });
    return [{ ref: ref("t", id), title: `${kind} ${q.query}`.trim(), ...res }];
  },
  async hours(q, _f, s, _now, signal) {
    const res = await run("get_library_hours", { query: q.query || undefined, date: q.date, limit: 20 }, s, signal);
    return ((res.branches as Rec[]) ?? []).map(hoursRecord);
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
  const date = part && /^\d{4}-\d{2}-\d{2}$/.test(part.trim()) ? part.trim() : undefined;
  const res = await run("get_library_hours", { query: title, date, limit: 20 }, s, signal);
  const branches = (res.branches as Rec[]) ?? [];
  const branch = branches.find((b) => String(b.title) === title);
  if (!branch) throw new Error(`No library branch named "${title}". Search with type hours to find it.`);
  return {
    ...(compact(hoursRecord(branch)) as Rec),
    parts: "pass a date as part, YYYY-MM-DD, for that day's hours",
  };
}

const PAGE_INDEXES = ["documents", "pages"] as const;

const STOP_WORDS = new Set(
  `a about after all also am an and any are as at be been before but by can could did do does doing for from get
  got had has have how i if in into is it its just me might more most much my need no not now of on or our out
  over please should so some than that the their them then there these they this those to too up us was we were
  what when where which while who why will with would you your yours i'm can't don't`.split(/\s+/),
);

/** Keeps the words that carry meaning. Common words make keyword search slow and noisy over long pages. */
export function keywords(query: string): string {
  const kept = query
    .replace(/[?!.,;:"]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOP_WORDS.has(w.toLowerCase()));
  return kept.length ? kept.join(" ") : query;
}

/** How far hybrid page search leans on meaning over keywords; any other match keeps the even split. */
export function semanticRatio(match: unknown): number {
  return match === "exact" ? 0.1 : match === "meaning" ? 0.9 : 0.5;
}

/** Keyword search over documents and pages, hybrid when MEILI_EMBEDDER names an embedder on both indexes. */
async function searchPages(q: SearchInput, s: SearchClient, signal?: AbortSignal): Promise<Rec[]> {
  const embedder = process.env.MEILI_EMBEDDER;
  signal?.throwIfAborted();
  const res = await s.multiSearch(
    {
      federation: { limit: 20, offset: 0 },
      queries: PAGE_INDEXES.map((indexUid) => ({
        indexUid,
        q: embedder ? q.query : keywords(q.query),
        attributesToCrop: indexUid === "documents" ? ["search_sections"] : ["text"],
        cropLength: 40,
        attributesToRetrieve: ["original_id", "id", "title", "source_url", "url", "source_modified_at", "date"],
        ...(embedder ? { hybrid: { embedder, semanticRatio: semanticRatio(q.match) } } : {}),
      })),
    },
    { signal },
  );
  const seen = new Set<string>();
  const out: Rec[] = [];
  for (const hit of res.hits as Rec[]) {
    const url = String(hit.source_url ?? hit.url ?? "");
    if (seen.has(url)) continue;
    seen.add(url);
    const formatted = (hit._formatted ?? {}) as Rec;
    const raw = formatted.search_sections ?? formatted.text;
    const excerpt = (typeof raw === "string" ? [raw] : Object.values((raw as Rec) ?? {}))
      .map(String)
      .find((t) => t.trim());
    const id = hit.original_id ? `doc/${hit.original_id}` : `page/${hit.id}`;
    out.push({
      ref: ref("d", id),
      title: hit.title,
      url,
      updated: String(hit.source_modified_at ?? hit.date ?? "").slice(0, 10) || undefined,
      excerpt: excerpt && cleanMarkdown(excerpt),
    });
  }
  return out;
}

/** Entity indexes searched alongside pages when no type is given, with how each hit becomes a record. */
const ENTITIES: Record<string, (hit: Rec) => Rec> = {
  courses: courseSummary,
  admission_programs: (h) => ({ ref: ref("g", String(h.id)), name: h.name, summary: h.summary, url: h.url }),
  buildings: (h) => ({ ref: ref("b", String(h.code)), code: h.code, name: h.name }),
  poi: (h) => ({ ref: ref("p", String(h.id)), ...h }),
};

/** One ranked list across pages and the entity indexes; weak entity matches are dropped. */
async function searchAll(q: SearchInput, s: SearchClient, signal?: AbortSignal): Promise<Rec[]> {
  signal?.throwIfAborted();
  const [pages, entities] = await Promise.all([
    searchPages(q, s, signal).catch(() => [] as Rec[]),
    s
      .multiSearch(
        {
          federation: { limit: 10 },
          queries: Object.keys(ENTITIES).map((indexUid) => ({
            indexUid,
            q: keywords(q.query),
            rankingScoreThreshold: 0.85,
          })),
        },
        { signal },
      )
      .then((r) => r.hits as Rec[])
      .catch(() => [] as Rec[]),
  ]);
  // Both halves stand in empty lists for failures; an abort is not an empty result.
  signal?.throwIfAborted();
  const hits = entities.map((h) => ENTITIES[String((h._federation as Rec).indexUid)](h));
  return [...hits.slice(0, 5), ...pages];
}

const MAX_OFFSET = 100;

/** A whole number within [min, max], or the fallback when the value isn't a finite number. */
function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.floor(n), min), max);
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
): Promise<Rec> {
  const limit = clampInt(q.limit, 5, 1, 20);
  const offset = clampInt(q.offset, 0, 0, MAX_OFFSET);
  const wrong = (["type", "filter", "near", "date", "sort"] as const).filter(
    (k) => q[k] !== undefined && q[k] !== null && typeof q[k] !== "string",
  );
  if (wrong.length) return { error: `${wrong.join(", ")} must be text, e.g. filter:"subject:CPSC level:300".` };
  if (q.type === "course" && offset >= COURSE_CAP)
    return {
      results: [],
      note: `Course search stops at the first ${COURSE_CAP} matches, so offset ${offset} is past the end. Narrow it with more words or filters (subject:, level:, term:) instead.`,
    };
  const filter = parseFilter(q.filter);
  let records: Rec[];
  if (q.type) {
    if (!Object.hasOwn(SEARCHERS, q.type))
      return { error: `Unknown type "${q.type}". Use one of: ${TYPES.join(", ")}.` };
    try {
      records = await SEARCHERS[q.type]({ ...q, limit, offset }, filter, s, now, signal);
    } catch (error) {
      // Dataset tools throw "No ... matched" for empty results; that is data, not a failure.
      if (error instanceof Error && /^No /.test(error.message)) records = [];
      else throw error;
    }
  } else {
    // The untyped search runs over pages and a few entity indexes that take none of these,
    // so refuse them rather than return results that silently ignore them.
    const unused = [
      q.filter?.trim() && "filter",
      q.near?.trim() && "near",
      q.date?.trim() && "date",
      q.sort && q.sort !== "relevance" && "sort",
    ].filter(Boolean);
    if (unused.length)
      return {
        error: `${unused.join(", ")} only work with a type. Pass type too: e.g. course for subject:/level: filters or a grade sort; place, food or space for near; event, hours or space for date; cost for kind:/student:/year:.`,
      };
    records = await searchAll(q, s, signal);
  }
  const page = records.slice(offset, offset + limit).map((r) => compact(r) as Rec);
  const more = records.length > offset + limit;
  // At the cap a full list may hide more matches that no offset reaches.
  const capped = q.type === "course" && !more && records.length >= COURSE_CAP;
  return {
    results: page,
    ...(more ? { more: `offset ${offset + limit}` } : {}),
    ...(capped
      ? {
          note: `Course search stops at the first ${COURSE_CAP} matches; there may be more. Narrow it with more words or filters (subject:, level:, term:).`,
        }
      : page.length === 0
        ? { note: "No matches. Try other words, a different type, or fewer filters." }
        : {}),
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

async function getPage(id: string, part: string | undefined, s: SearchClient, signal?: AbortSignal): Promise<Rec> {
  const [index, key] = [id.slice(0, id.indexOf("/")), id.slice(id.indexOf("/") + 1)];
  let title: string;
  let url: string;
  let markdown: string;
  let updated: unknown;
  if (index === "doc") {
    const doc = (await run("get_document", { article_id: key }, s, signal)) as unknown as DocumentDoc;
    title = doc.title;
    url = doc.source_url;
    markdown = doc.content_markdown;
    updated = doc.source_modified_at;
  } else {
    signal?.throwIfAborted();
    const doc = (await withSignal(s, signal)
      .index("pages")
      .getDocument(documentId(key, ref("d", id)))) as unknown as Rec;
    title = String(doc.title);
    url = String(doc.url);
    markdown = String(doc.text ?? "");
    updated = doc.date;
  }
  const parts = splitParts(markdown);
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
    const tree = await run("get_prereq_tree", { course_code: code }, s, signal);
    const nodes = ((tree.nodes as Rec[]) ?? []).filter((n) => n.kind === "course" && n.depth !== 0);
    return {
      ref: ref("c", code),
      part,
      prerequisite_courses: nodes.map((n) => `${n.code}${n.title ? ` ${n.title}` : ""}`).slice(0, 40),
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
      parts: "admission requirements: pass a province, country or curriculum as part, e.g. BC, Ontario, IB",
    };
  }
  const req = await run("get_admission_requirements", { program: String(doc.name), location: part }, s, signal).catch(
    (error: Error) => {
      // An abort is not a wrong location.
      signal?.throwIfAborted();
      throw new Error(`${error.message}. Name the province, country or curriculum in full, e.g. British Columbia.`);
    },
  );
  return { ...base, part, ...(compact(req) as Rec) };
}

/** Meilisearch document ids are letters, digits, _ and -, at most 511 bytes. */
const DOCUMENT_ID = /^[A-Za-z0-9_-]{1,511}$/;

/** A ref's id as a Meilisearch document id; refuses anything else so it can't reach another API path. */
function documentId(id: string, r: string): string {
  if (!DOCUMENT_ID.test(id)) throw new Error(`"${r}" is not a ref search gave out. Use a ref from search results.`);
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
  if (!parsed) throw new Error(`"${r}" is not a ref. Refs look like c:CPSC 110 or d:doc/123 and come from search.`);
  const { prefix, id } = parsed;
  if (prefix === "c") return getCourse(id, part, s, signal);
  if (prefix === "d") return getPage(id, part, s, signal);
  if (prefix === "g") return getProgram(id, part, s, signal);
  if (prefix === "p" && id.startsWith(HOURS_ID))
    return getHours(decodePart(id.slice(HOURS_ID.length)), part, s, signal);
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
    .catch(() => null)) as unknown as Rec | null;
  if (!doc) throw new Error(`Nothing more to read for ${r}; its search record is complete.`);
  return compact({ ref: r, ...doc }) as Rec;
}
