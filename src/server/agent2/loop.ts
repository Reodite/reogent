// A plain tool loop: call the model, run every tool it asks for in parallel, repeat
// until it answers or reaches the step ceiling. The host chat deadline also ends long turns.

import type { StreamEvent } from "@/src/server/agent/stream";
import type { ChatMessage, ContentBlock, ConverseMessage, SearchClient, ToolCall } from "@/src/server/core/types";
import { converseStream } from "@/src/server/llm";
import type { StudentProfile } from "@/src/shared/profile";
import { CLEARED_TOOL_RESULT, isClearedToolResult } from "@/src/shared/user-data-schemas";
import { contextNote, systemPrompt, type RecordState } from "./prompt";
import { CitationMap, CitationStream, recordsIn } from "./refs";
import { EDIT_PLAN_SPEC, executeTool, TOOL_SPECS, type Student, type ToolOutcome } from "./tools";
import type { StudentRecords } from "./user";

/** Limits runaway tool loops; normal turns use far fewer steps. */
const MAX_STEPS = 10;
/** Tool results kept verbatim, newest first, before older ones are cleared. Applies to
 * replayed history and, before each model call, to the whole conversation. */
const RESULT_CHARS = 80_000;
/** Text of replayed history (questions, answers and tool inputs; results have their own
 * budget above) before whole oldest exchanges are left out. */
export const HISTORY_CHARS = 120_000;
/** Exchanges left out at a time once history is over budget, so the replayed prefix, and
 * the provider's prompt cache with it, stays the same for several turns. */
const HISTORY_STEP = 4;
/** Opens replayed history when older exchanges were left out. */
export const HISTORY_CUT_NOTE = "[Earlier messages in this chat were left out to save space.]";
const TOOL_TIMEOUT_MS = 30_000;
const CLEARED = CLEARED_TOOL_RESULT;
const SHOWABLE_REF = /^[cgbpzsektr]:/;
const NOT_SHOWABLE_REF = /^p:hours\//;
const TOOL_TURN_NOTES = [
  'Batch all needed get and show calls together next: call get only when these results lack a fact or to read a promising page in pages, and call show once for every structured ref you mention; never send get and show in separate turns. If these results already answer, call show once now for mentioned structured refs and then answer; if no card is needed, answer now. Make another search only if a required fact is missing and these results found a relevant record, or if a result has an error or missing-match note that a corrected query can fix, and never repeat a query with another type. If these results do not answer the question and related pages do not answer it, say "I don\'t know" and show no record that does not answer it; otherwise answer with citations after required cards are shown.',
  'If these results support the answer, call show once for any structured refs you mention not yet shown, then answer with citations, including for facts from earlier answers. Do not repeat a tool call. Do not show a ref already shown; if all mentioned refs are shown, answer now. Make another lookup only if a required fact is still missing and these results found a relevant record, or if a result has an error or missing-match note that a corrected query can fix, and batch all needed get and show calls together next; if these results do not answer the question, say "I don\'t know" and show no record that does not answer it.',
] as const;
const BATCH_TAIL =
  '; never call get just to pair it with show, and never send get and show in separate turns. If no lookup is needed, call show once now for mentioned refs and answer, or answer now if no card is needed. Make another search only if a required fact is missing and these results found a relevant record, or if a result has an error or missing-match note that a corrected query can fix, and never repeat a query with another type. If these results do not answer the question and related pages do not answer it, say "I don\'t know" and show no record that does not answer it; otherwise answer with citations after required cards are shown.';
function batchNote(refs: readonly string[]): string {
  if (!refs.length) return TOOL_TURN_NOTES[0];
  const shown = refs.slice(0, 12).join(", ") + (refs.length > 12 ? `, and ${refs.length - 12} more` : "");
  return `Batch all needed get and show calls together next: call get only when these results lack a fact or for promising pages in pages, and in that same turn call show for every structured ref you mention, including these returned refs: ${shown}${BATCH_TAIL}`;
}
const SHOWN_TURN_NOTE =
  'Cards were shown for the structured refs in this turn. Answer now with citations, including for facts from earlier answers, and do not call show again for those refs. Make another lookup only if a required fact is still missing and these results found a relevant record; if these results do not answer the question and related pages do not answer it, say "I don\'t know".';

/** Citation numbers like "[1]" or "[2, 3]" in a stored answer. */
const NUMBERED_CITATION = /[ \t]*\[\d+(?:\s*,\s*\d+)*\]/g;

export const V2_TOOLS = new Set([...TOOL_SPECS, EDIT_PLAN_SPEC].map((t) => t.name));

interface Deps {
  search: SearchClient;
  profile?: StudentProfile | null;
  /** The signed-in student's saved plan and timetable. */
  records?: StudentRecords;
  signal?: AbortSignal;
  now?: Date;
}

/** The stored tool calls of an answer that are replayed to the model. */
const replayedCalls = (m: ChatMessage) =>
  (m.activity ?? []).filter((a) => a.type === "tool_call" && V2_TOOLS.has(a.content));

/** Where replayed history starts. Once its text passes HISTORY_CHARS, whole oldest exchanges
 * are left out, so tool calls stay paired with their results; the newest question and the
 * exchange before it always stay. The cut moves HISTORY_STEP exchanges at a time and only
 * depends on the history itself, so consecutive turns usually replay the same prefix. */
function historyStart(messages: ChatMessage[]): number {
  const starts = messages.flatMap((m, i) => (i === 0 || m.role === "user" ? [i] : []));
  if (starts.length <= 2) return 0;
  const size = (m: ChatMessage) =>
    m.content.length +
    (m.role === "assistant" ? replayedCalls(m).reduce((n, c) => n + JSON.stringify(c.input ?? {}).length, 0) : 0);
  const sizes = starts.map((start, k) =>
    messages.slice(start, starts[k + 1] ?? messages.length).reduce((n, m) => n + size(m), 0),
  );
  let total = sizes.reduce((n, s) => n + s, 0);
  let cut = 0;
  while (cut < starts.length - 2 && total > HISTORY_CHARS) total -= sizes[cut++];
  if (cut === 0) return 0;
  return starts[Math.min(Math.ceil(cut / HISTORY_STEP) * HISTORY_STEP, starts.length - 2)];
}

/** Rebuilds earlier turns, replaying their v2 tool calls so refs stay readable. The note
 * goes after the newest question, as its own last block, so every earlier block is sent
 * the same way next turn and the provider's prompt cache still matches it. */
export function toConverse(messages: ChatMessage[], note: string, citations: CitationMap): ConverseMessage[] {
  const out: ConverseMessage[] = [];
  let budget = RESULT_CHARS;
  const lastUser = messages.findLastIndex((m) => m.role === "user");
  const start = historyStart(messages);
  // Walk newest to oldest so the newest results keep their text.
  for (let i = messages.length - 1; i >= start; i--) {
    const m = messages[i];
    if (m.role === "user") {
      const content: ContentBlock[] = [{ text: m.content }];
      if (i === lastUser) content.push({ text: note });
      if (i === start && start > 0) content.unshift({ text: HISTORY_CUT_NOTE });
      out.unshift({ role: "user", content });
      continue;
    }
    const calls = replayedCalls(m);
    const turn: ConverseMessage[] = [];
    if (calls.length) {
      const uses: ContentBlock[] = [];
      const results: ContentBlock[] = [];
      calls.forEach((call, j) => {
        // Ids come from positions, so a turn replays with the same ids every time.
        const toolUseId = `h${i}_${j}`;
        // A result cleared when it was stored replays as the same marker trimResults uses.
        const cleared = isClearedToolResult(call.result);
        const text = cleared ? "" : JSON.stringify(call.result ?? {});
        const keep = !cleared && budget - text.length >= 0;
        budget -= text.length;
        if (keep) citations.learn(call.result, call.content);
        uses.push({ toolUse: { toolUseId, name: call.content, input: call.input ?? {} } });
        results.push({
          toolResult: {
            toolUseId,
            name: call.content,
            content: [{ json: keep ? call.result : CLEARED }],
          },
        });
      });
      turn.push({ role: "assistant", content: uses }, { role: "user", content: results });
    }
    // Stored answers carry this turn's citation numbers, which mean other sources now.
    const answer = m.content.replace(NUMBERED_CITATION, "").trim();
    turn.push({ role: "assistant", content: [{ text: answer || "(no answer)" }] });
    out.unshift(...turn);
  }
  return merge(out);
}

/** Joins consecutive same-role messages, which some providers reject. */
function merge(messages: ConverseMessage[]): ConverseMessage[] {
  const out: ConverseMessage[] = [];
  for (const m of messages) {
    const last = out[out.length - 1];
    if (last && last.role === m.role) last.content.push(...m.content);
    else out.push({ role: m.role, content: [...m.content] });
  }
  return out;
}

/** Clears the oldest tool results once the conversation holds more than the budget, down
 * to half of it so later steps keep a stable (cacheable) prefix. The newest message's
 * results always stay. */
function trimResults(convo: ConverseMessage[]) {
  const blocks = convo.flatMap((m, i) =>
    i === convo.length - 1 ? [] : m.content.filter((b) => b.toolResult && b.toolResult.content[0]?.json !== CLEARED),
  );
  const size = (b: ContentBlock) => JSON.stringify(b.toolResult?.content).length;
  const latest = convo.at(-1)?.content.filter((b) => b.toolResult) ?? [];
  let total = [...blocks, ...latest].reduce((sum, b) => sum + size(b), 0);
  if (total <= RESULT_CHARS) return;
  for (const block of blocks) {
    if (total <= RESULT_CHARS / 2 || !block.toolResult) break;
    total -= size(block);
    block.toolResult.content = [{ json: CLEARED }];
    total += size(block);
  }
}

/** Settles with the promise, or rejects as soon as the signal aborts. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  let onAbort: (() => void) | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }),
  ]).finally(() => {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  });
}

/** Runs one tool call under a signal of its own, aborted when the call times out or the turn
 * ends, so the searches a timeout gave up on stop too instead of running on unseen. */
function runTool(
  use: { name: string; input: Record<string, unknown> },
  search: SearchClient,
  student: Student,
  signal: AbortSignal | undefined,
): Promise<ToolOutcome> {
  const call = new AbortController();
  const onAbort = () => call.abort(signal?.reason);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    executeTool(use.name, use.input, search, student, call.signal),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`${use.name} timed out. Try again or narrow it.`);
        call.abort(error);
        reject(error);
      }, TOOL_TIMEOUT_MS);
    }),
  ]).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  });
}

type Loader = NonNullable<StudentRecords["plan"]>;

/** Reads the student's saved records once, so the prompt, the tools offered and every tool
 * call this turn see the same thing. Each comes back wrapped as a loader again, handing out
 * copies so a tool can't change what the next one reads. A record that fails to load keeps
 * its loader, for get to try again and report the error. */
async function loadRecords(
  records: StudentRecords,
  signal: AbortSignal | undefined,
): Promise<{ records: StudentRecords; state: { plan: RecordState; schedule: RecordState } }> {
  const load = async (name: string, loader: Loader | undefined): Promise<[Loader | undefined, RecordState]> => {
    if (!loader) return [undefined, false];
    try {
      const value = await loader();
      if (value == null) return [async () => null, "none"];
      const copy = () => {
        try {
          return structuredClone(value);
        } catch {
          return value;
        }
      };
      return [async () => copy(), "saved"];
    } catch (error) {
      console.warn(`student ${name} load failed`, error instanceof Error ? error.message : error);
      return [loader, true];
    }
  };
  const [[plan, planState], [schedule, scheduleState]] = await abortable(
    Promise.all([load("plan", records.plan), load("schedule", records.schedule)]),
    signal,
  );
  return {
    records: { ...(plan ? { plan } : {}), ...(schedule ? { schedule } : {}) },
    state: { plan: planState, schedule: scheduleState },
  };
}

export const WAITING_FOR_ALLOW_MESSAGE =
  "Press Allow to apply these changes to your plan, or Don't allow to skip them.";

function isWaitingForAllow(result: unknown): boolean {
  return !!result && typeof result === "object" && (result as { status?: unknown }).status === "waiting_for_allow";
}

export async function* streamAgent(messages: ChatMessage[], deps: Deps): AsyncGenerator<StreamEvent> {
  const { search, signal } = deps;
  const citations = new CitationMap();
  const { records, state } = await loadRecords(deps.records ?? {}, signal);
  const system = systemPrompt(deps.profile ?? null, state);
  const convo = toConverse(messages, contextNote(deps.now ?? new Date()), citations);
  // A signed-in student without a saved plan can still have edit_plan start one.
  const toolSpecs = records.plan ? [...TOOL_SPECS, EDIT_PLAN_SPEC] : TOOL_SPECS;
  const student = { records, studyYear: deps.profile?.year, now: deps.now, profile: deps.profile ?? null };
  const toolCalls: ToolCall[] = [];
  let cited = 0;

  for (let step = 0; step < MAX_STEPS; step++) {
    signal?.throwIfAborted();
    if (step > 0) yield { type: "turn_start" };

    // Numbers given to a preamble's citations are taken back when the preamble is cleared.
    const mark = citations.mark();
    trimResults(convo);
    const stream = new CitationStream(citations);
    const uses: NonNullable<ContentBlock["toolUse"]>[] = [];
    let text = "";
    for await (const event of converseStream({
      messages: convo,
      system,
      cacheSystem: true,
      toolSpecs,
      signal,
    })) {
      if (event.type === "thinking") yield { type: "thinking", delta: event.delta };
      else if (event.type === "text") {
        text += event.delta;
        const out = stream.push(event.delta);
        if (out) yield { type: "text", delta: out };
      } else if (event.type === "tool_use") {
        uses.push({
          toolUseId: event.toolUseId,
          name: event.name,
          input: event.input,
          thoughtSignature: event.thoughtSignature,
        });
      } else if (event.type === "usage") yield event;
    }
    const tail = stream.flush();
    if (tail) yield { type: "text", delta: tail };

    if (uses.length === 0) {
      const message = citations.rewrite(text).trim();
      if (citations.cited.length > cited) yield { type: "citations", citations: [...citations.cited] };
      yield { type: "done", message, tool_calls: toolCalls, citations: [...citations.cited] };
      return;
    }

    // Text before a tool call is a preamble; the answer is the last step's text.
    if (text) yield { type: "text_clear" };
    citations.rollback(mark);
    convo.push({
      role: "assistant",
      content: [...(text ? [{ text }] : []), ...uses.map((toolUse) => ({ toolUse }))],
    });

    signal?.throwIfAborted();
    for (const use of uses) yield { type: "tool_start", name: use.name, input: use.input };
    // Racing the signal lets a cancel or the deadline end the turn without waiting for tools.
    const outcomes = await abortable(
      Promise.all(
        uses.map((use) =>
          runTool(use, search, student, signal).catch((error: Error) => ({
            result: { error: error.message },
            error: true,
            cards: undefined,
          })),
        ),
      ),
      signal,
    );
    signal?.throwIfAborted();

    const results: ContentBlock[] = [];
    for (const [i, use] of uses.entries()) {
      const outcome = outcomes[i];
      citations.learn(outcome.result, use.name);
      toolCalls.push({ name: use.name, input: use.input, result: outcome.result } as ToolCall);
      yield { type: "tool_end", name: use.name, result: outcome.result };
      for (const card of outcome.cards ?? []) {
        yield { type: "tool_start", name: card.tool, input: card.input };
        yield { type: "tool_end", name: card.tool, result: card.result };
      }
      results.push({
        toolResult: {
          toolUseId: use.toolUseId,
          name: use.name,
          content: [{ json: outcome.result }],
          ...(outcome.error ? { status: "error" as const } : {}),
        },
      });
    }
    const shown = uses.some((use, i) => use.name === "show" && !outcomes[i].error);
    const searched = uses.some((use) => use.name === "search");
    const fetched = uses.some((use) => use.name === "get");
    const refs = [
      ...new Set(
        outcomes.flatMap((outcome) =>
          outcome.error
            ? []
            : recordsIn(outcome.result)
                .filter((record) => record.found !== false)
                .map((record) => String(record.ref))
                .filter((item) => SHOWABLE_REF.test(item) && !NOT_SHOWABLE_REF.test(item)),
        ),
      ),
    ];
    const note = shown ? SHOWN_TURN_NOTE : searched && !fetched ? batchNote(refs) : TOOL_TURN_NOTES[1];
    convo.push({
      role: "user",
      content: [...results, { text: `[${note}]` }],
    });
    if (citations.cited.length > cited) {
      cited = citations.cited.length;
      yield { type: "citations", citations: [...citations.cited] };
    }

    // A proposed plan change pauses the turn: the student's next message says whether they
    // pressed Allow, and the assistant carries on from there.
    if (outcomes.some((o) => !o.error && isWaitingForAllow(o.result))) {
      const message = citations.rewrite(text).trim() || WAITING_FOR_ALLOW_MESSAGE;
      yield { type: "text", delta: message };
      if (citations.cited.length > cited) yield { type: "citations", citations: [...citations.cited] };
      yield { type: "done", message, tool_calls: toolCalls, citations: [...citations.cited] };
      return;
    }
  }
  yield { type: "error", message: "This question needed too many lookups. Please ask a narrower question." };
}
