import { expect, it, vi } from "vitest";
import type { ActivityBlock, ChatMessage, ConverseMessage, SearchClient } from "../core/types";
import type { LlmAdapter } from "../llm/types";
import { streamAgent, toConverse, WAITING_FOR_ALLOW_MESSAGE } from "./loop";
import { SYSTEM_PROMPT } from "./prompt";
import { CitationMap } from "./refs";

const llm = vi.hoisted(() => ({ converseStream: vi.fn<LlmAdapter["converseStream"]>() }));
vi.mock("../llm", () => ({ converse: vi.fn(), converseStream: llm.converseStream }));
const tools = vi.hoisted(() => ({ executeTool: vi.fn() }));
vi.mock("./tools", async (original) => ({ ...(await original<object>()), executeTool: tools.executeTool }));

const run = (content: string) =>
  Array.fromAsync(
    streamAgent([{ role: "user", content }], { search: {} as SearchClient, now: new Date("2026-12-05T23:00:00Z") }),
  );

it("runs every tool call in a step together, then answers with refs swapped for numbers", async () => {
  const started: string[] = [];
  tools.executeTool.mockImplementation(async (name: string, input: { query?: string }) => {
    started.push(name);
    if (name === "show")
      return {
        result: { shown: 1 },
        cards: [{ tool: "show_widget", input: { type: "course" }, result: { type: "course" } }],
      };
    return { result: { results: [{ ref: `c:${input.query}`, title: "Course" }] } };
  });
  llm.converseStream
    .mockImplementationOnce(async function* (req) {
      expect(req.system).toBe(SYSTEM_PROMPT);
      expect(req.messages[0].content.at(-1)?.text).toContain("December 5, 2026");
      yield { type: "text", delta: "Let me look." };
      yield { type: "tool_use", toolUseId: "a", name: "search", input: { query: "CPSC 110" } };
      yield { type: "tool_use", toolUseId: "b", name: "search", input: { query: "CPSC 121" } };
      yield { type: "stop", reason: "tool_use" };
    })
    .mockImplementationOnce(async function* () {
      yield { type: "tool_use", toolUseId: "c", name: "show", input: { refs: ["c:CPSC 121"] } };
      yield { type: "stop", reason: "tool_use" };
    })
    .mockImplementationOnce(async function* (req) {
      const results = req.messages.at(-1)?.content.map((b) => b.toolResult?.toolUseId);
      expect(results).toEqual(["c"]);
      yield { type: "text", delta: "Take CPSC 121 [c:CPSC 121] after 110 [c:CPSC" };
      yield { type: "text", delta: " 110]." };
      yield { type: "stop", reason: "end_turn" };
    });

  const events = await run("What comes after CPSC 110?");
  expect(started).toEqual(["search", "search", "show"]);
  expect(events.map((e) => e.type)).toContain("text_clear");
  expect(events.filter((e) => e.type === "tool_end").map((e) => e.name)).toEqual([
    "search",
    "search",
    "show",
    "show_widget",
  ]);
  const done = events.at(-1);
  expect(done).toMatchObject({ type: "done", message: "Take CPSC 121 [1] after 110 [2]." });
  if (done?.type === "done")
    expect(done.citations.map((c) => c.label)).toEqual(["CPSC 121 — Course", "CPSC 110 — Course"]);
  const streamed = events
    .filter((e) => e.type === "text")
    .map((e) => (e.type === "text" ? e.delta : ""))
    .join("");
  expect(streamed.endsWith("Take CPSC 121 [1] after 110 [2].")).toBe(true);
});

it("replays earlier tool results so old refs still cite, and clears the oldest past the budget", () => {
  const big = { results: [{ ref: "d:doc/1", title: "Old", text: "x".repeat(90_000) }] };
  const citations = new CitationMap();
  const convo = toConverse(
    [
      { role: "user", content: "first" },
      {
        role: "assistant",
        content: "a",
        activity: [{ type: "tool_call", content: "get", input: { ref: "d:doc/1" }, result: big }],
      },
      { role: "user", content: "second" },
      {
        role: "assistant",
        content: "b",
        activity: [
          {
            type: "tool_call",
            content: "search",
            input: { query: "x" },
            result: { results: [{ ref: "c:CPSC 110", title: "C" }] },
          },
          { type: "tool_call", content: "show_widget", input: {}, result: {} },
        ],
      },
      { role: "user", content: "third" },
    ],
    "[note]",
    citations,
  );
  expect(convo.map((m) => m.role)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
  ]);
  expect(JSON.stringify(convo[2])).toContain("Older result removed");
  expect(convo.at(-1)?.content.map((b) => b.text)).toEqual(["third", "[note]"]);
  expect([...citations.seeds.keys()]).toEqual(["c:CPSC 110"]);
});

it("passes tool errors back to the model as data instead of ending the turn", async () => {
  tools.executeTool.mockResolvedValueOnce({ result: { error: 'No part "x". Parts: intro' }, error: true });
  llm.converseStream
    .mockImplementationOnce(async function* () {
      yield { type: "tool_use", toolUseId: "a", name: "get", input: { ref: "d:doc/1", part: "x" } };
    })
    .mockImplementationOnce(async function* (req) {
      expect(req.messages.at(-1)?.content[0].toolResult?.status).toBe("error");
      yield { type: "text", delta: "I couldn't find that section." };
    });
  expect((await run("q")).at(-1)).toMatchObject({ type: "done", message: "I couldn't find that section." });
});

// Results accumulate for the whole turn; only replayed history is trimmed.
it("keeps the tool results it sends back to the model within a bounded budget", async () => {
  const sizes: number[] = [];
  llm.converseStream.mockReset();
  tools.executeTool.mockReset();
  tools.executeTool.mockImplementation(async () => ({ result: { excerpt: "x".repeat(30_000) } }));
  llm.converseStream.mockImplementation(async function* (req) {
    sizes.push(JSON.stringify(req.messages).length);
    if (sizes.length <= 12) {
      yield { type: "tool_use", toolUseId: `t${sizes.length}`, name: "get", input: { ref: "d:doc/1" } };
      return;
    }
    yield { type: "text", delta: "Long enough." };
  });

  const events = await run("q");
  expect(events.at(-1)?.type).toBe("done");
  // 12 results of 30k characters; a turn that keeps them all sends roughly 360k.
  expect(Math.max(...sizes)).toBeLessThan(200_000);
});

it("renumbers from 1 when a step's preamble with citations is cleared", async () => {
  tools.executeTool.mockReset();
  llm.converseStream.mockReset();
  tools.executeTool.mockResolvedValue({
    result: {
      results: [
        { ref: "c:CPSC 110", title: "First" },
        { ref: "c:CPSC 121", title: "Next" },
      ],
    },
  });
  llm.converseStream
    .mockImplementationOnce(async function* () {
      yield { type: "tool_use", toolUseId: "a", name: "search", input: { query: "CPSC 110" } };
    })
    .mockImplementationOnce(async function* () {
      yield { type: "text", delta: "CPSC 110 [c:CPSC 110] leads on. Let me check." };
      yield { type: "tool_use", toolUseId: "b", name: "get", input: { ref: "c:CPSC 121" } };
    })
    .mockImplementationOnce(async function* () {
      yield { type: "text", delta: "Take CPSC 121 [c:CPSC 121]." };
    });

  const events = await run("q");
  const done = events.at(-1);
  expect(done).toMatchObject({ type: "done", message: "Take CPSC 121 [1]." });
  if (done?.type === "done") expect(done.citations.map((c) => [c.index, c.label])).toEqual([[1, "CPSC 121 — Next"]]);
});

it("replays earlier answers without their old citation numbers", () => {
  const convo = toConverse(
    [
      { role: "user", content: "first" },
      { role: "assistant", content: "Take CPSC 121 [1] after 110 [2, 3].\nDone [4]" },
      { role: "user", content: "second" },
    ],
    "[note]",
    new CitationMap(),
  );
  expect(convo[1].content[0].text).toBe("Take CPSC 121 after 110.\nDone");
});

it("stops waiting for running tools as soon as the turn is aborted", async () => {
  tools.executeTool.mockReset();
  llm.converseStream.mockReset();
  const controller = new AbortController();
  let started!: () => void;
  const toolStarted = new Promise<void>((resolve) => (started = resolve));
  tools.executeTool.mockImplementation(() => {
    started();
    return new Promise(() => {});
  });
  llm.converseStream.mockImplementationOnce(async function* () {
    yield { type: "tool_use", toolUseId: "a", name: "search", input: { query: "x" } };
  });

  const pending = Array.fromAsync(
    streamAgent([{ role: "user", content: "q" }], { search: {} as SearchClient, signal: controller.signal }),
  );
  await toolStarted;
  controller.abort(new Error("client disconnected"));
  await expect(pending).rejects.toThrow("client disconnected");
});

it("ends the turn on a proposed plan change until the student answers", async () => {
  tools.executeTool.mockReset();
  llm.converseStream.mockReset();
  tools.executeTool.mockResolvedValue({
    result: { status: "waiting_for_allow", changes: ["Add CPSC 210"], edits: [] },
  });
  llm.converseStream.mockImplementationOnce(async function* () {
    yield { type: "tool_use", toolUseId: "a", name: "edit_plan", input: { changes: [] } };
  });

  const events = await run("add CPSC 210");
  expect(llm.converseStream).toHaveBeenCalledTimes(1);
  expect(events.map((e) => e.type)).toEqual(["tool_start", "tool_end", "text", "done"]);
  expect(events.at(-1)).toMatchObject({ type: "done", message: WAITING_FOR_ALLOW_MESSAGE });
  expect(events.at(-1)).toMatchObject({ tool_calls: [{ name: "edit_plan" }] });
});

it("keeps the step's own words when it pauses on a plan change", async () => {
  tools.executeTool.mockReset();
  llm.converseStream.mockReset();
  tools.executeTool.mockResolvedValue({ result: { status: "waiting_for_allow", changes: [], edits: [] } });
  llm.converseStream.mockImplementationOnce(async function* () {
    yield { type: "text", delta: "Here's the change." };
    yield { type: "tool_use", toolUseId: "a", name: "edit_plan", input: { changes: [] } };
  });

  const events = await run("add CPSC 210");
  expect(events.at(-1)).toMatchObject({ type: "done", message: "Here's the change." });
});

it("doesn't pause when the plan change was rejected", async () => {
  tools.executeTool.mockReset();
  llm.converseStream.mockReset();
  tools.executeTool.mockResolvedValue({ result: { error: "No course CPSC 999." }, error: true });
  llm.converseStream
    .mockImplementationOnce(async function* () {
      yield { type: "tool_use", toolUseId: "a", name: "edit_plan", input: { changes: [] } };
    })
    .mockImplementationOnce(async function* () {
      yield { type: "text", delta: "CPSC 999 doesn't exist." };
    });

  expect((await run("add CPSC 999")).at(-1)).toMatchObject({ type: "done", message: "CPSC 999 doesn't exist." });
});

it("replays a result cleared when it was stored as the marker the model already knows", () => {
  const convo = toConverse(
    [
      { role: "user", content: "first" },
      {
        role: "assistant",
        content: "a",
        activity: [
          {
            type: "tool_call",
            content: "search",
            input: { query: "x" },
            result: { cleared: "Older result removed to save space. Search again if needed." },
          },
        ],
      },
      { role: "user", content: "second" },
    ],
    "[note]",
    new CitationMap(),
  );
  expect(convo[2].content[0].toolResult?.content).toEqual([
    { json: { cleared: "Older result removed to save space. Search again if needed." } },
  ]);
});

// A turn's requests share the earlier turns' prefix with the next turn's, so the provider's
// prompt cache carries across turns: only the newest question's note differs.
it("sends earlier turns the same way every turn so the prompt cache carries across turns", async () => {
  tools.executeTool.mockReset();
  llm.converseStream.mockReset();
  tools.executeTool.mockImplementation(async (_name: string, input: { query?: string }) => ({
    result: { results: [{ ref: `c:${input.query}`, title: "Course" }] },
  }));
  const firstRequests: ConverseMessage[][] = [];
  let calls = 0;
  llm.converseStream.mockImplementation(async function* (req) {
    const last = req.messages.at(-1);
    if (!last?.content.some((b) => b.toolResult)) {
      firstRequests.push(structuredClone(req.messages));
      calls++;
      yield { type: "tool_use", toolUseId: `toolu_${calls}a`, name: "search", input: { query: `A${calls}` } };
      yield { type: "tool_use", toolUseId: `toolu_${calls}b`, name: "search", input: { query: `B${calls}` } };
      return;
    }
    yield { type: "text", delta: `Answer [c:A${calls}].` };
  });

  // Records the turn the way the chat route stores it.
  const turn = async (history: ChatMessage[], now: Date): Promise<ChatMessage> => {
    const activity: ActivityBlock[] = [];
    let message = "";
    for await (const event of streamAgent(history, { search: {} as SearchClient, now })) {
      if (event.type === "tool_start") activity.push({ type: "tool_call", content: event.name, input: event.input });
      if (event.type === "tool_end") {
        const call = activity.find((a) => a.content === event.name && a.result === undefined);
        if (call) call.result = event.result;
      }
      if (event.type === "done") message = event.message;
    }
    return { role: "assistant", content: message, activity };
  };

  const history: ChatMessage[] = [{ role: "user", content: "one" }];
  history.push(await turn(history, new Date("2026-12-05T20:00:00Z")), { role: "user", content: "two" });
  history.push(await turn(history, new Date("2026-12-05T21:07:00Z")), { role: "user", content: "three" });
  await turn(history, new Date("2026-12-05T22:41:00Z"));

  const [, second, third] = firstRequests;
  // Everything before the second turn's question, and the question itself, is unchanged.
  expect(third.slice(0, second.length - 1)).toEqual(second.slice(0, -1));
  expect(third[second.length - 1].content).toEqual(second.at(-1)?.content.slice(0, -1));
  const note = (request: ConverseMessage[]) => request.at(-1)?.content.at(-1)?.text;
  expect(note(second)).toMatch(/^\[It is .* in Vancouver\.\]$/);
  expect(note(third)).toMatch(/^\[It is .* in Vancouver\.\]$/);
  expect(note(third)).not.toBe(note(second));
  expect(third.at(-1)?.content[0].text).toBe("three");
});
