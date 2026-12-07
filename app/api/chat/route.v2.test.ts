// The v2 harness runs its tools in parallel, so one step can carry two calls with the
// same name. The route records those calls and their results for session history.
import { citationMarkers } from "@/src/shared/citations/citation";
import {
  activityBlockListSchema,
  ANSWER_CUT_MARKER,
  citationListSchema,
  CLEARED_TOOL_RESULT,
  MAX_MESSAGE_METADATA_BYTES,
  MAX_STORED_MESSAGE,
  SOURCES_LEFT_OUT_NOTE,
} from "@/src/shared/user-data-schemas";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  appendExchange: vi.fn(),
  createSession: vi.fn(),
  canWriteSession: vi.fn(),
  consumeDailyChatMessage: vi.fn(),
  recordTokenUsage: vi.fn(),
  getProfile: vi.fn(),
  getPlan: vi.fn(),
  getSchedule: vi.fn(),
  withStoredActivity: vi.fn(),
  streamAgentV2: vi.fn(),
}));

vi.mock("@/src/server/auth", () => ({ requireUser: async () => ({ sub: "u1" }) }));
vi.mock("@/src/server/account", () => ({
  DAILY_CHAT_LIMIT: 100,
  consumeDailyChatMessage: mocks.consumeDailyChatMessage,
  recordTokenUsage: mocks.recordTokenUsage,
}));
vi.mock("@/src/server/rate-limit", () => ({ rateLimitResponse: () => null }));
vi.mock("@/src/server/sessions/store", () => ({
  canWriteSession: mocks.canWriteSession,
  createSession: mocks.createSession,
  appendExchange: mocks.appendExchange,
}));
vi.mock("@/src/server/sessions/title", () => ({ generateSessionTitle: vi.fn() }));
vi.mock("@/src/server/profile", () => ({ getProfile: mocks.getProfile }));
vi.mock("@/src/server/plans", () => ({ getPlan: mocks.getPlan }));
vi.mock("@/src/server/schedules", () => ({ getSchedule: mocks.getSchedule }));
vi.mock("@/src/server/search", () => ({ getSearch: () => ({}) }));
vi.mock("@/src/server/modules", () => ({ modules: [] }));
vi.mock("@/src/server/agent/stream", () => ({ streamAgent: vi.fn() }));
vi.mock("@/src/server/agent2/history", () => ({ withStoredActivity: mocks.withStoredActivity }));
vi.mock("@/src/server/agent2/loop", () => ({ streamAgent: mocks.streamAgentV2, V2_TOOLS: new Set() }));

const sessionId = "550e8400-e29b-41d4-a716-446655440000";

/** Posts one chat message through a route instance that reads AGENT_V2 as enabled. */
async function send(): Promise<Response> {
  vi.stubEnv("AGENT_V2", "true");
  vi.resetModules();
  const { POST } = await import("./route");
  return POST(
    new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: sessionId, messages: [{ role: "user", content: "question" }] }),
    }),
  );
}

async function post(): Promise<number> {
  const response = await send();
  await response.text();
  return response.status;
}

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  mocks.canWriteSession.mockResolvedValue(true);
  mocks.createSession.mockResolvedValue(sessionId);
  mocks.consumeDailyChatMessage.mockResolvedValue(true);
  mocks.recordTokenUsage.mockResolvedValue(undefined);
  mocks.appendExchange.mockResolvedValue(undefined);
  mocks.getProfile.mockResolvedValue(null);
  mocks.withStoredActivity.mockImplementation(async (...args: unknown[]) => args[2]);
});

// The route matches a result to the last call with the same name, so two parallel
// calls swap results.
it("records each parallel tool result against the call that asked for it", async () => {
  const cafes = { results: [{ ref: "p:1", name: "Hero Coffee" }] };
  const average = { results: [{ ref: "c:CPSC 221", grade_avg: 80.19 }] };
  mocks.streamAgentV2.mockImplementation(async function* () {
    yield { type: "tool_start", name: "search", input: { query: "cafes near ICICS" } };
    yield { type: "tool_start", name: "search", input: { query: "CPSC 221 average" } };
    yield { type: "tool_end", name: "search", result: cafes };
    yield { type: "tool_end", name: "search", result: average };
    yield { type: "done", message: "answer", tool_calls: [], citations: [] };
  });

  expect(await post()).toBe(200);
  expect(mocks.appendExchange.mock.calls[0][4]).toEqual([
    { type: "tool_call", content: "search", input: { query: "cafes near ICICS" }, result: cafes },
    { type: "tool_call", content: "search", input: { query: "CPSC 221 average" }, result: average },
  ]);
});

it("gives up on loading stored history when the chat deadline passes", async () => {
  vi.useFakeTimers();
  try {
    vi.stubEnv("CHAT_TIMEOUT_MS", "1000");
    let started!: () => void;
    const loadStarted = new Promise<void>((resolve) => (started = resolve));
    mocks.withStoredActivity.mockImplementation(() => {
      started();
      return new Promise(() => {});
    });
    const pending = post();
    await loadStarted;
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toBe(504);
    expect(mocks.streamAgentV2).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

// Forty steps of parallel calls and cards can record more than one stored answer holds.
it("saves a turn whose activity is too big to store by shrinking it, keeping the newest results", async () => {
  mocks.streamAgentV2.mockImplementation(async function* () {
    for (let step = 0; step < 130; step++) {
      yield { type: "thinking", delta: `step ${step}` };
      yield { type: "tool_start", name: "search", input: { query: `q${step}` } };
      yield { type: "tool_end", name: "search", result: { results: [{ ref: `c:${step}`, text: "x".repeat(4_000) }] } };
    }
    yield { type: "done", message: "answer", tool_calls: [], citations: [] };
  });

  const response = await send();
  const text = await response.text();
  expect(text).toContain('"type":"done"');
  const activity = mocks.appendExchange.mock.calls[0][4];
  expect(() => activityBlockListSchema.parse(activity)).not.toThrow();
  expect(new TextEncoder().encode(JSON.stringify({ activity, citations: [] })).length).toBeLessThanOrEqual(
    MAX_MESSAGE_METADATA_BYTES,
  );
  expect(activity).toHaveLength(130);
  expect(activity.some((block: { type: string }) => block.type === "thinking")).toBe(false);
  expect(activity[0]).toMatchObject({ content: "search", input: { query: "q0" }, result: CLEARED_TOOL_RESULT });
  expect(activity.at(-1).result.results[0].ref).toBe("c:129");
});

// The store rejects an answer over 32,000 characters or 200 citations; the route fits both.
it("saves an answer too long and too well cited to store whole, keeping the citations it references", async () => {
  const citations = Array.from({ length: 260 }, (_, i) => ({
    index: i + 1,
    label: `Source ${i + 1}`,
    kind: "page",
    used: true,
    tool: "search",
  }));
  // It references 230 citations, more than can be stored.
  const referenced = Array.from({ length: 230 }, (_, i) => i + 1);
  const message = `Start [250] and [3, 230].${referenced.map((n) => ` [${n}]`).join("")}${" word".repeat(10_000)} End [260].`;
  mocks.streamAgentV2.mockImplementation(async function* () {
    yield { type: "done", message, tool_calls: [], citations };
  });

  const text = await (await send()).text();
  expect(text).toContain('"type":"done"');
  expect(text).toContain("End [260].");
  const [, , , stored, , storedCitations] = mocks.appendExchange.mock.calls[0];
  expect(stored.length).toBeLessThanOrEqual(MAX_STORED_MESSAGE);
  expect(stored.endsWith(`${ANSWER_CUT_MARKER}${SOURCES_LEFT_OUT_NOTE}`)).toBe(true);
  expect(() => citationListSchema.parse(storedCitations)).not.toThrow();
  const kept: number[] = storedCitations.map((c: { index: number }) => c.index);
  // The cut answer no longer references [260], so it goes first with the unreferenced
  // ones; of the 231 it references, the highest numbers go next.
  expect(kept).toEqual(referenced.slice(0, 200));
  // Every marker of the stored answer still has its citation: the numbers left out are
  // taken out of it.
  const storedReferences = [...citationMarkers(stored)].flatMap((m) => m.references.map(Number));
  expect(storedReferences.filter((n) => !kept.includes(n))).toEqual([]);
  expect(stored.startsWith("Start and [3]. [1] [2]")).toBe(true);
  expect(stored).toContain("[199] [200] word");
});

it("sends the answer when the deadline passes while the exchange is being saved", async () => {
  vi.useFakeTimers();
  try {
    vi.stubEnv("CHAT_TIMEOUT_MS", "1000");
    let saveStarted!: () => void;
    const started = new Promise<void>((resolve) => (saveStarted = resolve));
    let finishSave!: () => void;
    mocks.appendExchange.mockImplementation(() => {
      saveStarted();
      return new Promise<void>((resolve) => (finishSave = resolve));
    });
    mocks.streamAgentV2.mockImplementation(async function* () {
      yield { type: "done", message: "answer", tool_calls: [], citations: [] };
    });

    const response = await send();
    const body = response.text();
    await started;
    await vi.advanceTimersByTimeAsync(1000);
    finishSave();
    const text = await body;
    expect(text).toContain('"type":"done"');
    expect(text).not.toContain("Could not complete");
    expect(mocks.appendExchange).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
