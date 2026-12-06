// A plain tool loop: call the model, run every tool it asks for in parallel, repeat
// until it answers. Limits live on the host (chat deadline, step ceiling), not in prompts.

import type { StreamEvent } from "@/src/server/agent/stream";
import type { ChatMessage, ContentBlock, ConverseMessage, SearchClient, ToolCall } from "@/src/server/core/types";
import { converseStream } from "@/src/server/llm";
import type { StudentProfile } from "@/src/shared/profile";
import { CLEARED_TOOL_RESULT, isClearedToolResult } from "@/src/shared/user-data-schemas";
import { contextNote, systemPrompt } from "./prompt";
import { CitationMap, CitationStream } from "./refs";
import { EDIT_PLAN_SPEC, executeTool, TOOL_SPECS } from "./tools";
import type { StudentRecords } from "./user";

/** A runaway guard far above normal use; the chat deadline usually ends a long turn first. */
const MAX_STEPS = 40;
/** Tool results kept verbatim, newest first, before older ones are cleared. Applies to
 * replayed history and, before each model call, to the whole conversation. */
const RESULT_CHARS = 80_000;
const TOOL_TIMEOUT_MS = 30_000;
const CLEARED = CLEARED_TOOL_RESULT;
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

/** Rebuilds earlier turns, replaying their v2 tool calls so refs stay readable. The note
 * goes after the newest question, as its own last block, so every earlier block is sent
 * the same way next turn and the provider's prompt cache still matches it. */
export function toConverse(messages: ChatMessage[], note: string, citations: CitationMap): ConverseMessage[] {
  const out: ConverseMessage[] = [];
  let budget = RESULT_CHARS;
  const lastUser = messages.findLastIndex((m) => m.role === "user");
  // Walk newest to oldest so the newest results keep their text.
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") {
      out.unshift({
        role: "user",
        content: i === lastUser ? [{ text: m.content }, { text: note }] : [{ text: m.content }],
      });
      continue;
    }
    const calls = (m.activity ?? []).filter((a) => a.type === "tool_call" && V2_TOOLS.has(a.content));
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

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out. Try again or narrow it.`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export const WAITING_FOR_ALLOW_MESSAGE =
  "Press Allow to apply these changes to your plan, or Don't allow to skip them.";

function isWaitingForAllow(result: unknown): boolean {
  return !!result && typeof result === "object" && (result as { status?: unknown }).status === "waiting_for_allow";
}

export async function* streamAgent(messages: ChatMessage[], deps: Deps): AsyncGenerator<StreamEvent> {
  const { search, signal } = deps;
  const citations = new CitationMap();
  const records = deps.records ?? {};
  const system = systemPrompt(deps.profile ?? null, { plan: !!records.plan, schedule: !!records.schedule });
  const convo = toConverse(messages, contextNote(deps.now ?? new Date()), citations);
  const toolSpecs = records.plan ? [...TOOL_SPECS, EDIT_PLAN_SPEC] : TOOL_SPECS;
  const student = { records, studyYear: deps.profile?.year, now: deps.now };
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

    for (const use of uses) yield { type: "tool_start", name: use.name, input: use.input };
    // Racing the signal lets a cancel or the deadline end the turn without waiting for tools.
    const outcomes = await abortable(
      Promise.all(
        uses.map((use) =>
          withTimeout(executeTool(use.name, use.input, search, student), TOOL_TIMEOUT_MS, use.name).catch(
            (error: Error) => ({
              result: { error: error.message },
              error: true,
              cards: undefined,
            }),
          ),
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
    convo.push({ role: "user", content: results });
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
