import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  canWriteSession: vi.fn(),
  createSession: vi.fn(),
  appendExchange: vi.fn(),
  generateSessionTitle: vi.fn(),
  streamAgent: vi.fn(),
  getProfile: vi.fn(),
  recordTokenUsage: vi.fn(),
  consumeDailyChatMessage: vi.fn(),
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
vi.mock("@/src/server/sessions/title", () => ({ generateSessionTitle: mocks.generateSessionTitle }));
vi.mock("@/src/server/agent/stream", () => ({ streamAgent: mocks.streamAgent }));
vi.mock("@/src/server/profile", () => ({ getProfile: mocks.getProfile }));
vi.mock("@/src/server/modules", () => ({ modules: [] }));
vi.mock("@/src/server/search", () => ({ getSearch: () => ({}) }));

const sessionId = "550e8400-e29b-41d4-a716-446655440000";
const citations = [{ index: 1, label: "CPSC 110", kind: "course", used: true, tool: "search" }];
const request = (id?: string) =>
  new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...(id ? { session_id: id } : {}), messages: [{ role: "user", content: "question" }] }),
  });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.canWriteSession.mockResolvedValue(true);
  mocks.createSession.mockResolvedValue(sessionId);
  mocks.consumeDailyChatMessage.mockResolvedValue(true);
  mocks.recordTokenUsage.mockResolvedValue(undefined);
  mocks.appendExchange.mockResolvedValue(undefined);
  mocks.getProfile.mockResolvedValue(null);
  mocks.streamAgent.mockImplementation(async function* () {
    yield { type: "thinking", delta: "Looking up courses" };
    yield { type: "done", message: "answer", tool_calls: [], citations };
  });
});

describe("chat session ownership", () => {
  it("rejects a non-owner before model execution or persistence", async () => {
    mocks.canWriteSession.mockResolvedValue(false);

    const response = await POST(request(sessionId));
    await response.text();

    expect(response.status).toBe(404);
    expect(mocks.canWriteSession).toHaveBeenCalledExactlyOnceWith("u1", sessionId);
    expect(mocks.streamAgent).not.toHaveBeenCalled();
    expect(mocks.getProfile).not.toHaveBeenCalled();
    expect(mocks.appendExchange).not.toHaveBeenCalled();
    expect(mocks.generateSessionTitle).not.toHaveBeenCalled();
  });

  it("accepts a supplied UUID only for an existing owned session", async () => {
    const response = await POST(request(sessionId));
    await response.text();

    expect(response.status).toBe(200);
    expect(mocks.canWriteSession).toHaveBeenCalledExactlyOnceWith("u1", sessionId);
    expect(mocks.streamAgent).toHaveBeenCalledTimes(1);
    expect(mocks.appendExchange).toHaveBeenCalledExactlyOnceWith(
      "u1",
      sessionId,
      "question",
      "answer",
      [{ type: "thinking", content: "Looking up courses" }],
      citations,
    );
    expect(mocks.generateSessionTitle).toHaveBeenCalledExactlyOnceWith("u1", sessionId, "question", "answer");
  });

  it("creates and returns a server session ID when the client omits it", async () => {
    const response = await POST(request());
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(mocks.canWriteSession).not.toHaveBeenCalled();
    expect(mocks.createSession).toHaveBeenCalledExactlyOnceWith("u1");
    expect(mocks.appendExchange).toHaveBeenCalledTimes(1);
    expect(mocks.appendExchange.mock.calls[0][1]).toBe(sessionId);
    const events = body
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events[0]).toEqual({ type: "session", session_id: sessionId });
    expect(events.at(-1)).toMatchObject({ type: "done", session_id: sessionId });
  });

  it.each([false, true])("records the turn's usage once, even if the turn fails: %s", async (fail) => {
    mocks.streamAgent.mockImplementation(async function* () {
      yield { type: "usage", totalTokens: 100 };
      yield { type: "usage", totalTokens: 250 };
      if (fail) throw new Error("Provider failed");
      yield { type: "done", message: "answer", tool_calls: [], citations };
    });
    const response = await POST(request());
    const body = await response.text();
    await vi.waitFor(() => expect(mocks.recordTokenUsage).toHaveBeenCalled());
    expect(mocks.recordTokenUsage.mock.calls).toEqual([["u1", 350]]);
    expect(body).not.toContain('"type":"usage"');
    expect(mocks.appendExchange).toHaveBeenCalledTimes(fail ? 0 : 1);
  });

  it("streams and persists the answer when the usage write fails", async () => {
    mocks.recordTokenUsage.mockRejectedValue(new Error("database unavailable"));
    mocks.streamAgent.mockImplementation(async function* () {
      yield { type: "usage", totalTokens: 100 };
      yield { type: "done", message: "answer", tool_calls: [], citations };
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const body = await (await POST(request())).text();
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith("token usage write failed", "database unavailable"));
    expect(mocks.recordTokenUsage).toHaveBeenCalledTimes(3);

    expect(body).toContain('"type":"done"');
    expect(body).not.toContain('"type":"error"');
    expect(mocks.appendExchange).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it("retries a failed usage write without holding back the answer", async () => {
    mocks.recordTokenUsage
      .mockRejectedValueOnce(new Error("primary stepped down"))
      .mockRejectedValueOnce(new Error("primary stepped down"))
      .mockResolvedValueOnce(undefined);
    mocks.streamAgent.mockImplementation(async function* () {
      yield { type: "usage", totalTokens: 40 };
      yield { type: "usage", totalTokens: 2 };
      yield { type: "done", message: "answer", tool_calls: [], citations };
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const body = await (await POST(request())).text();
    expect(body).toContain('"type":"done"');
    // The answer arrived before the retries finished.
    expect(mocks.recordTokenUsage).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(mocks.recordTokenUsage).toHaveBeenCalledTimes(3));
    expect(mocks.recordTokenUsage.mock.calls).toEqual([
      ["u1", 42],
      ["u1", 42],
      ["u1", 42],
    ]);
    expect(error).not.toHaveBeenCalledWith("token usage write failed", expect.anything());
    error.mockRestore();
  });

  it("does not expose provider credentials or internal errors", async () => {
    mocks.streamAgent.mockImplementation(async function* () {
      yield { type: "text", delta: "" };
      throw new Error("Authorization failed: Bearer fixture-private-key at https://provider.invalid?key=fixture-key");
    });
    const response = await POST(request());
    const body = await response.text();
    expect(body).toContain("Could not complete the response. Please try again.");
    expect(body).not.toContain("fixture-private-key");
    expect(body).not.toContain("provider.invalid");
  });

  it("aborts model work and skips persistence when the client cancels", async () => {
    let signal: AbortSignal | undefined;
    mocks.streamAgent.mockImplementation(async function* (_messages, deps) {
      signal = deps.signal;
      yield { type: "thinking", delta: "Starting" };
      await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
      signal?.throwIfAborted();
    });
    const response = await POST(request());
    const reader = response.body?.getReader();
    expect(reader).toBeDefined();
    await reader?.read();
    await reader?.cancel("client disconnected");

    expect(signal?.aborted).toBe(true);
    expect(mocks.appendExchange).not.toHaveBeenCalled();
    expect(mocks.generateSessionTitle).not.toHaveBeenCalled();
  });

  it("skips title generation when a concurrent owner wins the persistence gate", async () => {
    mocks.appendExchange.mockRejectedValue(new Error("Session not found"));

    const response = await POST(request(sessionId));
    const events = (await response.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

    expect(mocks.canWriteSession).toHaveBeenCalledExactlyOnceWith("u1", sessionId);
    expect(mocks.appendExchange).toHaveBeenCalledTimes(1);
    expect(events).toContainEqual({ type: "error", message: "Could not complete the response. Please try again." });
    expect(events.some((event) => event.type === "done")).toBe(false);
    expect(mocks.generateSessionTitle).not.toHaveBeenCalled();
  });
});

describe("daily chat limit", () => {
  it("rejects a message past the daily allowance before model execution", async () => {
    mocks.consumeDailyChatMessage.mockResolvedValue(false);

    const response = await POST(request(sessionId));
    const body = await response.json();

    expect(response.status).toBe(429);
    expect(body.error).toContain("100 messages");
    expect(mocks.consumeDailyChatMessage).toHaveBeenCalledExactlyOnceWith("u1");
    expect(mocks.streamAgent).not.toHaveBeenCalled();
    expect(mocks.appendExchange).not.toHaveBeenCalled();
  });

  it("does not spend the allowance on a session the caller cannot write", async () => {
    mocks.canWriteSession.mockResolvedValue(false);

    const response = await POST(request(sessionId));
    await response.text();

    expect(response.status).toBe(404);
    expect(mocks.consumeDailyChatMessage).not.toHaveBeenCalled();
  });
});
