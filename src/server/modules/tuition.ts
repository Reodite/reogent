import { filterValue } from "@/src/server/core/filter";
import type { DatasetModule, SearchClient } from "../core/types";

export interface TuitionDoc {
  program: string;
  program_slug: string;
  student_type: "domestic" | "international";
  cohort_year: number | null;
  cohort_rule: "exactly" | "or_later" | null;
  applies_to: string | null; // e.g. "Year 1" vs "Years 2 to 5"
  rate_type: string | null; // column qualifier, e.g. "Law courses"
  unit: string | null; // per_credit | per_instalment | per_year | per_term
  amount_cad: number; // single rate, or the sum of the instalment schedule
  instalments: number[] | null; // per_instalment schedules, in published order
}

// biome-ignore lint/suspicious/noExplicitAny: raw dataset rows
type Row = Record<string, any>;

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const PROGRAM_NOISE = new Set(
  `a about an and applicant applicants approx approximately are as at bachelor bachelors be been by can cohort cohorts cost costs course credit credits degree degrees do does doctor doctoral doctorate estimate estimates fee fees first for fourth from how i in is it living master masters meal me much my of on or our per plan program programs rate rates residence roughly second start started starting student students the third this to total tuition undergrad undergraduate undergrads undergraduates unit units ubc vancouver was were what when where which who why will with year years you your`.split(
    /\s+/,
  ),
);

/** Meaningful lowercase words from a program name or cost question. */
export function programWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(
    (word) => word.length >= 2 && !/^\d+$/.test(word) && !PROGRAM_NOISE.has(word),
  );
}

const DEGREE_LEVELS: Record<string, string> = {
  bachelor: "bachelor",
  bachelors: "bachelor",
  master: "master",
  masters: "master",
  doctor: "doctor",
  doctoral: "doctor",
  doctorate: "doctor",
  phd: "doctor",
};

const DEGREE_ABBREVIATIONS: Record<string, readonly string[]> = {
  ba: ["bachelor", "arts"],
  bsc: ["bachelor", "science"],
  beng: ["bachelor", "engineering"],
  bcom: ["bachelor", "commerce"],
  bfa: ["bachelor", "fine", "arts"],
  bmus: ["bachelor", "music"],
  bsn: ["bachelor", "science", "nursing"],
  ma: ["master", "arts"],
  msc: ["master", "science"],
  meng: ["master", "engineering"],
  mba: ["master", "business", "administration"],
};

const DEGREE_NOISE = new Set([
  "of",
  "in",
  "the",
  "a",
  "an",
  "and",
  "for",
  "with",
  "degree",
  "degrees",
  "program",
  "programs",
]);

/** Meaningful program words for search, keeping degree-level words that programWords removes. */
export function programPhrase(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(
    (word) => word.length >= 2 && !/^\d+$/.test(word) && (!PROGRAM_NOISE.has(word) || !!DEGREE_LEVELS[word]),
  );
}

/** Degree-level words and up to two qualifier words after "of", or common degree abbreviations. */
function degreeWords(text: string): string[] {
  const tokens =
    text
      .toLowerCase()
      .replace(/['’]s\b/g, "s")
      .match(/[a-z0-9]+/g) ?? [];
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const abbreviation = DEGREE_ABBREVIATIONS[tokens[i]];
    if (abbreviation) {
      out.push(...abbreviation);
      continue;
    }
    const level = DEGREE_LEVELS[tokens[i]];
    if (!level) continue;
    out.push(level);
    let j = i + 1;
    if (tokens[j] === "of") j++;
    let qualifiers = 0;
    while (j < tokens.length && qualifiers < 2) {
      const token = tokens[j];
      if (token === "in" || DEGREE_LEVELS[token]) break;
      if (!DEGREE_NOISE.has(token)) {
        out.push(token);
        qualifiers++;
      }
      j++;
    }
  }
  return [...new Set(out)];
}

/** Orders program records by query-word coverage and name match. Drops records that match no query word; with `minCoverage`, drops records below that coverage and returns nothing when the query has no meaningful words. */
export function rankProgramMatches<T extends object>(
  docs: readonly T[],
  query: string,
  options: { minCoverage?: number } = {},
): T[] {
  const terms = [...new Set(programWords(query))];
  if (!docs.length) return [];
  if (!terms.length) return options.minCoverage !== undefined ? [] : [...docs];
  const minCoverage = options.minCoverage ?? 0;
  const queryDegrees = degreeWords(query);
  const scored = docs.map((doc, index) => {
    const record = doc as Record<string, unknown>;
    const name = String(record.program ?? record.name ?? "");
    const degrees = Array.isArray(record.degrees) ? record.degrees.join(" ") : String(record.degrees ?? "");
    const slug = String(record.program_slug ?? record.id ?? "").replace(/-/g, " ");
    const summary = String(record.summary ?? "");
    const interests = Array.isArray(record.interests) ? record.interests.join(" ") : "";
    const words = new Set(programWords(`${name} ${degrees} ${slug} ${summary} ${interests}`));
    const degreeSet = new Set(degreeWords(degrees || name));
    const wordList = [...words];
    const aliases = new Set(wordList.flatMap((word) => DEGREE_ABBREVIATIONS[word] ?? []));
    const matchesWord = (term: string) =>
      words.has(term) ||
      degreeSet.has(term) ||
      aliases.has(term) ||
      (term.length >= 4 &&
        wordList.some((word) => word.length >= 4 && (word.startsWith(term) || term.startsWith(word))));
    const matchesQuery = (term: string) => {
      const expansion = DEGREE_ABBREVIATIONS[term];
      return matchesWord(term) || (!!expansion && expansion.every(matchesWord));
    };
    const titleWords = programWords(name);
    const matched = terms.filter(matchesQuery).length;
    const coverage = matched / terms.length;
    const exact = terms.every((term) => titleWords.includes(term)) ? 0.5 : 0;
    const extra = Math.max(0, titleWords.length - terms.length) * 0.02;
    const degreeScore =
      queryDegrees.length > 0 ? queryDegrees.filter((word) => degreeSet.has(word)).length / queryDegrees.length : 0;
    return { doc, index, score: coverage + exact - extra + degreeScore * 0.2, coverage, matched };
  });
  return scored
    .filter((item) => item.matched > 0 && item.coverage >= minCoverage)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((item) => item.doc);
}

/** Keep every row with a numeric amount, whatever the billing unit — flat-fee
 *  programs bill per_instalment (74% of the table), not per_credit. Derive
 *  `program_slug` (4.2). The ID extends the design's 4-part key with
 *  applies_to, the column qualifier, and the unit — real data has per-year,
 *  per-course-level, and per-unit rate variants. */
export function transformTuition(row: Row): { id: string; doc: TuitionDoc } | null {
  if (typeof row.amount !== "number" || !row.program) return null;
  const qualifier = String(row.column ?? "").match(/\(([^)]+)\)\s*$/)?.[1] ?? null;
  const doc: TuitionDoc = {
    program: String(row.program),
    program_slug: slugify(String(row.program)),
    student_type: row.student_type,
    cohort_year: row.cohort_year ?? null,
    cohort_rule: row.cohort_rule ?? null,
    applies_to: row.applies_to ?? null,
    rate_type: qualifier && !/^commence/i.test(qualifier) ? qualifier : null,
    unit: row.unit ?? null,
    amount_cad: row.amount,
    instalments: null,
  };
  return { id: tuitionId(doc), doc };
}

function tuitionId(doc: TuitionDoc): string {
  return [
    doc.program_slug,
    doc.student_type,
    doc.cohort_year,
    doc.cohort_rule,
    slugify(doc.applies_to ?? ""),
    slugify(doc.rate_type ?? ""),
    slugify(doc.unit ?? ""),
  ].join("#");
}

/** Instalment schedules arrive as one indistinguishable row per instalment
 *  (same program/cohort/column, only the amount differs). Collapse each key
 *  group to one doc: `instalments` keeps the schedule, `amount_cad` its sum. */
export function meltTuition(rows: Row[]): TuitionDoc[] {
  const groups = new Map<string, TuitionDoc[]>();
  for (const row of rows) {
    const t = transformTuition(row);
    if (!t) continue;
    groups.set(t.id, [...(groups.get(t.id) ?? []), t.doc]);
  }
  return [...groups.values()].map((g) =>
    g.length === 1
      ? g[0]
      : {
          ...g[0],
          amount_cad: Math.round(g.reduce((s, r) => s + r.amount_cad, 0) * 100) / 100,
          instalments: g.map((r) => r.amount_cad),
        },
  );
}

/** Cohort resolution: exact-year match wins, else the newest `or_later` rule
 *  at or before the cohort year, else the rate with no cohort restriction. */
function pickCohortRow(rows: TuitionDoc[], cohortYear: number): TuitionDoc | null {
  const exact = rows.find((r) => r.cohort_rule === "exactly" && r.cohort_year === cohortYear);
  if (exact) return exact;
  const orLater = rows
    .filter((r) => r.cohort_rule === "or_later" && r.cohort_year !== null && r.cohort_year <= cohortYear)
    .sort((a, b) => (b.cohort_year ?? 0) - (a.cohort_year ?? 0))[0];
  if (orLater) return orLater;
  return rows.find((r) => r.cohort_year === null) ?? null;
}

/** Resolves tuition for the given program slug, student type, and cohort year.
 *  Replicates the per-tool logic but exported so get_costs can dispatch to it. */
export async function lookupTuition(
  input: { program_slug: string; student_type: string; cohort_year: number },
  search: SearchClient,
): Promise<Record<string, unknown>> {
  const slug = slugify(String(input.program_slug ?? ""));
  const studentType = String(input.student_type ?? "").toLowerCase();
  const cohortYear = Number(input.cohort_year);
  const bySlug = async (s: string) => {
    const res = await search.index("tuition").search("", {
      filter: `program_slug = ${filterValue(s)} AND student_type = ${filterValue(studentType)}`,
      limit: 50,
    });
    return res.hits as unknown as TuitionDoc[];
  };

  let rows = await bySlug(slug);
  if (rows.length === 0) {
    const terms = [...new Set(programWords(input.program_slug))];
    const docs: TuitionDoc[] = [];
    if (terms.length) {
      const filter = `student_type = ${filterValue(studentType)}`;
      const responses = await Promise.all(
        terms.map((term) => search.index("tuition").search(term, { filter, limit: 20 })),
      );
      for (const response of responses) docs.push(...(response.hits as unknown as TuitionDoc[]));
    }
    const best = rankProgramMatches(docs, input.program_slug, { minCoverage: 1 })[0];
    if (best) rows = await bySlug(best.program_slug);
  }
  const variants = new Map<string, TuitionDoc[]>();
  for (const r of rows) {
    const key = `${r.applies_to}#${r.rate_type}#${r.unit}`;
    variants.set(key, [...(variants.get(key) ?? []), r]);
  }
  const resolved = [...variants.values()].map((group) => pickCohortRow(group, cohortYear)).filter((r) => r !== null);
  if (resolved.length === 0) {
    throw new Error(
      `No tuition found for program "${input.program_slug}" (${studentType}, cohort ${cohortYear}). Try kind "estimate" for cost estimates, or check the program name.`,
    );
  }
  const primary =
    resolved.find((r) => r.unit === "per_credit" && r.applies_to === null && r.rate_type === null) ??
    resolved.find((r) => r.unit === "per_credit") ??
    resolved.find((r) => r.applies_to === null && r.rate_type === null) ??
    resolved[0];
  const others = resolved.filter((r) => r !== primary);
  return {
    program: primary.program,
    program_slug: primary.program_slug,
    student_type: primary.student_type,
    cohort_year: cohortYear,
    unit: primary.unit,
    amount_cad: primary.amount_cad,
    ...(primary.instalments ? { instalments: primary.instalments } : {}),
    ...(primary.unit === "per_credit" ? { per_credit_cad: primary.amount_cad } : {}),
    ...(primary.applies_to ? { applies_to: primary.applies_to } : {}),
    ...(primary.rate_type ? { rate_type: primary.rate_type } : {}),
    ...(others.length > 0
      ? {
          other_rates: others.map((r) => ({
            applies_to: r.applies_to,
            rate_type: r.rate_type,
            unit: r.unit,
            amount_cad: r.amount_cad,
            ...(r.instalments ? { instalments: r.instalments } : {}),
          })),
        }
      : {}),
  };
}

export const tuition: DatasetModule = {
  name: "tuition",
  indices: [
    {
      index: "tuition",
      settings: {
        searchableAttributes: ["program", "program_slug"],
        filterableAttributes: ["program_slug", "student_type", "cohort_year", "cohort_rule"],
      },
      async *read(store) {
        yield* meltTuition((await store.getJson("finances/tuition.json")) as Row[]);
      },
      transform(doc: TuitionDoc) {
        return { id: tuitionId(doc), doc };
      },
    },
  ],
  tools: [],
};
