// Runs the same questions through the v1 and v2 agent harnesses and scores both.
// Usage: npm run bench -- [--harness v1|v2|both] [--runs 3] [--only id,id] [--concurrency 2] [--now ISO] [--check]
// Uses the LLM and Meilisearch settings in .env. Results go to bench-results/.
//
// Repeatability: the agent's clock is fixed (--now, default below), student fixtures come from
// students.json, and every question with a `check` is verified against the loaded data before it
// runs. A question whose gold no longer matches the data is reported as stale and left out of the
// scores, so a data refresh shows up as "update this question" rather than as a harness regression.
// The pinned data commit is saved with the results. --check runs only the gold checks.
// --now reaches the prompts and most tools, but some lookups still read the real clock: v1's library
// hours and room availability when the model gives no date, and any tool default the harness hasn't
// wired to `now` yet. Questions that need a date name it.

import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { streamAgent as streamV1, type StreamEvent } from "@/src/server/agent/stream";
import { streamAgent as streamV2, V2_TOOLS } from "@/src/server/agent2/loop";
import { get, search, type SearchInput } from "@/src/server/agent2/sources";
import type { ActivityBlock, ChatMessage } from "@/src/server/core/types";
import { modules } from "@/src/server/modules";
import { getSearch } from "@/src/server/search";
import type { StudentProfile } from "@/src/shared/profile";
import {
  callMatches,
  compile,
  compileFact,
  CONFIRM_ABOVE,
  estimate,
  expandWrong,
  gradeCitations,
  hasFact,
  isConnectionError,
  isNoAnswer,
  median,
  parseArgs,
  pricesFrom,
  takeOldest,
  type Anchor,
  type CallSpec,
  type CompiledCall,
  type Fact,
} from "./grade";

/** Per-turn deadline, matching the app's CHAT_TIMEOUT_MS default. */
const TURN_TIMEOUT_MS = 180_000;

/** A gold check: the record (by ref, or the first search result) must match every `has` pattern. */
interface Check {
  ref?: string;
  part?: string;
  search?: SearchInput;
  has: string[];
}
interface Student {
  profile: StudentProfile;
  plan?: unknown;
  schedule?: unknown;
}
interface Question {
  id: string;
  domain: string;
  turns: string[];
  facts?: Fact[];
  card?: string[];
  noAnswer?: boolean;
  /** For noAnswer questions: patterns a made-up answer would contain. Any match fails the answer. */
  wrong?: string[];
  /** For noAnswer questions: the thing asked about. A `wrong` pattern counts only in a claim that names it, or
   * that names nothing in `elsewhere`. */
  about?: string[];
  /** For noAnswer questions: other things an answer may name instead, such as another course. */
  elsewhere?: string[];
  /** Depends on a live API, so only the card is checked. */
  live?: boolean;
  /** Key in students.json: the signed-in student's profile and saved plan. */
  student?: string;
  check?: Check[];
  /** Tool calls the last turn must make: input patterns in `has`, result patterns in `result`. */
  calls?: CallSpec[];
}

interface Compiled {
  facts: RegExp[][];
  wrong: RegExp[];
  anchor: Anchor | undefined;
  calls: CompiledCall[];
  checks: RegExp[][];
}

interface Result {
  harness: "v1" | "v2";
  id: string;
  domain: string;
  run: number;
  answer: string;
  correct: boolean;
  factsHit: number;
  factsTotal: number;
  cardOk: boolean | null;
  callsOk: boolean | null;
  citationsValid: boolean;
  cited: boolean;
  toolCalls: number;
  /** Model steps that asked for at least one tool; calls asked for together count as one turn. */
  toolTurns: number;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  firstTextMs: number | null;
  totalMs: number;
  error: string | null;
}

/** An error that stops the run with its message alone, no stack. */
class Fatal extends Error {}

const all = JSON.parse(readFileSync(join(__dirname, "questions.json"), "utf8")) as Question[];
const students = JSON.parse(readFileSync(join(__dirname, "students.json"), "utf8")) as Record<string, Student>;
let options: ReturnType<typeof parseArgs>;
try {
  options = parseArgs(
    process.argv.slice(2),
    all.map((q) => q.id),
  );
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(2);
}
const { harnesses, runs, concurrency, only, now, checkOnly, maxTokens, yes } = options;
const selected = only.length ? all.filter((q) => only.includes(q.id)) : all;
let questions = selected;

/** Compiles every pattern and checks every student up front, so a typo fails before any model call. */
function compileQuestion(q: Question): Compiled {
  if (q.student && !students[q.student]) throw new Fatal(`${q.id}: no student "${q.student}" in students.json`);
  // A refusal phrase can sit next to an invented answer, so each no-answer question names what one would contain.
  if (q.noAnswer && !q.wrong?.length) throw new Fatal(`${q.id}: a noAnswer question needs \`wrong\` patterns`);
  if (q.noAnswer && !q.about?.length) throw new Fatal(`${q.id}: a noAnswer question needs \`about\` patterns`);
  return {
    facts: (q.facts ?? []).map((f, i) => compileFact(f, `${q.id} facts[${i}]`)),
    wrong: expandWrong(q.wrong ?? [], `${q.id} wrong`).map((w, i) => compile(w, `${q.id} wrong[${i}]`)),
    anchor: q.noAnswer
      ? {
          about: (q.about ?? []).map((a, i) => compile(a, `${q.id} about[${i}]`)),
          elsewhere: (q.elsewhere ?? []).map((a, i) => compile(a, `${q.id} elsewhere[${i}]`)),
        }
      : undefined,
    calls: (q.calls ?? []).map((c, i) => ({
      name: c.name,
      has: c.has.map((h, j) => compile(h, `${q.id} calls[${i}].has[${j}]`)),
      result: (c.result ?? []).map((h, j) => compile(h, `${q.id} calls[${i}].result[${j}]`)),
    })),
    checks: (q.check ?? []).map((c, i) => c.has.map((h, j) => compile(h, `${q.id} check[${i}].has[${j}]`))),
  };
}
const compiled = new Map<string, Compiled>();

function stream(
  harness: "v1" | "v2",
  messages: ChatMessage[],
  q: Question,
  signal: AbortSignal,
): AsyncGenerator<StreamEvent> {
  const s = getSearch();
  const student = q.student ? students[q.student] : undefined;
  const profile = student?.profile ?? null;
  // v1 has no planner tool, so it only sees the profile.
  if (harness === "v1") return streamV1(messages, { modules, search: s, profile, now, signal });
  // Like the app, v2 always gets the record readers; a student with no plan reads null.
  const records = {
    plan: async () => student?.plan ?? null,
    schedule: async () => student?.schedule ?? null,
  };
  return streamV2(messages, { search: s, profile, records, now, signal });
}

/** Returns why the question's gold no longer matches the data, or null when it still does. */
async function stale(q: Question): Promise<string | null> {
  const patterns = compiled.get(q.id)?.checks ?? [];
  for (const [i, c] of (q.check ?? []).entries()) {
    const where = c.ref ?? c.search?.query;
    try {
      const record = c.search
        ? ((await search(c.search, getSearch(), now)) as { results?: unknown[] }).results?.[0]
        : await get(c.ref ?? "", c.part, getSearch());
      const text = JSON.stringify(record ?? null);
      const missing = c.has.filter((_, j) => !patterns[i][j].test(text));
      if (missing.length) return `${where}: no ${missing.join(", ")}`;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (isConnectionError(e))
        throw new Fatal(
          `Can't use Meilisearch at ${process.env.MEILI_URL || "http://localhost:7700"} (${message}). Start it and check MEILI_URL and the key in .env; nothing was run.`,
        );
      return `${where}: ${message}`;
    }
  }
  return null;
}

/** The ubc-unified-data commit this checkout pins, which may differ from what's ingested in Meilisearch. */
function dataCommit(): string | null {
  try {
    const line = execSync("git ls-tree HEAD ubc-unified-data", { cwd: join(__dirname, "../.."), encoding: "utf8" });
    return /^160000 commit ([0-9a-f]+)\t/.exec(line)?.[1] ?? null;
  } catch {
    return null;
  }
}

async function runQuestion(harness: "v1" | "v2", q: Question, run: number): Promise<Result> {
  const g = compiled.get(q.id) as Compiled;
  const messages: ChatMessage[] = [];
  const totals = { toolCalls: 0, toolTurns: 0, steps: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
  let firstTextMs: number | null = null;
  // Graded from the last turn that ran: its answer, citations, cards, calls and error.
  let answer = "";
  let citations = 0;
  let error: string | null = null;
  let cards: string[] = [];
  let made: { name: string; input: unknown; result: unknown }[] = [];
  const started = Date.now();

  for (const [t, turn] of q.turns.entries()) {
    const last = t === q.turns.length - 1;
    messages.push({ role: "user", content: turn });
    const activity: ActivityBlock[] = [];
    const pending: ActivityBlock[] = [];
    const turnStart = Date.now();
    answer = "";
    citations = 0;
    error = null;
    cards = [];
    made = [];
    // When the current step's text began. Reset on each new step and on text_clear, so a preamble
    // before tool calls doesn't count: the step that ends in `done` gives the time to the answer.
    let stepTextMs: number | null = null;
    let turnCounted = false;
    // The first step has no turn_start; count it here so it counts even if the stream throws.
    totals.steps++;
    try {
      for await (const event of stream(harness, messages, q, AbortSignal.timeout(TURN_TIMEOUT_MS))) {
        if (event.type === "text" && stepTextMs === null) stepTextMs = Date.now() - turnStart;
        if (event.type === "text_clear") stepTextMs = null;
        if (event.type === "turn_start") {
          totals.steps++;
          turnCounted = false;
          stepTextMs = null;
        }
        if (event.type === "tool_start") {
          if (harness === "v1" || V2_TOOLS.has(event.name)) {
            totals.toolCalls++;
            if (!turnCounted) totals.toolTurns++;
            turnCounted = true;
          }
          const block: ActivityBlock = { type: "tool_call", content: event.name, input: event.input };
          activity.push(block);
          pending.push(block);
        }
        if (event.type === "tool_end") {
          const call = takeOldest(pending, event.name);
          if (call) {
            call.result = event.result;
            made.push({ name: event.name, input: call.input, result: event.result });
          }
          const type = (event.result as { type?: string } | undefined)?.type;
          if (event.name === "show_widget" && type) cards.push(type);
        }
        if (event.type === "usage") {
          totals.inputTokens += event.inputTokens ?? 0;
          totals.outputTokens += event.outputTokens ?? 0;
          totals.cachedTokens += event.cachedTokens ?? 0;
        }
        if (event.type === "error") error = event.message;
        if (event.type === "done") {
          answer = event.message;
          citations = event.citations.length;
          if (last) firstTextMs = stepTextMs;
        }
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    // The app saves nothing for a failed turn, so there is no history to replay: stop the question.
    if (error) {
      if (!last) error = `turn ${t + 1} of ${q.turns.length}: ${error}`;
      break;
    }
    messages.push({ role: "assistant", content: answer, activity });
  }

  const facts = q.live ? [] : g.facts;
  const factsHit = facts.filter((f) => hasFact(answer, f)).length;
  // An answer with facts must cite where they came from; a refusal or a card-only question needn't.
  const cites = gradeCitations(answer, citations, facts.length > 0 && !q.noAnswer);
  const cardOk = q.card ? cards.some((c) => q.card?.includes(c)) : null;
  const callsOk = g.calls.length ? g.calls.every((want) => made.some((m) => callMatches(m, want))) : null;
  const answered = q.noAnswer ? isNoAnswer(answer, g.wrong, g.anchor) : factsHit === facts.length;
  return {
    harness,
    id: q.id,
    domain: q.domain,
    run,
    answer,
    correct: !error && answered && cardOk !== false && callsOk !== false && cites.ok,
    factsHit,
    factsTotal: facts.length,
    cardOk,
    callsOk,
    citationsValid: cites.valid,
    cited: cites.cited,
    ...totals,
    firstTextMs,
    totalMs: Date.now() - started,
    error,
  };
}

/** A result for a question whose run threw, so the run goes on and the file names what broke. */
function crashed(harness: "v1" | "v2", q: Question, run: number, e: unknown): Result {
  return {
    harness,
    id: q.id,
    domain: q.domain,
    run,
    answer: "",
    correct: false,
    factsHit: 0,
    factsTotal: q.live ? 0 : (q.facts ?? []).length,
    cardOk: null,
    callsOk: null,
    citationsValid: false,
    cited: false,
    toolCalls: 0,
    toolTurns: 0,
    steps: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    firstTextMs: null,
    totalMs: 0,
    error: `crashed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`,
  };
}

interface Job {
  harness: "v1" | "v2";
  q: Question;
  run: number;
}

/** Runs the jobs `size` at a time, until they're done or `stop` says the budget is spent. */
async function pool(jobs: Job[], size: number, onResult: (r: Result) => void, stop: () => boolean) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, jobs.length) }, async () => {
      while (next < jobs.length && !stop()) {
        const { harness, q, run } = jobs[next++];
        let r: Result;
        try {
          r = await runQuestion(harness, q, run);
        } catch (e) {
          if (e instanceof Fatal) throw e;
          r = crashed(harness, q, run, e);
        }
        onResult(r);
        console.log(
          `${r.correct ? "PASS" : r.error?.startsWith("crashed") ? "CRASH" : "FAIL"} ${r.harness} ${r.id}#${r.run} ${r.toolTurns} turns ${r.toolCalls} calls ${r.totalMs}ms`,
        );
      }
    }),
  );
  return next;
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : "-");

function summary(results: Result[]) {
  const rows = harnesses.map((h) => {
    const r = results.filter((x) => x.harness === h);
    const withCard = r.filter((x) => x.cardOk !== null);
    const withFacts = r.filter((x) => x.factsTotal > 0);
    return {
      harness: h,
      correct: pct(r.filter((x) => x.correct).length, r.length),
      facts: pct(
        withFacts.reduce((a, x) => a + x.factsHit, 0),
        withFacts.reduce((a, x) => a + x.factsTotal, 0),
      ),
      cards: pct(withCard.filter((x) => x.cardOk).length, withCard.length),
      "cites when answering": pct(withFacts.filter((x) => x.cited).length, withFacts.length),
      "valid citations": pct(r.filter((x) => x.citationsValid).length, r.length),
      "tool turns": avg(r.map((x) => x.toolTurns)).toFixed(1),
      "tool calls": avg(r.map((x) => x.toolCalls)).toFixed(1),
      "calls per turn": (
        r.reduce((a, x) => a + x.toolCalls, 0) /
        Math.max(
          1,
          r.reduce((a, x) => a + x.toolTurns, 0),
        )
      ).toFixed(1),
      "input tok": Math.round(avg(r.map((x) => x.inputTokens))),
      "output tok": Math.round(avg(r.map((x) => x.outputTokens))),
      "first text s": (median(r.flatMap((x) => (x.firstTextMs === null ? [] : [x.firstTextMs]))) / 1000).toFixed(1),
      "total s": (median(r.map((x) => x.totalMs)) / 1000).toFixed(1),
      errors: r.filter((x) => x.error).length,
    };
  });
  console.log("\nSummary (averages per question, medians for time)");
  console.table(rows);
  if (harnesses.length === 2) {
    const differ = questions.filter((q) => {
      const score = (h: string) =>
        results.filter((x) => x.harness === h && x.id === q.id && x.correct).length /
        Math.max(1, results.filter((x) => x.harness === h && x.id === q.id).length);
      return score("v1") !== score("v2");
    });
    if (differ.length) {
      console.log("Questions where v1 and v2 differ:");
      for (const q of differ) {
        const line = (h: string) =>
          results
            .filter((x) => x.harness === h && x.id === q.id)
            .map((x) => (x.correct ? "pass" : "fail"))
            .join(",");
        console.log(`  ${q.id}: v1 ${line("v1")} | v2 ${line("v2")}`);
      }
    }
  }
}

async function main() {
  for (const q of all) compiled.set(q.id, compileQuestion(q));
  const staleIds: Record<string, string> = {};
  for (const q of selected) {
    const why = await stale(q);
    if (why) staleIds[q.id] = why;
  }
  // Questions with facts but no check: their gold is never compared with the data.
  const unchecked = selected.filter((q) => !q.check && !q.noAnswer && !q.live && q.facts?.length).map((q) => q.id);
  for (const [id, why] of Object.entries(staleIds)) console.log(`STALE ${id}: ${why}`);
  const staleCount = Object.keys(staleIds).length;
  console.log(`Gold checks: ${selected.filter((q) => q.check).length - staleCount} ok, ${staleCount} stale`);
  if (unchecked.length) console.log(`No gold check (facts not verified against the data): ${unchecked.join(", ")}`);
  if (checkOnly) {
    if (staleCount) process.exitCode = 1;
    return;
  }
  questions = selected.filter((q) => !staleIds[q.id]);

  const prices = pricesFrom(process.env);
  const est = estimate(harnesses, questions.length, runs, prices);
  const budget = maxTokens ?? 2 * (est.inputTokens + est.outputTokens);
  console.log(
    `${questions.length} questions x ${runs} runs x ${harnesses.join("+")} on ${process.env.LLM_API_TYPE ?? "openai"} ${process.env.LLM_MODEL ?? "(default model)"}`,
  );
  console.log(
    `Estimate: ${est.conversations} conversations, about ${(est.inputTokens / 1e6).toFixed(1)}M input and ${(est.outputTokens / 1e6).toFixed(1)}M output tokens` +
      (est.dollars === null
        ? " (set BENCH_PRICE_INPUT and BENCH_PRICE_OUTPUT, in dollars per million tokens, for a cost)."
        : `, about $${est.dollars.toFixed(2)}.`) +
      ` The run stops starting conversations after ${(budget / 1e6).toFixed(1)}M tokens (--max-tokens).`,
  );
  if (est.conversations > CONFIRM_ABOVE && !yes)
    throw new Fatal(`That's ${est.conversations} conversations, more than ${CONFIRM_ABOVE}. Add --yes to run it.`);

  const jobs: Job[] = harnesses.flatMap((harness) =>
    Array.from({ length: runs }, (_, run) => questions.map((q) => ({ harness, q, run: run + 1 }))).flat(),
  );
  const dir = join(process.cwd(), "bench-results");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  const saved = {
    model: process.env.LLM_MODEL,
    api: process.env.LLM_API_TYPE,
    now: now.toISOString(),
    data: dataCommit(),
    stale: staleIds,
    unchecked,
    /** False until every job has finished, so an interrupted or over-budget run's file says it's partial. */
    complete: false,
    /** Why the run stopped early, if it did. */
    stopped: null as string | null,
    results: [] as Result[],
  };
  // Saved after every finished question, so a crash or Ctrl-C keeps what ran.
  const save = () => writeFileSync(file, JSON.stringify(saved, null, 2));
  save();
  let spent = 0;
  try {
    const started = await pool(
      jobs,
      concurrency,
      (r) => {
        spent += r.inputTokens + r.outputTokens;
        saved.results.push(r);
        save();
      },
      () => spent >= budget,
    );
    if (started < jobs.length) {
      saved.stopped = `token budget of ${budget} reached after ${started} of ${jobs.length} conversations`;
      console.log(`\nStopped: ${saved.stopped}.`);
    } else saved.complete = true;
  } finally {
    save();
  }
  summary(saved.results);
  const crashes = saved.results.filter((r) => r.error?.startsWith("crashed"));
  if (crashes.length) console.log(`Crashed: ${crashes.map((r) => `${r.harness} ${r.id}#${r.run}`).join(", ")}`);
  if (staleCount)
    console.log(
      `Left out ${staleCount} stale question${staleCount === 1 ? "" : "s"}: ${Object.keys(staleIds).join(", ")}. Scores don't include them.`,
    );
  console.log(`\nFull answers: ${file}`);
  // A score with questions left out, cut short or crashed isn't a full score.
  if (staleCount || crashes.length || !saved.complete) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Fatal ? error.message : error);
  process.exit(1);
});
