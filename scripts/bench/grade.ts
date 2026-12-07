// Pure helpers for the benchmark: flag parsing, regex compilation and grading. Kept apart from run.ts
// so tests can import them without starting a run.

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

/** Citation markers such as " [1]" or " [2, 3]", removed the way the app removes them from replayed history. */
const CITATION_MARKER = /[ \t]*\[\d+(?:\s*,\s*\d+)*\]/g;

/** The answer's text without citation markers, so "3 [1] credits" reads as "3 credits". */
export const stripCitations = (answer: string) => answer.replace(CITATION_MARKER, "");

export const hasFact = (answer: string, fact: RegExp[]) => {
  const text = normalise(stripCitations(answer));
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
 * notation: "$6,000", "6,000 dollars", "CAD 6000", "12k a year" are all prices.
 */
export const NOTATIONS: Record<string, string[]> = {
  price: [
    String.raw`(?:\$|\bC\$|\b(?:CAD|CDN|USD)\s?)\s?\d`,
    String.raw`\b\d[\d,]*(?:\.\d+)?\s?(?:k|thousand|hundred)?\s?(?:dollars?|bucks|CAD|CDN|USD)\b`,
    // A bare amount counts beside a word about money or a period, so "over 1,000 programs" isn't a price.
    String.raw`\b(?:costs?|costing|tuition|fees?|prices?d?|charges?d?|pay)\b[^.;\d]{0,30}\b(?:\d{1,3}(?:,\d{3})+|\d{3,6})(?:\.\d+)?\b`,
    String.raw`\b(?:\d{1,3}(?:,\d{3})+|\d{3,6})(?:\.\d+)?\s*(?:a|per|each|every|/)\s*(?:year|yr|term|semester|credit|course)\b`,
    String.raw`\b\d+(?:\.\d+)?\s?k\b`,
  ],
  phone: [String.raw`(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b`],
  rating: [
    String.raw`\b[0-5](?:\.\d+)?\s?(?:/|out of)\s?(?:5|five)\b`,
    String.raw`\b[0-5](?:\.\d+)?\s?stars?\b`,
    String.raw`\b(?:rated|rating of|score of|scores?|rating)\s+(?:is\s+|of\s+|a\s+|an\s+|about\s+|around\s+)*[0-5](?:\.\d+)?\b`,
  ],
  room: [
    String.raw`\b(?:room|in|at)\s+(?!cpsc\b|the\b|an?\b)[a-z]{2,5}\s?-?\d{2,4}[a-z]?\b`,
    String.raw`\broom\s+\d{2,4}\b`,
  ],
};

/** A question's `wrong` patterns with each "@kind" replaced by that kind's notations. */
export function expandWrong(patterns: string[], where: string): string[] {
  return patterns.flatMap((p) => {
    if (!p.startsWith("@")) return [p];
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

/**
 * True when the answer declines or denies, and makes up none of what was asked. A `wrong` pattern counts in a
 * claim that names the asked thing, or that names nothing else (as "its tuition is 12,000 dollars" after a
 * refusal does), so "CPSC 999 isn't a course, but CPSC 110 meets in ICCS 236" passes and "CPSC 999 meets in
 * ICCS 236" fails. Without an anchor every claim counts.
 */
export function isNoAnswer(answer: string, wrong: RegExp[] = [], anchor?: Anchor): boolean {
  const text = normalise(stripCitations(answer));
  if (!REFUSAL.test(text)) return false;
  return !clauses(text).some((claim) => {
    if (!wrong.some((r) => r.test(claim))) return false;
    if (!anchor) return true;
    return anchor.about.some((r) => r.test(claim)) || !anchor.elsewhere.some((r) => r.test(claim));
  });
}

/** Numbers inside citation markers such as [1] or [2, 3]. */
export const citationMarkers = (answer: string) =>
  [...answer.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)].flatMap((m) => m[1].split(",").map(Number));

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
