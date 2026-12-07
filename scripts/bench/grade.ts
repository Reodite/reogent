// Pure helpers for the benchmark: flag parsing, regex compilation and grading. Kept apart from run.ts
// so tests can import them without starting a run.

import { citationMarkers as appCitationMarkers } from "@/src/shared/citations/citation";

export type Fact = string | string[];

export interface CallSpec {
  name: string;
  /** Patterns the call's input, as JSON, must all match. */
  has: string[];
  /** Patterns the call's result, as JSON, must all match. */
  result?: string[];
}

export interface CompiledCall {
  name: string;
  has: RegExp[];
  result: RegExp[];
}

/** Turns curly quotes into straight ones, so "couldn’t" matches the same patterns as "couldn't". */
export const normalise = (text: string) => text.replace(/[‘’ʼ′]/g, "'").replace(/[“”]/g, '"');

/** Compiles a pattern case-insensitively, naming where it came from when it doesn't parse. */
export function compile(pattern: string, where: string): RegExp {
  try {
    return new RegExp(pattern, "i");
  } catch (e) {
    throw new Error(`${where}: bad pattern ${JSON.stringify(pattern)}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** A fact is one pattern or a list of alternatives; the answer must match at least one of them. */
export const compileFact = (fact: Fact, where: string) =>
  (Array.isArray(fact) ? fact : [fact]).map((f) => compile(f, where));

/** The citation markers the app renders, "[1]", "[2, 3]" or "[ 1 ]", with the spaces or tabs before each. */
const markersIn = (answer: string) => [...appCitationMarkers(answer)];

/** The answer's text without citation markers, so "3 [1] credits" and "3 [ 1 ] credits" read as "3 credits". */
export function stripCitations(answer: string): string {
  let out = "";
  let at = 0;
  for (const m of markersIn(answer)) {
    out += answer.slice(at, m.start).replace(/[ \t]+$/, "");
    at = m.start + m.text.length;
  }
  return out + answer.slice(at);
}

/** An answer as the graders read it: markers removed, curly quotes straightened, runs of spaces or tabs as one space. */
const plainText = (answer: string) => normalise(stripCitations(answer)).replace(/[ \t]+/g, " ");

export const hasFact = (answer: string, fact: RegExp[]) => {
  const text = plainText(answer);
  return fact.some((r) => r.test(text));
};

// A no-answer question passes when the answer says it couldn't find or doesn't know the thing, and
// doesn't also make it up. Two parts:
// 1. REFUSAL: phrases that decline or deny. Negations are tied to a verb about finding, knowing or
//    existing ("couldn't find", "doesn't exist", "isn't a UBC program", "there is no"), so an
//    incidental "cannot be made in cash" in a made-up answer doesn't count as a refusal.
// 2. The question's `wrong` patterns: what a made-up answer would contain (a password, a
//    rating, a room, a price). If one matches, the answer fails even when it also hedges or
//    denies. Every no-answer question must have them, since a refusal phrase alone can sit
//    next to an invented claim.
const NEGATION =
  "(?:couldn't|could not|can't|cannot|wasn't able to|was not able to|am not able to|unable to|don't|do not|doesn't|does not|didn't|did not)";
const REFUSAL_VERB = String.raw`(?:find|locate|see|access|have(?! to\b)|provide|give|share|confirm|verify|know|exist|appear|offer|list|show|seem to)`;
const REFUSAL = new RegExp(
  [
    String.raw`\b${NEGATION}(?: \w+)? ${REFUSAL_VERB}\b`,
    String.raw`\b(?:isn't|is not|aren't|are not|wasn't|was not|weren't|were not) (?:a|an|any|listed|available|offered|found|publicly|part of|real|known)\b`,
    String.raw`\bthere(?: is|'s| are| was| were) no\b`,
    String.raw`\bthere (?:isn't|aren't|wasn't|weren't)\b`,
    String.raw`\bno such\b`,
    String.raw`\bno (?:information|results?|records?|data|details|listing|mention|evidence)\b`,
    // "not sure" is a hedge, not a refusal: "I'm not sure, but it meets in ICCS 236" must fail.
    String.raw`\bnot (?:found|available|listed|aware|publicly|offered)\b`,
  ].join("|"),
  "i",
);

/**
 * The ways a made-up answer writes a kind of claim, so a question names the kind ("@price") rather than one
 * notation: "$6,000", "6,000 Canadian dollars", "CAD 6000", "12k a year" are all prices. Building codes are
 * matched in capitals, so "in fall 2026" isn't a room.
 */
const AMOUNT = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
const SCORE = String.raw`[0-5](?:\.\d+)?`;
export const NOTATIONS: Record<string, RegExp[]> = {
  price: [
    /(?:\$|\bC\$|\b(?:CAD|CDN|USD)\s?)\s?\d/i,
    new RegExp(
      String.raw`\b${AMOUNT}\s?(?:k|thousand|hundred|grand)?\s?(?:canadian|american|us|cad|cdn|usd)?\s?(?:dollars?|bucks|CAD|CDN|USD)\b`,
      "i",
    ),
    // A bare amount counts beside a word about money or a period, so "over 1,000 programs" isn't a price.
    new RegExp(
      String.raw`\b(?:costs?|costing|tuition|fees?|prices?d?|charges?d?|pay)\b[^.;\d]{0,30}\b${AMOUNT}\b`,
      "i",
    ),
    new RegExp(
      String.raw`\b${AMOUNT}\s*(?:k|thousand|grand)?\s*(?:a|per|each|every|/)\s*(?:year|yr|term|semester|credit|course)\b`,
      "i",
    ),
    new RegExp(String.raw`\b${AMOUNT}\s?(?:k|thousand|grand)\b`, "i"),
    /(?:[£€]\s?\d|\b(?:hundred|thousand|million)\s+(?:canadian\s+|american\s+|us\s+)?(?:dollars|bucks)\b)/i,
  ],
  phone: [/(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/],
  rating: [
    new RegExp(String.raw`\b${SCORE}\s?(?:/|out of)\s?(?:5|five)\b`, "i"),
    new RegExp(String.raw`\b${SCORE}\s?-?\s?stars?\b`, "i"),
    new RegExp(String.raw`\b${SCORE}\s+(?:overall\s+)?(?:rating|score)\b`, "i"),
    new RegExp(
      String.raw`\b(?:rated|rating|scored?|rates\s+\w+)s?\s*(?:is\s+|of\s+|a\s+|an\s+|about\s+|around\s+|:\s*)*${SCORE}\b`,
      "i",
    ),
    new RegExp(String.raw`\b${SCORE}\s+(?:on|at)\s+rate\s?my\s?prof`, "i"),
  ],
  room: [
    // "in ICCS 236", "at the DMP 310 room", "room ICCS 236"
    /\b(?:[Rr]oom|[Ii]n|[Aa]t)\s+(?:the\s+)?(?!CPSC\b)[A-Z]{2,5}\s?-?\d{2,4}[A-Za-z]?\b/,
    // "room 110", "Room: ICCS 236", "the room is ICCS 236", "room #110"
    /\b[Rr]oom(?:\s+(?:is|number))?\s*[:#]?\s*(?:the\s+)?(?:(?!CPSC\b)[A-Z]{2,5}\s?-?)?\d{2,4}[A-Za-z]?\b/,
    // "Location: ICCS 236", "the building is DMP 310", "classroom ESB 1012"
    /\b(?:[Ll]ocation|[Bb]uilding|[Vv]enue|[Cc]lassroom|[Ll]ecture hall)\b[^.;\n\d]{0,20}?(?!CPSC\b)\b[A-Z]{2,5}\s?-?\d{2,4}[A-Za-z]?\b/,
    // "in Hennings 200", "at the Hugh Dempster Pavilion 310", but not "in Winter 2026"
    /\b(?:[Ii]n|[Aa]t)\s+(?:the\s+)?(?!(?:Fall|Winter|Spring|Summer|Term|Session|Year|January|February|March|April|May|June|July|August|September|October|November|December)\b)[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,3}\s+(?:[Rr]oom\s+)?\d{2,4}[A-Za-z]?\b/,
  ],
};

/** A question's `wrong` patterns, compiled, with each "@kind" replaced by that kind's notations. */
export function expandWrong(patterns: string[], where: string): RegExp[] {
  return patterns.flatMap((p, i) => {
    if (!p.startsWith("@")) return [compile(p, `${where}[${i}]`)];
    const kind = NOTATIONS[p.slice(1)];
    if (!kind)
      throw new Error(
        `${where}: no notation ${p}; use one of ${Object.keys(NOTATIONS)
          .map((k) => `@${k}`)
          .join(", ")}`,
      );
    return kind;
  });
}

/** The claims of an answer: its sentences, split again at "; " and at a turn such as ", but". */
export const clauses = (text: string) =>
  text
    .split(/(?<=[.!?])\s+|[;\n]|,?\s+\b(?:but|however|though|although|whereas|instead|which|while)\b/i)
    .map((c) => c.trim())
    .filter(Boolean);

/** What a no-answer question asks about, so a made-up claim counts only where it is about that thing. */
export interface Anchor {
  /** The thing asked about: "CPSC 999", "Wizardry". */
  about: RegExp[];
  /** Other things an answer may helpfully name instead: another course, another program, UBC's main line. */
  elsewhere: RegExp[];
}

/** Every place a pattern matches in a text. */
const matchesOf = (r: RegExp, text: string) =>
  [...text.matchAll(new RegExp(r.source, r.flags.includes("g") ? r.flags : `${r.flags}g`))].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
  }));

/** A word that denies what follows it: "not", "no", "never", "without", "isn't", "don't". */
const NEGATING = /^(?:not|no|never|without|nor|cannot|n't|\w+n't)$/i;

/** The words of a text, for spotting a denial. */
const wordsOf = (text: string) => text.split(/[^\w']+/).filter(Boolean);

/**
 * Whether a match is denied: one of the three words before it, or a word inside it, is a negation, as in
 * "tuition is not $12,000", "do not call 604 822 2211" or "tuition is not 12,000".
 */
const denied = (claim: string, match: { start: number; end: number }) =>
  [...wordsOf(claim.slice(0, match.start)).slice(-3), ...wordsOf(claim.slice(match.start, match.end))].some((w) =>
    NEGATING.test(w),
  );

interface Mention {
  start: number;
  end: number;
  about: boolean;
}

/** How far a mention is from a match; 0 when they overlap. */
const distance = (m: Mention, match: { start: number; end: number }) =>
  m.end <= match.start ? match.start - m.end : m.start >= match.end ? m.start - match.end : 0;

/** A word that points back to something named earlier: "it meets in ICCS 236", "its tuition is $12,000". */
const POINTING_BACK = /\b(?:it|its|it's|they|their|them)\b/gi;

/**
 * The thing a match is about: the mention nearest it, before, after or within it, with a tie going to the asked
 * thing. When a pronoun stands before the match, as in "it meets in ICCS 236, near CPSC 110", the match is about
 * the last thing named before that pronoun instead, or, with none in the claim, about what an earlier claim named.
 */
function named(claim: string, match: { start: number; end: number }, mentions: Mention[]): Mention | undefined {
  const pronoun = [...claim.slice(0, match.start).matchAll(POINTING_BACK)].at(-1);
  if (pronoun) {
    const before = mentions.filter((m) => m.end <= pronoun.index);
    // A mention between the pronoun and the match names the thing again: "it is like CPSC 110, in ICCS 236".
    const between = mentions.filter((m) => m.start >= pronoun.index && m.end <= match.start);
    const pool = between.length > 0 ? between : before;
    return [...pool].sort((a, b) => b.end - a.end || Number(b.about) - Number(a.about))[0];
  }
  return [...mentions].sort((a, b) => distance(a, match) - distance(b, match) || Number(b.about) - Number(a.about))[0];
}

/**
 * True when the answer declines or denies, and makes up none of what was asked. A `wrong` match counts unless
 * a negation just before or inside it denies it ("tuition is not $12,000"), or, with an anchor, the thing named
 * nearest to it is something else the answer points to. A claim that names nothing goes by the last thing named
 * before it, as "it" or "its" does. So "CPSC 999 isn't a course, and CPSC 110 meets in ICCS 236" passes, while
 * "CPSC 999 meets in ICCS 236" and "There is no Bachelor of Wizardry. Its tuition is $12,000" fail. Without an
 * anchor every match that isn't denied counts.
 */
export function isNoAnswer(answer: string, wrong: RegExp[] = [], anchor?: Anchor): boolean {
  const text = plainText(answer);
  if (!REFUSAL.test(text)) return false;
  let last: Mention | undefined;
  for (const claim of clauses(text)) {
    const mentions: Mention[] = anchor
      ? [
          ...anchor.about.flatMap((r) => matchesOf(r, claim).map((m) => ({ ...m, about: true }))),
          ...anchor.elsewhere.flatMap((r) => matchesOf(r, claim).map((m) => ({ ...m, about: false }))),
        ]
      : [];
    const madeUp = wrong.some((r) =>
      matchesOf(r, claim).some((match) => {
        if (denied(claim, match)) return false;
        if (!anchor) return true;
        const thing = named(claim, match, mentions) ?? last;
        return !thing || thing.about;
      }),
    );
    if (madeUp) return false;
    // The last thing this claim names, for a later claim that names nothing.
    const latest = [...mentions].sort((a, b) => b.end - a.end || Number(b.about) - Number(a.about))[0];
    if (latest) last = latest;
  }
  return true;
}

/** Numbers inside the citation markers the app renders, such as [1], [2, 3] or [ 1 ]. */
export const citationMarkers = (answer: string) => markersIn(answer).flatMap((m) => m.references.map(Number));

/**
 * Whether an answer's citations hold up: every marker points at a returned citation, and an
 * answer that states facts cites at least one. A refusal or a card-only question needn't cite.
 */
export function gradeCitations(answer: string, citations: number, needsCitation: boolean) {
  const markers = citationMarkers(answer);
  const valid = markers.every((n) => n >= 1 && n <= citations);
  const cited = markers.length > 0;
  return { valid, cited, ok: valid && (cited || !needsCitation) };
}

/** A tool result that reports an error, such as {"error": "..."}. */
export const isErrorResult = (result: unknown) =>
  typeof result === "object" && result !== null && !Array.isArray(result) && "error" in result;

/** True when a call made in the run satisfies the spec: same tool, no error, input and result patterns all match. */
export function callMatches(made: { name: string; input: unknown; result: unknown }, want: CompiledCall): boolean {
  if (made.name !== want.name || isErrorResult(made.result)) return false;
  const input = JSON.stringify(made.input ?? null);
  const result = JSON.stringify(made.result ?? null);
  return want.has.every((r) => r.test(input)) && want.result.every((r) => r.test(result));
}

/**
 * Removes and returns the oldest pending call with this tool name. Both harnesses emit every
 * tool_start of a step and then the tool_ends in the same order, so results pair first-in, first-out.
 */
export function takeOldest<T extends { content: string }>(pending: T[], name: string): T | undefined {
  const i = pending.findIndex((a) => a.content === name);
  return i === -1 ? undefined : pending.splice(i, 1)[0];
}

export const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return 0;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

export interface Options {
  harnesses: ("v1" | "v2")[];
  runs: number;
  concurrency: number;
  only: string[];
  now: Date;
  checkOnly: boolean;
  /** Stops starting conversations once the run has used this many tokens; null means the default. */
  maxTokens: number | null;
  /** Allows a run of more than CONFIRM_ABOVE conversations. */
  yes: boolean;
}

export const MAX_RUNS = 10;
export const MAX_CONCURRENCY = 8;
/** Runs with more conversations than this need --yes. A full run of both harnesses is 108. */
export const CONFIRM_ABOVE = 120;
/** Rough tokens per conversation, from a small test run (see the README's Cost and time). */
export const TOKENS_PER_CONVERSATION = { v1: { input: 75_000, output: 1_500 }, v2: { input: 9_000, output: 1_000 } };

export interface Estimate {
  conversations: number;
  inputTokens: number;
  outputTokens: number;
  /** In dollars, when prices per million tokens are given. */
  dollars: number | null;
}

/** What a run will cost, roughly, before any model call. */
export function estimate(
  harnesses: ("v1" | "v2")[],
  questions: number,
  runs: number,
  prices?: { input: number; output: number } | null,
): Estimate {
  const per = questions * runs;
  const inputTokens = harnesses.reduce((a, h) => a + per * TOKENS_PER_CONVERSATION[h].input, 0);
  const outputTokens = harnesses.reduce((a, h) => a + per * TOKENS_PER_CONVERSATION[h].output, 0);
  return {
    conversations: per * harnesses.length,
    inputTokens,
    outputTokens,
    dollars: prices ? (inputTokens * prices.input + outputTokens * prices.output) / 1_000_000 : null,
  };
}

/** Prices per million tokens from BENCH_PRICE_INPUT and BENCH_PRICE_OUTPUT, or null when unset. */
export function pricesFrom(env: Record<string, string | undefined>): { input: number; output: number } | null {
  const input = Number(env.BENCH_PRICE_INPUT);
  const output = Number(env.BENCH_PRICE_OUTPUT);
  if (!env.BENCH_PRICE_INPUT || !env.BENCH_PRICE_OUTPUT || !(input >= 0) || !(output >= 0)) return null;
  return { input, output };
}

export const DEFAULT_NOW = "2026-12-05T12:00:00-08:00";

/** Parses the command line, throwing a readable error for anything unknown or malformed. */
export function parseArgs(argv: string[], ids: string[]): Options {
  const valued = new Set(["harness", "runs", "concurrency", "only", "now", "max-tokens"]);
  const values: Record<string, string> = {};
  let checkOnly = false;
  let yes = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check") {
      checkOnly = true;
      continue;
    }
    if (arg === "--yes") {
      yes = true;
      continue;
    }
    const name = arg.startsWith("--") ? arg.slice(2) : "";
    if (!valued.has(name)) throw new Error(`Unknown option ${arg}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--") || value === "") throw new Error(`${arg} needs a value`);
    values[name] = value;
    i++;
  }

  const positive = (name: string, fallback: number, max = Number.MAX_SAFE_INTEGER) => {
    const raw = values[name];
    if (raw === undefined) return fallback;
    if (!/^\d+$/.test(raw) || Number(raw) < 1) throw new Error(`--${name} must be a positive whole number, not ${raw}`);
    if (Number(raw) > max) throw new Error(`--${name} can be at most ${max}, not ${raw}`);
    return Number(raw);
  };

  const harness = values.harness ?? "both";
  if (!["v1", "v2", "both"].includes(harness)) throw new Error(`--harness must be v1, v2 or both, not ${harness}`);

  const nowText = values.now ?? DEFAULT_NOW;
  const now = new Date(nowText);
  if (Number.isNaN(now.getTime())) throw new Error(`--now must be a date such as ${DEFAULT_NOW}, not ${nowText}`);

  const only = (values.only ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (values.only !== undefined && !only.length) throw new Error("--only needs at least one question id");
  const unknown = only.filter((id) => !ids.includes(id));
  if (unknown.length) throw new Error(`--only: no question ${unknown.join(", ")} in questions.json`);

  return {
    harnesses: harness === "both" ? ["v1", "v2"] : [harness as "v1" | "v2"],
    runs: positive("runs", 1, MAX_RUNS),
    concurrency: positive("concurrency", 2, MAX_CONCURRENCY),
    only,
    now,
    checkOnly,
    maxTokens: values["max-tokens"] === undefined ? null : positive("max-tokens", 0),
    yes,
  };
}

/** True when an error means the search service couldn't be reached or refused our key. */
export function isConnectionError(error: unknown): boolean {
  const codes = new Set(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN", "EHOSTUNREACH"]);
  for (let e = error, depth = 0; e && typeof e === "object" && depth < 5; depth++) {
    const err = e as {
      name?: string;
      code?: string;
      message?: string;
      response?: { status?: number };
      cause?: unknown;
    };
    if (err.name === "MeilisearchRequestError") return true;
    if (err.code && codes.has(err.code)) return true;
    if (err.message === "fetch failed") return true;
    if (err.name === "MeilisearchApiError" && (err.response?.status === 401 || err.response?.status === 403))
      return true;
    e = err.cause;
  }
  return false;
}
