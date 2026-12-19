import { describe, expect, it, vi } from "vitest";
import type { ActivityBlock, ChatMessage, ConverseMessage, SearchClient } from "../core/types";
import type { LlmAdapter } from "../llm/types";
import { HISTORY_CHARS, HISTORY_CUT_NOTE, streamAgent, toConverse, WAITING_FOR_ALLOW_MESSAGE } from "./loop";
import { SYSTEM_PROMPT } from "./prompt";
import { CitationMap } from "./refs";
import type { Student } from "./tools";
import type { StudentRecords } from "./user";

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
    .mockImplementationOnce(async function* (req) {
      const note = req.messages.at(-1)?.content.at(-1)?.text ?? "";
      expect(note).toContain("Batch all needed get and show calls together next");
      expect(note).toContain("including these returned refs: c:CPSC 110, c:CPSC 121");
      expect(note).toContain("promising pages in pages");
      expect(note).toContain("never repeat a query with another type");
      expect(note).toContain("or if a result has an error or missing-match note that a corrected query can fix");
      expect(note).toContain(
        'If these results do not answer the question and related pages do not answer it, say "I don\'t know"',
      );
      expect(note).toContain("show no record that does not answer it");
      expect(note).not.toMatch(/Tool turn \d|Two tool turns|second tool turn/i);
      yield { type: "tool_use", toolUseId: "c", name: "show", input: { refs: ["c:CPSC 121"] } };
      yield { type: "stop", reason: "tool_use" };
    })
    .mockImplementationOnce(async function* (req) {
      const content = req.messages.at(-1)?.content ?? [];
      const results = content.flatMap((b) => (b.toolResult ? [b.toolResult.toolUseId] : []));
      expect(results).toEqual(["c"]);
      expect(content.at(-1)?.text).toContain("Cards were shown for the structured refs in this turn.");
      expect(content.at(-1)?.text).toContain("Answer now with citations, including for facts from earlier answers");
      expect(content.at(-1)?.text).toContain("do not call show again for those refs");
      expect(content.at(-1)?.text).not.toMatch(/Tool turn \d|Two tool turns|second tool turn/i);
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

it("keeps plain show refs as normal cards after a part get", async () => {
  tools.executeTool.mockReset();
  llm.converseStream.mockReset();
  const calls: { name: string; input: unknown }[] = [];
  tools.executeTool.mockImplementation(async (name: string, input: Record<string, unknown>) => {
    calls.push({ name, input });
    return { result: name === "show" ? { shown: 2 } : { ref: "c:CPSC 110", part: "prereqs" } };
  });
  llm.converseStream
    .mockImplementationOnce(async function* () {
      yield { type: "tool_use", toolUseId: "a", name: "get", input: { ref: "c:CPSC 110", part: "prereqs" } };
      yield { type: "tool_use", toolUseId: "b", name: "show", input: { refs: ["c:CPSC 110", "c:CPSC 121"] } };
      yield { type: "stop", reason: "tool_use" };
    })
    .mockImplementationOnce(async function* () {
      yield { type: "text", delta: "Answer." };
      yield { type: "stop", reason: "end_turn" };
    });

  const events = await run("question");
  expect(calls).toEqual([
    { name: "get", input: { ref: "c:CPSC 110", part: "prereqs" } },
    { name: "show", input: { refs: ["c:CPSC 110", "c:CPSC 121"] } },
  ]);
  expect(events.at(-1)).toMatchObject({ type: "done", message: "Answer." });
});

it("stops after ten model steps with an error when the model keeps calling tools", async () => {
  tools.executeTool.mockReset();
  llm.converseStream.mockReset();
  tools.executeTool.mockResolvedValue({ result: { results: [] } });
  let turns = 0;
  llm.converseStream.mockImplementation(async function* () {
    turns++;
    yield { type: "tool_use", toolUseId: `t${turns}`, name: "search", input: { query: `q${turns}` } };
    yield { type: "stop", reason: "tool_use" };
  });

  const events = await run("question");
  expect(turns).toBe(10);
  expect(events.at(-1)).toMatchObject({
    type: "error",
    message: "This question needed too many lookups. Please ask a narrower question.",
  });
});

it("lists showable refs in turn state but leaves not-found records out", async () => {
  tools.executeTool.mockReset();
  llm.converseStream.mockReset();
  tools.executeTool.mockResolvedValue({
    result: {
      results: [
        { ref: "t:tuition|none|", found: false },
        { ref: "t:fees|meal plan|" },
        { ref: "t:tuition|arts||2026" },
        { ref: "p:hours/Koerner Library" },
        { ref: "t:tuition|arts|domestic|2026" },
        { ref: "g:123", name: "Program" },
      ],
    },
  });
  llm.converseStream
    .mockImplementationOnce(async function* () {
      yield { type: "tool_use", toolUseId: "a", name: "search", input: { query: "tuition" } };
      yield { type: "stop", reason: "tool_use" };
    })
    .mockImplementationOnce(async function* (req) {
      const note = req.messages.at(-1)?.content.at(-1)?.text ?? "";
      expect(note).toContain("g:123");
      expect(note).toContain("t:tuition|arts|domestic|2026");
      expect(note).not.toContain("t:tuition|none");
      expect(note).not.toContain("t:fees");
      expect(note).not.toContain("p:hours");
      yield { type: "text", delta: "Answer." };
      yield { type: "stop", reason: "end_turn" };
    });

  const events = await run("question");
  expect(events.at(-1)).toMatchObject({ type: "done", message: "Answer." });
});

it("keeps the same reminder after more than two tool turns", async () => {
  tools.executeTool.mockReset();
  llm.converseStream.mockReset();
  tools.executeTool.mockResolvedValue({ result: { results: [] } });
  let toolTurns = 0;
  llm.converseStream.mockImplementation(async function* (req) {
    if (toolTurns > 1)
      expect(req.messages.at(-1)?.content.at(-1)?.text).toContain("Batch all needed get and show calls together next");
    if (toolTurns < 3) {
      toolTurns++;
      yield { type: "tool_use", toolUseId: `t${toolTurns}`, name: "search", input: { query: `q${toolTurns}` } };
      return;
    }
    yield { type: "text", delta: "Answer." };
  });

  const events = await run("question");
  expect(toolTurns).toBe(3);
  expect(events.at(-1)).toMatchObject({ type: "done", message: "Answer." });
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
    if (sizes.length <= 9) {
      yield { type: "tool_use", toolUseId: `t${sizes.length}`, name: "get", input: { ref: "d:doc/1" } };
      return;
    }
    yield { type: "text", delta: "Long enough." };
  });

  const events = await run("q");
  expect(events.at(-1)?.type).toBe("done");
  // Nine results of 30k characters; a turn that keeps them all sends roughly 270k.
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
  // The tool's own signal is aborted too, so its searches stop.
  const toolSignal: AbortSignal = tools.executeTool.mock.calls[0][4];
  expect(toolSignal.aborted).toBe(true);
  expect(toolSignal.reason).toEqual(new Error("client disconnected"));
});

it("aborts a tool's work when it times out, and tells the model it timed out", async () => {
  vi.useFakeTimers();
  try {
    tools.executeTool.mockReset();
    llm.converseStream.mockReset();
    let started!: () => void;
    const toolStarted = new Promise<void>((resolve) => (started = resolve));
    tools.executeTool.mockImplementation(() => {
      started();
      return new Promise(() => {});
    });
    llm.converseStream
      .mockImplementationOnce(async function* () {
        yield { type: "tool_use", toolUseId: "a", name: "search", input: { query: "x" } };
      })
      .mockImplementationOnce(async function* (req) {
        expect(req.messages.at(-1)?.content[0].toolResult).toMatchObject({
          status: "error",
          content: [{ json: { error: "search timed out. Try again or narrow it." } }],
        });
        yield { type: "text", delta: "Search is slow right now." };
      });

    const pending = run("q");
    await toolStarted;
    const toolSignal: AbortSignal = tools.executeTool.mock.calls[0][4];
    expect(toolSignal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(toolSignal.aborted).toBe(true);
    expect(String(toolSignal.reason)).toContain("timed out");
    expect((await pending).at(-1)).toMatchObject({ type: "done", message: "Search is slow right now." });
  } finally {
    vi.useRealTimers();
  }
});

it("doesn't start another step once the turn is aborted", async () => {
  tools.executeTool.mockReset();
  llm.converseStream.mockReset();
  const controller = new AbortController();
  llm.converseStream.mockImplementationOnce(async function* () {
    yield { type: "tool_use", toolUseId: "a", name: "search", input: { query: "x" } };
    controller.abort(new Error("deadline"));
  });
  await expect(
    Array.fromAsync(
      streamAgent([{ role: "user", content: "q" }], { search: {} as SearchClient, signal: controller.signal }),
    ),
  ).rejects.toThrow("deadline");
  expect(tools.executeTool).not.toHaveBeenCalled();
  expect(llm.converseStream).toHaveBeenCalledOnce();
});

describe("the student's saved records", () => {
  const answer = () =>
    llm.converseStream.mockImplementation(async function* () {
      yield { type: "text", delta: "ok" };
    });
  const turn = (records: StudentRecords) =>
    Array.fromAsync(streamAgent([{ role: "user", content: "q" }], { search: {} as SearchClient, records }));

  it("says there is no saved plan or timetable instead of claiming one, and still offers edit_plan", async () => {
    llm.converseStream.mockReset();
    answer();
    await turn({ plan: async () => null, schedule: async () => null });
    const req = llm.converseStream.mock.calls[0][0];
    expect(req.system).toContain("no saved degree plan yet");
    expect(req.system).toContain("no saved timetable yet");
    expect(req.system).not.toContain("u:plan");
    expect(req.system).not.toContain("u:schedule");
    expect(req.toolSpecs?.map((t) => t.name)).toContain("edit_plan");
  });

  it("reads each record once a turn and hands the tools what it read", async () => {
    llm.converseStream.mockReset();
    tools.executeTool.mockReset();
    const plan = vi.fn(async () => ({ years: [], major: "CPSC" }));
    const schedule = vi.fn(async () => null);
    const seen: unknown[] = [];
    tools.executeTool.mockImplementation(async (_name: string, _input: unknown, _s: unknown, student: Student) => {
      seen.push(await student.records?.plan?.(), await student.records?.schedule?.());
      return { result: { ok: true } };
    });
    llm.converseStream
      .mockImplementationOnce(async function* () {
        yield { type: "tool_use", toolUseId: "a", name: "get", input: { ref: "u:plan" } };
        yield { type: "tool_use", toolUseId: "b", name: "get", input: { ref: "u:progress" } };
      })
      .mockImplementationOnce(async function* () {
        yield { type: "text", delta: "ok" };
      });

    await turn({ plan, schedule });
    expect(plan).toHaveBeenCalledOnce();
    expect(schedule).toHaveBeenCalledOnce();
    expect(seen).toEqual([{ years: [], major: "CPSC" }, null, { years: [], major: "CPSC" }, null]);
    const system = llm.converseStream.mock.calls[0][0].system;
    expect(system).toContain("degree plan (u:plan)");
    expect(system).toContain("no saved timetable yet");
  });

  it("keeps a record that failed to load readable, so get can try again and report it", async () => {
    llm.converseStream.mockReset();
    answer();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const plan = vi.fn().mockRejectedValue(new Error("db down"));
    await turn({ plan });
    expect(llm.converseStream.mock.calls[0][0].system).toContain("degree plan (u:plan)");
    expect(llm.converseStream.mock.calls[0][0].system).not.toContain("no saved degree plan");
    expect(warn).toHaveBeenCalledWith("student plan load failed", "db down");
    warn.mockRestore();
  });

  it("offers no plan or records to a student who isn't signed in", async () => {
    llm.converseStream.mockReset();
    answer();
    await turn({});
    const req = llm.converseStream.mock.calls[0][0];
    expect(req.system).toBe(SYSTEM_PROMPT);
    expect(req.toolSpecs?.map((t) => t.name)).not.toContain("edit_plan");
  });
});

describe("replayed history", () => {
  /** n earlier exchanges of about `size` characters each, one tool call apiece, then a question. */
  const history = (n: number, size: number): ChatMessage[] => [
    ...Array.from({ length: n }, (_, i): ChatMessage[] => [
      { role: "user", content: `q${i} ${"u".repeat(size / 2)}` },
      {
        role: "assistant",
        content: `a${i} ${"a".repeat(size / 2)}`,
        activity: [
          { type: "tool_call", content: "search", input: { query: `s${i}` }, result: { results: [{ ref: `c:${i}` }] } },
        ],
      },
    ]).flat(),
    { role: "user", content: "newest" },
  ];
  const text = (convo: ConverseMessage[]) =>
    convo.reduce((n, m) => n + m.content.reduce((k, b) => k + (b.text?.length ?? 0), 0), 0);

  it("is replayed whole while it fits", () => {
    const convo = toConverse(history(5, 1_000), "[note]", new CitationMap());
    expect(convo[0].content[0].text).toMatch(/^q0 /);
    expect(JSON.stringify(convo)).not.toContain(HISTORY_CUT_NOTE);
  });

  it("leaves out whole oldest exchanges past its budget, keeping calls paired with results", () => {
    const citations = new CitationMap();
    const convo = toConverse(history(40, 10_000), "[note]", citations);
    expect(text(convo)).toBeLessThanOrEqual(HISTORY_CHARS + 1_000);
    expect(convo[0].role).toBe("user");
    expect(convo[0].content[0].text).toBe(HISTORY_CUT_NOTE);
    expect(convo.at(-1)?.content.map((b) => b.text)).toEqual(["newest", "[note]"]);
    expect(convo.at(-2)?.content.at(-1)?.text).toMatch(/^a39 /);
    // Every tool call is answered by a result in the next message, and nothing else is.
    convo.forEach((m, i) => {
      const uses = m.content.flatMap((b) => (b.toolUse ? [b.toolUse.toolUseId] : []));
      const results = (convo[i + 1]?.content ?? []).flatMap((b) => (b.toolResult ? [b.toolResult.toolUseId] : []));
      if (m.role === "assistant") expect(results).toEqual(uses);
    });
    // Refs from left-out exchanges aren't learned.
    expect(citations.seeds.has("c:0")).toBe(false);
    expect(citations.seeds.has("c:39")).toBe(true);
  });

  it("always keeps the exchange before the newest question, however long", () => {
    const convo = toConverse(history(3, 300_000), "[note]", new CitationMap());
    expect(convo[0].content.map((b) => b.text?.slice(0, 3))).toEqual([HISTORY_CUT_NOTE.slice(0, 3), "q2 "]);
    expect(convo.at(-1)?.content[0].text).toBe("newest");
  });

  it("moves the cut a few exchanges at a time, so most turns replay the same prefix", () => {
    const firsts: string[] = [];
    for (let n = 20; n < 40; n++) {
      const convo = toConverse(history(n, 10_000), "[note]", new CitationMap());
      firsts.push(convo[0].content[1]?.text?.split(" ")[0] ?? "");
    }
    const changes = firsts.filter((first, i) => i > 0 && first !== firsts[i - 1]).length;
    expect(changes).toBeLessThanOrEqual(firsts.length / 4 + 1);
  });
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
  expect(note(second)).toMatch(/^\[It is .* in Vancouver\. Cite earlier answers' facts with their refs\.\]$/);
  expect(note(third)).toMatch(/^\[It is .* in Vancouver\. Cite earlier answers' facts with their refs\.\]$/);
  expect(note(third)).not.toBe(note(second));
  expect(third.at(-1)?.content[0].text).toBe("three");
});

it("never shows a ref the model left unclosed, in the stream or the final message", async () => {
  const answers: [string[], string][] = [
    [["See [see note] and array[0]. Take it [c:CP", "SC 110"], "See [see note] and array[0]. Take it [1]"],
    [["Take it [c:CPSC 110\nThen [d:do", "c/7 later"], "Take it [1]\nThen [2] later"],
    [["Take it [c:CPSC 110 [d:doc/7] or [c:CPSC 1"], "Take it [1] [2] or"],
  ];
  for (const [deltas, message] of answers) {
    tools.executeTool.mockReset();
    llm.converseStream.mockReset();
    tools.executeTool.mockResolvedValue({
      result: {
        results: [
          { ref: "c:CPSC 110", title: "Course" },
          { ref: "d:doc/7", title: "Page" },
        ],
      },
    });
    llm.converseStream
      .mockImplementationOnce(async function* () {
        yield { type: "tool_use", toolUseId: "a", name: "search", input: { query: "CPSC 110" } };
      })
      .mockImplementationOnce(async function* () {
        for (const delta of deltas) yield { type: "text", delta };
        yield { type: "stop", reason: "end_turn" };
      });

    const events = await run("q");
    const done = events.at(-1);
    expect(done).toMatchObject({ type: "done", message });
    const streamed = events.map((e) => (e.type === "text" ? e.delta : "")).join("");
    expect(streamed.trim()).toBe(message);
    expect(streamed).not.toMatch(/\b[cd]:/);
    if (done?.type === "done") {
      expect(done.message).not.toMatch(/\b[cd]:/);
      expect(done.citations.map((c) => c.index)).toEqual(message.includes("[2]") ? [1, 2] : [1]);
    }
  }
});
