// Runs the same questions through the v1 and v2 agent harnesses and scores both.
// Usage: npm run bench -- [--harness v1|v2|both] [--runs 3] [--only id,id] [--concurrency 2]
// Uses the LLM and Meilisearch settings in .env. Results go to bench-results/.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { streamAgent as streamV1, type StreamEvent } from "@/src/server/agent/stream";
import { streamAgent as streamV2, V2_TOOLS } from "@/src/server/agent2/loop";
import type { ActivityBlock, ChatMessage } from "@/src/server/core/types";
import { modules } from "@/src/server/modules";
import { getSearch } from "@/src/server/search";

type Fact = string | string[];
interface Question {
  id: string;
  domain: string;
  turns: string[];
  facts?: Fact[];
  card?: string[];
  noAnswer?: boolean;
  /** Depends on a live API, so only the card is checked. */
  live?: boolean;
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
  citationsValid: boolean;
  cited: boolean;
  toolCalls: number;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  firstTextMs: number | null;
  totalMs: number;
  error: string | null;
}

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const harnesses = (flag("harness", "both") === "both" ? ["v1", "v2"] : [flag("harness", "v2")]) as ("v1" | "v2")[];
const runs = Number(flag("runs", "1"));
const concurrency = Number(flag("concurrency", "2"));
const only = flag("only", "").split(",").filter(Boolean);
const now = new Date(flag("now", new Date().toISOString()));

const all = JSON.parse(readFileSync(join(__dirname, "questions.json"), "utf8")) as Question[];
const questions = only.length ? all.filter((q) => only.includes(q.id)) : all;

const NO_ANSWER =
  /(couldn'?t|could not|can'?t|cannot|wasn'?t able|unable to|don'?t have|do not have|no (information|results?|record|data|details)|not (find|found|available|listed|able|sure)|isn'?t (listed|available)|doesn'?t (exist|appear))/i;

const matches = (text: string, fact: Fact) =>
  (Array.isArray(fact) ? fact : [fact]).some((f) => new RegExp(f, "i").test(text));

function stream(harness: "v1" | "v2", messages: ChatMessage[]): AsyncGenerator<StreamEvent> {
  const search = getSearch();
  return harness === "v1" ? streamV1(messages, { modules, search }) : streamV2(messages, { search, now });
}

async function runQuestion(harness: "v1" | "v2", q: Question, run: number): Promise<Result> {
  const messages: ChatMessage[] = [];
  const totals = { toolCalls: 0, steps: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
  let firstTextMs: number | null = null;
  let answer = "";
  let citations = 0;
  let error: string | null = null;
  const cards: string[] = [];
  const started = Date.now();

  for (const turn of q.turns) {
    messages.push({ role: "user", content: turn });
    const activity: ActivityBlock[] = [];
    const turnStart = Date.now();
    answer = "";
    try {
      for await (const event of stream(harness, messages)) {
        if (event.type === "text" && firstTextMs === null && turn === q.turns.at(-1))
          firstTextMs = Date.now() - turnStart;
        if (event.type === "turn_start") totals.steps++;
        if (event.type === "tool_start") {
          if (harness === "v1" || V2_TOOLS.has(event.name)) totals.toolCalls++;
          activity.push({ type: "tool_call", content: event.name, input: event.input });
        }
        if (event.type === "tool_end") {
          const call = activity.findLast((a) => a.content === event.name && a.result === undefined);
          if (call) call.result = event.result;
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
        }
      }
      totals.steps++;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    messages.push({ role: "assistant", content: answer, activity });
  }

  const facts = q.live ? [] : (q.facts ?? []);
  const factsHit = facts.filter((f) => matches(answer, f)).length;
  const markers = [...answer.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)].flatMap((m) => m[1].split(",").map(Number));
  const citationsValid = markers.every((n) => n >= 1 && n <= citations);
  const cardOk = q.card ? cards.some((c) => q.card?.includes(c)) : null;
  const answered = q.noAnswer ? NO_ANSWER.test(answer) : factsHit === facts.length;
  return {
    harness,
    id: q.id,
    domain: q.domain,
    run,
    answer,
    correct: !error && answered && cardOk !== false && citationsValid,
    factsHit,
    factsTotal: facts.length,
    cardOk,
    citationsValid,
    cited: markers.length > 0,
    ...totals,
    firstTextMs,
    totalMs: Date.now() - started,
    error,
  };
}

async function pool<T>(jobs: (() => Promise<T>)[], size: number): Promise<T[]> {
  const out: T[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        out[i] = await jobs[i]();
        const r = out[i] as Result;
        console.log(`${r.correct ? "PASS" : "FAIL"} ${r.harness} ${r.id}#${r.run} ${r.toolCalls} calls ${r.totalMs}ms`);
      }
    }),
  );
  return out;
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};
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
      "tool calls": avg(r.map((x) => x.toolCalls)).toFixed(1),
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
  console.log(
    `${questions.length} questions x ${runs} runs x ${harnesses.join("+")} on ${process.env.LLM_API_TYPE ?? "openai"} ${process.env.LLM_MODEL ?? "(default model)"}`,
  );
  const jobs = harnesses.flatMap((h) =>
    Array.from({ length: runs }, (_, run) => questions.map((q) => () => runQuestion(h, q, run + 1))).flat(),
  );
  const results = await pool(jobs, concurrency);
  const dir = join(process.cwd(), "bench-results");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(
    file,
    JSON.stringify({ model: process.env.LLM_MODEL, api: process.env.LLM_API_TYPE, results }, null, 2),
  );
  summary(results);
  console.log(`\nFull answers: ${file}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
