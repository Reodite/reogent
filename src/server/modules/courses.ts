import { EmptyResultError } from "@/src/server/core/errors";
import { filterValue } from "@/src/server/core/filter";
import { normalizeCourseCode } from "@/src/shared/course-code";
import { formatSeconds } from "../core/time";
import type { DatasetModule, SearchClient } from "../core/types";
import {
  buildRecordsFromDistributions,
  courseRecordId,
  defaultSession,
  isSession,
  type CourseCalRow,
  type Session,
} from "../course-records";
import { getIndexFreshness } from "../freshness";
import { courseAverage, courseGrades } from "./grades";

export interface CourseSection {
  section: string;
  term: string | null;
  days: string[];
  start_seconds: number | null;
  end_seconds: number | null;
  instructor?: string;
  status?: string;
}

export interface CourseDoc {
  code: string; // "CPSC_V 110"
  subject: string; // "CPSC_V"
  number: string;
  /** Hundred-level bucket parsed from `number` (110 → 100), for level filtering. Null when unparseable. */
  level: number | null;
  title: string;
  description: string;
  credits: number | null;
  prerequisite: string | null; // null when absent/empty (drives has_no_prereqs)
  corequisite: string | null;
  sections: CourseSection[];
  /** Distinct section term names, e.g. "2026-27 Winter Term 1". */
  terms: string[];
}

// biome-ignore lint/suspicious/noExplicitAny: raw dataset rows
type Row = Record<string, any>;

const normalize = (s: unknown): string | null => {
  const v = typeof s === "string" ? s.trim() : "";
  return v === "" ? null : v;
};

function parseCredits(credit: unknown): number | null {
  const m = typeof credit === "string" ? credit.match(/[\d.]+/) : null;
  return m ? Number(m[0]) : null;
}

/** Hundred-level bucket from a course number: "110" → 100, "4A" → 400. Null when no leading digit. */
function parseLevel(number: string): number | null {
  const m = number.match(/\d/);
  return m ? Number(m[0]) * 100 : null;
}

const courseTerms = (sections: CourseSection[]): string[] => [
  ...new Set(sections.map((s) => s.term).filter((t): t is string => t != null)),
];

/** Joins the academic-calendar catalogue with courses/sections per QUERYING.md:
 *  calendar code = subjects[related.course_code].name + " " + field_course_number,
 *  sections attach via courses/courses.field_course_code. */
export function joinCourses(tables: {
  calCourses: Row[];
  calSubjects: Row[];
  schedCourses: Row[];
  sections: Row[];
  terms: Row[];
  statuses: Row[];
}): CourseDoc[] {
  const subjectName = new Map(tables.calSubjects.map((s) => [s.id, s.name as string]));
  const termName = new Map(tables.terms.map((t) => [t.id, t.name as string]));
  const statusName = new Map(tables.statuses.map((s) => [s.id, s.name as string]));
  const codeById = new Map(tables.schedCourses.map((c) => [c.id, c.field_course_code as string]));

  const sectionsByCode = new Map<string, CourseSection[]>();
  for (const s of tables.sections) {
    const code = codeById.get(s.related?.course);
    if (!code) continue;
    const list = sectionsByCode.get(code) ?? [];
    list.push({
      section: String(s.field_section_number ?? ""),
      term: termName.get(s.related?.academic_term) ?? null,
      days: Array.isArray(s.field_days) ? s.field_days : [],
      start_seconds: typeof s.field_start_time === "number" ? s.field_start_time : null,
      end_seconds: typeof s.field_end_time === "number" ? s.field_end_time : null,
      ...(s.field_instructors?.[0] ? { instructor: String(s.field_instructors[0]) } : {}),
      ...(statusName.has(s.related?.status) ? { status: statusName.get(s.related?.status) } : {}),
    });
    sectionsByCode.set(code, list);
  }

  const docs = new Map<string, CourseDoc>(); // dedupe catalogue by course code, first wins
  for (const row of tables.calCourses) {
    const subject = subjectName.get(row.related?.course_code);
    const number = row.field_course_number;
    if (!subject || number == null) continue;
    const code = `${subject} ${number}`;
    if (docs.has(code)) continue;
    const sections = sectionsByCode.get(code) ?? [];
    docs.set(code, {
      code,
      subject,
      number: String(number),
      level: parseLevel(String(number)),
      title: row.field_course_title ?? String(row.title ?? "").replace(/^.*?:\s*/, ""),
      description: row.description_text ?? "",
      credits: parseCredits(row.field_course_credit),
      prerequisite: normalize(row.prerequisite),
      corequisite: normalize(row.corequisite),
      sections,
      terms: courseTerms(sections),
    });
  }

  // Scheduled courses missing from the calendar catalogue (21% of sections)
  // still get a doc, synthesized from the schedule table — its description at
  // 86% fill and prerequisites at 40% are worse than the calendar's, but far
  // better than the course not existing.
  const schedByCode = new Map<string, Row>();
  for (const c of tables.schedCourses) {
    if (c.field_course_code && !schedByCode.has(c.field_course_code)) schedByCode.set(c.field_course_code, c);
  }
  for (const [code, sections] of sectionsByCode) {
    if (docs.has(code)) continue;
    const row = schedByCode.get(code);
    if (!row) continue;
    const [subject = "", number = ""] = code.split(" ");
    docs.set(code, {
      code,
      subject,
      number,
      level: parseLevel(number),
      title: String(row.title ?? code),
      description: row.description_text ?? "",
      credits: parseCredits(row.field_credits),
      prerequisite: normalize(row.prerequisite),
      corequisite: normalize(row.corequisite),
      sections,
      terms: courseTerms(sections),
    });
  }
  return [...docs.values()];
}

/** Presents section times to the model as human-readable HH:MM values. */
export function presentCourse(doc: CourseDoc, maxSections = Number.POSITIVE_INFINITY) {
  const sections = doc.sections.slice(0, maxSections).map(({ start_seconds, end_seconds, ...rest }) => ({
    ...rest,
    start_time: start_seconds === null ? null : formatSeconds(start_seconds),
    end_time: end_seconds === null ? null : formatSeconds(end_seconds),
  }));
  return { ...doc, sections, total_sections: doc.sections.length };
}

/** Uppercases a subject and adds the Vancouver suffix when no campus suffix is present: "cpsc" becomes "CPSC_V". */
export const upSubject = (s: string) => {
  const up = s.trim().toUpperCase();
  return up.includes("_") ? up : `${up}_V`;
};

/** Fetches the per-session grade record for a course code, or null when that session has no record. */
export async function getSessionRecord(
  search: SearchClient,
  code: string,
  session: Session,
): Promise<Record<string, unknown> | null> {
  try {
    const id = courseRecordId(normalizeCourseCode(code), session);
    return (await search.index("course_sessions").getDocument(id)) as unknown as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function findByCode(search: SearchClient, courseCode: string): Promise<CourseDoc | null> {
  const norm = courseCode.trim().toUpperCase().replace(/\s+/g, " ");
  const [subject = "", number = ""] = norm.split(" ");
  const candidates = [...new Set([norm, `${upSubject(subject)} ${number}`])];
  // Try each candidate as an exact filter match
  for (const code of candidates) {
    const res = await search.index("courses").search("", {
      filter: `code = ${filterValue(code)}`,
      limit: 1,
    });
    if (res.hits[0]) return res.hits[0] as unknown as CourseDoc;
  }
  return null;
}

export const courses: DatasetModule = {
  name: "courses",
  indices: [
    {
      index: "courses",
      settings: {
        searchableAttributes: ["title", "description", "code", "subject", "number"],
        filterableAttributes: ["code", "subject", "credits", "level", "prerequisite", "terms"],
        sortableAttributes: ["code"],
      },
      async *read(store) {
        const [calCourses, calSubjects, schedCourses, sections, terms, statuses] = (await Promise.all([
          store.getJson("academic-calendar/vancouver/courses.json"),
          store.getJson("academic-calendar/vancouver/subjects.json"),
          store.getJson("courses/courses.json"),
          store.getJson("courses/sections.json"),
          store.getJson("courses/terms.json"),
          store.getJson("courses/statuses.json"),
        ])) as Row[][];
        yield* joinCourses({ calCourses, calSubjects, schedCourses, sections, terms, statuses });
      },
      transform(doc: CourseDoc) {
        return { id: doc.code, doc };
      },
    },
    {
      index: "course_sessions",
      settings: {
        searchableAttributes: ["title", "code", "subject", "faculty"],
        filterableAttributes: [
          "code",
          "subject",
          "level",
          "session",
          "credits",
          "faculty",
          "term",
          "average",
          "reported",
        ],
        sortableAttributes: ["code", "average", "reported"],
      },
      async *read(store) {
        const [distRows, calCourses, calSubjects, calFaculties] = (await Promise.all([
          store.getJson("grades/distributions.json"),
          store.getJson("academic-calendar/vancouver/courses.json"),
          store.getJson("academic-calendar/vancouver/subjects.json"),
          store.getJson("academic-calendar/vancouver/faculties.json"),
        ])) as [Record<string, unknown>[], Row[], Row[], Row[]];
        yield* buildRecordsFromDistributions({
          distRows: distRows as unknown as Parameters<typeof buildRecordsFromDistributions>[0]["distRows"],
          calCourses: calCourses as unknown as CourseCalRow[],
          calSubjects: calSubjects as unknown as Parameters<typeof buildRecordsFromDistributions>[0]["calSubjects"],
          calFaculties: calFaculties as unknown as Parameters<typeof buildRecordsFromDistributions>[0]["calFaculties"],
        });
      },
      transform(doc) {
        return { id: (doc as { id: string }).id, doc: doc as unknown as Record<string, unknown> };
      },
    },
  ],
  tools: [
    {
      spec: {
        name: "find_courses",
        description:
          "Search or browse UBC Vancouver courses. By default returns the latest winter session; pass session to choose another (e.g. 2025S, 2024W). Without a query, filter by subject/level/credits/term/has_no_prereqs to browse. Results can be sorted by students, code, or averages. Results include each course's session average when signed-in.",
        inputSchema: {
          json: {
            type: "object",
            properties: {
              query: { type: "string", description: "Keywords to match against course title, description, and code" },
              session: { type: "string", description: "Session, e.g. 2025W, 2025S, 2024W. Default: latest winter." },
              subject: { type: "string", description: 'Subject code filter, e.g. "CPSC"' },
              level: { type: "number", description: "Course level bucket, e.g. 100, 200, 300, 400" },
              credits: { type: "number", description: "Exact credit count filter, e.g. 3" },
              term: { type: "string", description: 'Term filter, e.g. "1", "2", "1-2"' },
              has_no_prereqs: { type: "boolean", description: "If true, only courses with no prerequisites" },
              min_grade_avg: { type: "number", description: "Minimum average, e.g. 80" },
              max_grade_avg: { type: "number", description: "Maximum average" },
              sort: {
                type: "string",
                enum: [
                  "relevance",
                  "code",
                  "grade_avg_desc",
                  "grade_avg_asc",
                  "students_desc",
                  "students_asc",
                  "average_desc",
                  "average_asc",
                ],
                description:
                  "Sort order: relevance/code/grade_avg (pooled), students/average (session). Default: relevance when query present, code otherwise.",
              },
              faculty: { type: "string", description: "Faculty, e.g. Faculty of Science" },
              limit: { type: "number", description: "Max results (default 20, cap 50)" },
            },
            required: [],
          },
        },
      },
      async execute(input, search) {
        const {
          query,
          session: rawSession,
          subject,
          level,
          credits,
          faculty,
          has_no_prereqs,
          term,
          min_grade_avg,
          max_grade_avg,
          sort,
          limit,
        } = input as Record<string, unknown>;
        if (
          (min_grade_avg !== undefined && (typeof min_grade_avg !== "number" || !Number.isFinite(min_grade_avg))) ||
          (max_grade_avg !== undefined && (typeof max_grade_avg !== "number" || !Number.isFinite(max_grade_avg)))
        ) {
          throw new Error("Grade bounds must be finite numbers");
        }
        if (min_grade_avg !== undefined && max_grade_avg !== undefined && min_grade_avg > max_grade_avg) {
          throw new Error("Grade bounds must have minimum at or below maximum");
        }
        const requestedSession = typeof rawSession === "string" ? rawSession.trim() : "";
        if (requestedSession && !isSession(requestedSession)) {
          throw new Error(
            `Unknown session "${requestedSession}". Valid sessions: ${["2021S", "2021W", "2022S", "2022W", "2023S", "2023W", "2024S", "2024W", "2025S", "2025W"].join(", ")}`,
          );
        }
        const session: Session = (requestedSession || defaultSession()) as Session;
        const filters: string[] = [];
        if (subject) filters.push(`subject = ${filterValue(upSubject(String(subject)))}`);
        if (level !== undefined) filters.push(`level = ${Number(level)}`);
        if (credits !== undefined) filters.push(`credits = ${credits}`);
        if (has_no_prereqs) filters.push("prerequisite IS NULL");
        if (term) filters.push(`terms = ${filterValue(String(term))}`);
        const sortBy = String(sort ?? "");
        const isSessionSort =
          sortBy === "students_desc" ||
          sortBy === "students_asc" ||
          sortBy === "average_desc" ||
          sortBy === "average_asc" ||
          sortBy === "code";
        const isPooledSort = sortBy === "grade_avg_desc" || sortBy === "grade_avg_asc";
        const needsGradeJoin = isPooledSort || min_grade_avg !== undefined || max_grade_avg !== undefined;
        const facultyFilter = faculty ? `faculty = ${filterValue(String(faculty))}` : undefined;

        // Faculty metadata and session averages live in the session index.
        const hasGradeBounds = min_grade_avg !== undefined || max_grade_avg !== undefined;
        const useSessionIndex = isSessionSort || ((faculty || hasGradeBounds) && !isPooledSort);
        if (useSessionIndex) {
          if (facultyFilter) filters.push(facultyFilter);
          if (min_grade_avg !== undefined) filters.push(`average >= ${min_grade_avg}`);
          if (max_grade_avg !== undefined) filters.push(`average <= ${max_grade_avg}`);
          const meiliSort =
            sortBy === "students_desc"
              ? ["reported:desc"]
              : sortBy === "students_asc"
                ? ["reported:asc"]
                : sortBy === "average_desc"
                  ? ["average:desc"]
                  : sortBy === "average_asc"
                    ? ["average:asc"]
                    : ["code:asc"];
          const sessionFilter = `session = '${session}'`;
          const filterStr = filters.length > 0 ? `${sessionFilter} AND ${filters.join(" AND ")}` : sessionFilter;
          const res = await search.index("course_sessions").search(query ? String(query) : "", {
            filter: filterStr,
            sort: meiliSort,
            limit: Math.min(Number(limit) || 20, 50),
          });
          const hits = res.hits as unknown as Record<string, unknown>[];
          if (hits.length === 0)
            throw new EmptyResultError(`No courses matched${query ? ` "${query}"` : " those filters"} in ${session}`);
          // Normalize to the courses shape the renderers already consume.
          const courses = hits.map((h) => ({
            code: h.code as string,
            subject: h.subject as string,
            number: String(h.number ?? ""),
            level: (h.level as number | null) ?? null,
            title: (h.title as string) ?? "",
            description: h.description as string | null,
            credits: (h.credits as number | null) ?? null,
            prerequisite: null,
            corequisite: null,
            sections: [] as unknown[],
            terms: [] as string[],
            // Session-enriched fields the table/chart use directly
            session: h.session as string,
            average: h.average as number,
            reported: h.reported as number,
            buckets: h.buckets as Record<string, number>,
            grade_avg: h.average as number,
          }));
          return { courses, session };
        }

        if (!query && filters.length === 0 && !needsGradeJoin) {
          throw new Error("Provide a query or at least one filter (subject, level, credits, term, or has_no_prereqs)");
        }

        if (needsGradeJoin) {
          // Pull the full candidate pool before ranking by grade: a top-N by
          // average can sit anywhere in code order, so a truncated pool would
          // silently drop eligible courses (e.g. NURS beyond the first 200).
          // Paginate to exhaustion, up to a hard cap, and flag when capped.
          const POOL_PAGE = 200;
          const POOL_CAP = 2000;
          const candidates: CourseDoc[] = [];
          let facultyTruncated = false;
          const courseMaxTotalHits = (await search.index("courses").getSettings()).pagination?.maxTotalHits ?? 1000;
          const sessionMaxTotalHits = facultyFilter
            ? ((await search.index("course_sessions").getSettings()).pagination?.maxTotalHits ?? 1000)
            : 1000;
          const sessionPageSize = Math.min(100, sessionMaxTotalHits);
          let offset = 0;
          let scanned = 0;
          let estimated = Number.POSITIVE_INFINITY;
          for (;;) {
            const catRes = await search.index("courses").search(query ? String(query) : "", {
              filter: filters.length > 0 ? filters.join(" AND ") : undefined,
              sort: query ? undefined : ["code:asc"],
              limit: POOL_PAGE,
              offset,
              attributesToRetrieve: undefined,
            });
            estimated = catRes.estimatedTotalHits;
            let page = catRes.hits as unknown as CourseDoc[];
            scanned += page.length;
            if (facultyFilter && page.length > 0) {
              const codes = [...new Set(page.map(({ code }) => normalizeCourseCode(code)))];
              const matching = new Set<string>();
              const CODE_BATCH = 100;
              for (let i = 0; i < codes.length; i += CODE_BATCH) {
                const codeBatch = codes.slice(i, i + CODE_BATCH);
                const filter = `session = ${filterValue(session)} AND ${facultyFilter} AND code IN [${codeBatch.map(filterValue).join(", ")}]`;
                let offset = 0;
                if (sessionPageSize === 0) {
                  facultyTruncated = true;
                  continue;
                }
                while (offset < sessionMaxTotalHits) {
                  const members = await search.index("course_sessions").search("", {
                    filter,
                    limit: sessionPageSize,
                    offset,
                    attributesToRetrieve: ["code"],
                  });
                  for (const hit of members.hits) matching.add(normalizeCourseCode(String(hit.code)));
                  offset += members.hits.length;
                  if (members.hits.length < sessionPageSize) break;
                }
                const { totalHits } = await search.index("course_sessions").search("", {
                  filter,
                  hitsPerPage: 0,
                  page: 1,
                  attributesToRetrieve: ["code"],
                });
                if (totalHits > sessionMaxTotalHits) facultyTruncated = true;
              }
              page = page.filter(({ code }) => matching.has(normalizeCourseCode(code)));
            }
            candidates.push(...page);
            offset += POOL_PAGE;
            if (catRes.hits.length < POOL_PAGE || scanned >= POOL_CAP) break;
          }
          const truncated = scanned < estimated || (scanned >= courseMaxTotalHits && estimated >= courseMaxTotalHits);
          if (candidates.length === 0 && !truncated) {
            throw new EmptyResultError(`No courses matched${query ? ` "${query}"` : " those filters"}`);
          }
          if (facultyTruncated) {
            throw new Error("Faculty course matches exceed the session index result cap; narrow the query or filters.");
          }
          const withGrades = await Promise.all(
            candidates.map(async (c) => ({
              course: c,
              avg_grade: await courseAverage(search, c.subject, c.number),
            })),
          );
          const min = min_grade_avg ?? Number.NEGATIVE_INFINITY;
          const max = max_grade_avg ?? Number.POSITIVE_INFINITY;
          const ranked = withGrades.filter(
            (r): r is { course: CourseDoc; avg_grade: number } =>
              r.avg_grade !== null && r.avg_grade >= min && r.avg_grade <= max,
          );
          if (sortBy === "grade_avg_asc") {
            ranked.sort((a, b) => a.avg_grade - b.avg_grade);
          } else {
            ranked.sort((a, b) => b.avg_grade - a.avg_grade);
          }
          const asOf = await getIndexFreshness("courses");
          return {
            courses: ranked.slice(0, Math.min(Number(limit) || 20, 50)).map((r) => ({
              ...presentCourse(r.course, 10),
              grade_avg: r.avg_grade,
            })),
            ...(asOf ? { catalog_as_of: asOf } : {}),
            ...(truncated
              ? {
                  note: `Sorting was evaluated over the first ${scanned} catalogue matches; results may be incomplete.`,
                }
              : {}),
          };
        }

        const res = await search.index("courses").search(query ? String(query) : "", {
          filter: filters.length > 0 ? filters.join(" AND ") : undefined,
          sort: query ? undefined : ["code:asc"],
          limit: Math.min(Number(limit) || 20, 50),
        });
        const hits = res.hits as unknown as CourseDoc[];
        if (hits.length === 0)
          throw new EmptyResultError(`No courses matched${query ? ` "${query}"` : " those filters"}`);
        const courses = hits.map((h) => presentCourse(h, 10));
        // Collect available terms for agent self-correction of unmatched term.
        const availableTerms = term ? [...new Set(hits.flatMap((h) => h.terms))].sort() : undefined;
        // Seat statuses come from the catalog snapshot — label the vintage so
        // stale Open/Closed flags are never quoted as live.
        const asOf = await getIndexFreshness("courses");
        return {
          courses,
          ...(availableTerms ? { available_terms: availableTerms } : {}),
          ...(asOf ? { catalog_as_of: asOf } : {}),
        };
      },
    },
    {
      spec: {
        name: "get_course",
        description:
          "Get the full record for one UBC course by its course code. By default returns the latest winter session; pass session to choose another. Includes description, credits, prerequisites, sections, and a pooled grade summary. Set include_grades to also get the grade distribution histogram.",
        inputSchema: {
          json: {
            type: "object",
            properties: {
              course_code: { type: "string", description: 'Course code, e.g. "CPSC 110" or "CPSC_V 110"' },
              session: { type: "string", description: "Session, e.g. 2025W. Default: latest winter." },
              include_grades: {
                type: "boolean",
                description: "If true, include the grade distribution histogram",
              },
            },
            required: ["course_code"],
          },
        },
      },
      async execute(input, search) {
        const rawSession = typeof input.session === "string" ? input.session.trim() : "";
        if (rawSession && !isSession(rawSession)) {
          throw new Error(`Unknown session "${rawSession}"`);
        }
        const session = (rawSession || defaultSession()) as Session;
        const doc = await findByCode(search, String(input.course_code ?? ""));
        if (!doc) throw new EmptyResultError(`No course found with code "${input.course_code}"`);
        const base = presentCourse(doc);
        // Session-enriched grade/distribution for the requested session; null falls through to pooled.
        const sessRec = await getSessionRecord(search, doc.code, session);
        const asOf = await getIndexFreshness("courses");
        if (sessRec) {
          const result: Record<string, unknown> = {
            ...base,
            session,
            average: sessRec.average,
            reported: sessRec.reported,
            buckets: sessRec.buckets,
            grade_avg: sessRec.average,
            ...(asOf ? { catalog_as_of: asOf } : {}),
          };
          if (input.include_grades) {
            result.grade_distribution = {
              buckets: sessRec.buckets,
              total_enrolled: sessRec.reported,
              sample_sections: 1,
            };
            result.grade_summary = {
              avg: sessRec.average,
              median: sessRec.weightedMedian ?? null,
              sample_sections: 1,
              latest_year: Number(String(session).slice(0, 4)),
            };
          }
          return result;
        }
        const grade = await courseAverage(search, doc.subject, doc.number);
        if (grade === null)
          return {
            ...base,
            session,
            note: `Not offered in ${session}; showing pooled record.`,
            ...(asOf ? { catalog_as_of: asOf } : {}),
          };
        const result: Record<string, unknown> = {
          ...base,
          session,
          grade_avg: grade,
          ...(asOf ? { catalog_as_of: asOf } : {}),
        };
        if (input.include_grades) {
          const full = await courseGrades(search, doc.subject, doc.number);
          if (full) {
            result.grade_summary = full.summary;
            result.grade_distribution = full.distribution;
          }
        }
        return { ...result, note: `Not offered in ${session}; showing pooled record.` };
      },
    },
  ],
};
