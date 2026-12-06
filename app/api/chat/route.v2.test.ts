// The v2 harness runs its tools in parallel, so one step can carry two calls with the
// same name. The route records those calls and their results for session history.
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
async function post(): Promise<number> {
  vi.stubEnv("AGENT_V2", "true");
  vi.resetModules();
  const { POST } = await import("./route");
  const response = await POST(
    new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: sessionId, messages: [{ role: "user", content: "question" }] }),
    }),
  );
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
