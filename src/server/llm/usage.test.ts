import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAnthropicAdapter } from "./anthropic";
import { createGoogleAdapter } from "./google";
import { createOpenAIAdapter } from "./openai";
import { UsageReporter } from "./usage";

const sdk = vi.hoisted(() => ({
  openai: vi.fn(),
  anthropic: vi.fn(),
  anthropicStream: vi.fn(),
  google: vi.fn(),
  googleStream: vi.fn(),
}));
vi.mock("openai", () => ({
  default: class {
    chat = { completions: { create: sdk.openai } };
  },
}));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: sdk.anthropic, stream: sdk.anthropicStream };
  },
}));
vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    models = { generateContent: sdk.google, generateContentStream: sdk.googleStream };
  },
  FunctionCallingConfigMode: { ANY: "ANY" },
}));

const request = { messages: [], system: "Test", toolSpecs: [] };

async function* chunks(values: unknown[]) {
  yield* values;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("LLM_API_KEY", "test-key");
  vi.useFakeTimers();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("provider token usage", () => {
  it("reads the OpenAI total, including a final usage-only streaming chunk", async () => {
    sdk.openai.mockResolvedValueOnce({
      choices: [{ message: { content: "Hi" }, finish_reason: "stop" }],
      usage: { total_tokens: 150, prompt_tokens: 100, completion_tokens: 50 },
    });
    const adapter = createOpenAIAdapter();
    expect((await adapter.converse(request)).totalTokens).toBe(150);
    sdk.openai.mockResolvedValueOnce(
      chunks([
        { choices: [{ delta: { content: "Hi" }, finish_reason: null }], usage: { total_tokens: 110 } },
        { choices: [{ delta: {}, finish_reason: "stop" }] },
        { choices: [], usage: { total_tokens: 150, prompt_tokens: 100, completion_tokens: 50 } },
      ]),
    );
    const events = await Array.fromAsync(adapter.converseStream(request));
    expect(sdk.openai.mock.calls[1][0].stream_options).toEqual({ include_usage: true });
    expect(events.filter((event) => event.type === "usage")).toEqual([
      { type: "usage", totalTokens: 150, inputTokens: 100, outputTokens: 50, cachedTokens: 0 },
    ]);
    expect(events).toContainEqual({ type: "text", delta: "Hi" });
  });

  it("includes Anthropic cache reads and writes without counting reasoning twice", async () => {
    const message = {
      content: [{ type: "text", text: "Hi" }],
      stop_reason: "end_turn",
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_read_input_tokens: 25,
        cache_creation_input_tokens: 75,
        output_tokens_details: { reasoning_tokens: 20 },
      },
    };
    sdk.anthropic.mockResolvedValueOnce(message);
    const adapter = createAnthropicAdapter();
    expect((await adapter.converse(request)).totalTokens).toBe(250);
    sdk.anthropicStream.mockReturnValueOnce(
      Object.assign(chunks([{ type: "message_stop" }]), { finalMessage: async () => message }),
    );
    const events = await Array.fromAsync(adapter.converseStream(request));
    expect(events.filter((event) => event.type === "usage")).toEqual([
      { type: "usage", totalTokens: 250, inputTokens: 200, outputTokens: 50, cachedTokens: 25 },
    ]);
  });

  it("marks the Anthropic system prompt for caching only when the caller says it is fixed", async () => {
    const message = { content: [], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
    const adapter = createAnthropicAdapter();
    for (const cacheSystem of [false, true]) {
      sdk.anthropicStream.mockReturnValueOnce(
        Object.assign(chunks([{ type: "message_stop" }]), { finalMessage: async () => message }),
      );
      await Array.fromAsync(adapter.converseStream({ ...request, cacheSystem }));
    }
    expect(sdk.anthropicStream.mock.calls[0][0].system).toBe("Test");
    expect(sdk.anthropicStream.mock.calls[1][0].system).toEqual([
      { type: "text", text: "Test", cache_control: { type: "ephemeral" } },
    ]);
  });

  it("caches the Anthropic conversation tail and the previous request's end when the prefix is fixed", async () => {
    const message = { content: [], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
    const adapter = createAnthropicAdapter();
    const messages = [
      { role: "user" as const, content: [{ text: "q" }] },
      { role: "assistant" as const, content: [{ toolUse: { toolUseId: "a", name: "search", input: {} } }] },
      {
        role: "user" as const,
        content: [
          { toolResult: { toolUseId: "a", name: "search", content: [{ json: { ok: 1 } }] } },
          { toolResult: { toolUseId: "b", name: "search", content: [{ json: { ok: 2 } }] } },
        ],
      },
    ];
    const toolSpecs = [{ name: "search", description: "", inputSchema: { json: { type: "object" } } }];
    for (const cacheSystem of [false, true]) {
      sdk.anthropicStream.mockReturnValueOnce(
        Object.assign(chunks([{ type: "message_stop" }]), { finalMessage: async () => message }),
      );
      await Array.fromAsync(adapter.converseStream({ ...request, messages, toolSpecs, cacheSystem }));
    }
    const breakpoints = (body: unknown) => JSON.stringify(body).split('"cache_control"').length - 1;
    expect(breakpoints(sdk.anthropicStream.mock.calls[0][0].messages)).toBe(0);
    const cached = sdk.anthropicStream.mock.calls[1][0];
    expect(breakpoints(cached.messages)).toBe(2);
    expect(cached.messages.at(-1).content.at(-1)).toMatchObject({
      tool_use_id: "b",
      cache_control: { type: "ephemeral" },
    });
    // The previous request ended with the question; its cache entry is read from there.
    expect(cached.messages[0].content[0]).toMatchObject({ text: "q", cache_control: { type: "ephemeral" } });
    expect(breakpoints(cached)).toBeLessThanOrEqual(4);
    // The caller's conversation is left as it was.
    expect(JSON.stringify(messages)).not.toContain("cache_control");
  });

  it("reads the previous step from cache even after a step with many parallel calls", async () => {
    const message = { content: [], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
    const ids = Array.from({ length: 12 }, (_, i) => `t${i}`);
    const messages = [
      { role: "user" as const, content: [{ text: "q" }, { text: "[note]" }] },
      {
        role: "assistant" as const,
        content: ids.map((toolUseId) => ({ toolUse: { toolUseId, name: "search", input: {} } })),
      },
      {
        role: "user" as const,
        content: ids.map((toolUseId) => ({ toolResult: { toolUseId, name: "search", content: [{ json: {} }] } })),
      },
    ];
    const toolSpecs = [{ name: "search", description: "", inputSchema: { json: { type: "object" } } }];
    sdk.anthropicStream.mockReturnValueOnce(
      Object.assign(chunks([{ type: "message_stop" }]), { finalMessage: async () => message }),
    );
    await Array.fromAsync(
      createAnthropicAdapter().converseStream({ ...request, messages, toolSpecs, cacheSystem: true }),
    );
    const body = sdk.anthropicStream.mock.calls[0][0];
    // 25 blocks were added since the previous request's end, past Anthropic's 20-block lookback.
    expect(body.messages[0].content[1]).toMatchObject({ text: "[note]", cache_control: { type: "ephemeral" } });
    expect(body.messages[0].content[0].cache_control).toBeUndefined();
    expect(body.messages[2].content.at(-1).cache_control).toEqual({ type: "ephemeral" });
    expect(JSON.stringify(body).split('"cache_control"').length - 1).toBe(4);
  });

  it("caches a new question up to its context note, where the next turn's request stops matching", async () => {
    const message = { content: [], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
    const messages = [
      { role: "user" as const, content: [{ text: "first" }] },
      { role: "assistant" as const, content: [{ text: "answer" }] },
      { role: "user" as const, content: [{ text: "second" }, { text: "[note]" }] },
    ];
    sdk.anthropicStream.mockReturnValueOnce(
      Object.assign(chunks([{ type: "message_stop" }]), { finalMessage: async () => message }),
    );
    await Array.fromAsync(createAnthropicAdapter().converseStream({ ...request, messages, cacheSystem: true }));
    const last = sdk.anthropicStream.mock.calls[0][0].messages.at(-1);
    expect(last.content).toEqual([
      { type: "text", text: "second", cache_control: { type: "ephemeral" } },
      { type: "text", text: "[note]", cache_control: { type: "ephemeral" } },
    ]);
  });

  it("reports Anthropic usage as it arrives, so an aborted step still counts, without counting twice", async () => {
    const start = {
      type: "message_start",
      message: {
        usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 25, cache_creation_input_tokens: 75 },
      },
    };
    const delta = { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 50 } };
    const final = {
      content: [],
      stop_reason: "end_turn",
      usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 25, cache_creation_input_tokens: 75 },
    };
    sdk.anthropicStream.mockReturnValueOnce(
      Object.assign(chunks([start, delta, { type: "message_stop" }]), { finalMessage: async () => final }),
    );
    const adapter = createAnthropicAdapter();
    const events = (await Array.fromAsync(adapter.converseStream(request))).filter((e) => e.type === "usage");
    expect(events).toEqual([
      { type: "usage", totalTokens: 201, inputTokens: 200, outputTokens: 1, cachedTokens: 25 },
      { type: "usage", totalTokens: 49, inputTokens: 0, outputTokens: 49, cachedTokens: 0 },
    ]);

    // Stopped before the message ends: the prompt it already read is still reported.
    const controller = new AbortController();
    sdk.anthropicStream.mockReturnValueOnce(
      Object.assign(
        (async function* () {
          yield start;
          controller.abort(new Error("cancelled"));
          yield { type: "content_block_delta", delta: { type: "text_delta", text: "late" } };
        })(),
        { abort: vi.fn(), finalMessage: async () => final },
      ),
    );
    const seen: unknown[] = [];
    await expect(
      (async () => {
        for await (const event of adapter.converseStream({ ...request, signal: controller.signal })) seen.push(event);
      })(),
    ).rejects.toThrow("cancelled");
    expect(seen).toEqual([{ type: "usage", totalTokens: 201, inputTokens: 200, outputTokens: 1, cachedTokens: 25 }]);
  });

  it("uses Google's final cumulative total including thoughts and cached input", async () => {
    const response = {
      candidates: [{ content: { parts: [{ text: "Hi" }] } }],
      usageMetadata: {
        promptTokenCount: 100,
        cachedContentTokenCount: 25,
        candidatesTokenCount: 50,
        thoughtsTokenCount: 20,
        totalTokenCount: 170,
      },
    };
    sdk.google.mockResolvedValueOnce(response);
    const adapter = createGoogleAdapter();
    expect((await adapter.converse(request)).totalTokens).toBe(170);
    sdk.googleStream.mockResolvedValueOnce(
      chunks([{ usageMetadata: { totalTokenCount: 100 } }, response, { candidates: [{ finishReason: "STOP" }] }]),
    );
    const events = await Array.fromAsync(adapter.converseStream(request));
    // The prompt is reported as soon as it is known, then the rest at the end.
    expect(events.filter((event) => event.type === "usage")).toEqual([
      { type: "usage", totalTokens: 100, inputTokens: 100, outputTokens: 0, cachedTokens: 25 },
      { type: "usage", totalTokens: 70, inputTokens: 0, outputTokens: 70, cachedTokens: 0 },
    ]);
  });

  it("reports only the part of running usage totals that hasn't been reported", () => {
    const usage = new UsageReporter();
    expect(usage.report({ totalTokens: 10, inputTokens: 10 })).toEqual({
      type: "usage",
      totalTokens: 10,
      inputTokens: 10,
    });
    expect(usage.report({ totalTokens: 10, inputTokens: 10 })).toBeUndefined();
    expect(usage.report({ totalTokens: 15, inputTokens: 10, outputTokens: 5 })).toEqual({
      type: "usage",
      totalTokens: 5,
      inputTokens: 0,
      outputTokens: 5,
    });
  });

  it("rejects Google stream EOF without a finish reason", async () => {
    sdk.googleStream.mockResolvedValueOnce(chunks([{ candidates: [{ content: { parts: [{ text: "partial" }] } }] }]));
    const adapter = createGoogleAdapter();

    await expect(Array.fromAsync(adapter.converseStream(request))).rejects.toThrow(
      "Google model stream ended without a finish reason",
    );
  });

  it("exits promptly when a Google stream stalls and is aborted", async () => {
    const controller = new AbortController();
    let started!: () => void;
    const nextStarted = new Promise<void>((resolve) => (started = resolve));
    const returnIterator = vi.fn(async () => ({ done: true, value: undefined }));
    sdk.googleStream.mockResolvedValueOnce({
      [Symbol.asyncIterator]() {
        return {
          next: () => {
            started();
            return new Promise<IteratorResult<unknown>>(() => {});
          },
          return: returnIterator,
        };
      },
    });
    const stream = createGoogleAdapter().converseStream({ ...request, signal: controller.signal });
    const pending = stream.next();
    await nextStarted;

    controller.abort(new Error("cancelled"));

    await expect(pending).rejects.toThrow("cancelled");
    expect(returnIterator).toHaveBeenCalledOnce();
  });

  it("does not rotate Google keys after the caller aborts", async () => {
    vi.stubEnv("LLM_API_KEY", "first-key,second-key");
    const controller = new AbortController();
    let started!: () => void;
    const requestStarted = new Promise<void>((resolve) => (started = resolve));
    sdk.googleStream.mockImplementationOnce(({ config }: { config: { abortSignal?: AbortSignal } }) => {
      return new Promise<never>((_, reject) => {
        config.abortSignal?.addEventListener(
          "abort",
          () => {
            started();
            reject(config.abortSignal?.reason ?? new Error("Request aborted by client"));
          },
          { once: true },
        );
      });
    });
    sdk.googleStream.mockImplementationOnce(() => {
      throw new Error("Unexpected second Google request");
    });

    const pending = Array.fromAsync(createGoogleAdapter().converseStream({ ...request, signal: controller.signal }));
    await vi.waitFor(() => expect(sdk.googleStream).toHaveBeenCalledOnce());
    controller.abort(new Error("client disconnected"));
    await requestStarted;
    await expect(pending).rejects.toThrow("client disconnected");

    expect(sdk.googleStream).toHaveBeenCalledOnce();
  });

  it("aborts the Google provider request when the idle timeout expires", async () => {
    let started!: () => void;
    const nextStarted = new Promise<void>((resolve) => (started = resolve));
    const returnIterator = vi.fn(async () => ({ done: true, value: undefined }));
    let providerSignal: AbortSignal | undefined;
    sdk.googleStream.mockImplementationOnce(({ config }: { config: { abortSignal?: AbortSignal } }) => {
      providerSignal = config.abortSignal;
      return Promise.resolve({
        [Symbol.asyncIterator]() {
          return {
            next: () => {
              started();
              return new Promise<IteratorResult<unknown>>(() => {});
            },
            return: returnIterator,
          };
        },
      });
    });
    const stream = createGoogleAdapter().converseStream(request);
    const pending = stream.next();
    const rejection = expect(pending).rejects.toThrow("Google model stream timed out");
    await nextStarted;

    await vi.advanceTimersByTimeAsync(15_000);

    await rejection;
    expect(providerSignal?.aborted).toBe(true);
    expect(returnIterator).toHaveBeenCalledOnce();
  });

  it("aborts active provider streams and closes their iterators", async () => {
    const controller = new AbortController();
    let resolveNext!: (value: IteratorResult<unknown>) => void;
    let startedOpenAI!: () => void;
    const openaiStarted = new Promise<void>((resolve) => (startedOpenAI = resolve));
    const openaiReturn = vi.fn(async () => ({ done: true, value: undefined }));
    sdk.openai.mockResolvedValueOnce({
      [Symbol.asyncIterator]() {
        return {
          next: () => {
            startedOpenAI();
            return new Promise<IteratorResult<unknown>>((resolve) => (resolveNext = resolve));
          },
          return: openaiReturn,
        };
      },
    });
    const openai = createOpenAIAdapter().converseStream({ ...request, signal: controller.signal });
    const openaiNext = openai.next();
    await openaiStarted;
    controller.abort(new Error("cancelled"));
    resolveNext({ done: false, value: { choices: [{ delta: { content: "late" }, finish_reason: null }] } });
    await expect(openaiNext).rejects.toThrow("cancelled");
    expect(openaiReturn).toHaveBeenCalled();

    const anthropicController = new AbortController();
    const anthropicAbort = vi.fn();
    let resolveAnthropic!: (value: IteratorResult<unknown>) => void;
    let startedAnthropic!: () => void;
    const anthropicStarted = new Promise<void>((resolve) => (startedAnthropic = resolve));
    sdk.anthropicStream.mockReturnValueOnce(
      Object.assign(
        {
          [Symbol.asyncIterator]() {
            return {
              next: () => {
                startedAnthropic();
                return new Promise<IteratorResult<unknown>>((resolve) => (resolveAnthropic = resolve));
              },
            };
          },
        },
        { abort: anthropicAbort, finalMessage: async () => ({ usage: {} }) },
      ),
    );
    const anthropic = createAnthropicAdapter().converseStream({ ...request, signal: anthropicController.signal });
    const anthropicNext = anthropic.next();
    await anthropicStarted;
    anthropicController.abort(new Error("cancelled"));
    resolveAnthropic({ done: true, value: undefined });
    await expect(anthropicNext).rejects.toThrow("cancelled");
    expect(anthropicAbort).toHaveBeenCalledOnce();

    const googleController = new AbortController();
    const googleReturn = vi.fn(async () => ({ done: true, value: undefined }));
    let resolveGoogle!: (value: IteratorResult<unknown>) => void;
    let startedGoogle!: () => void;
    const googleStarted = new Promise<void>((resolve) => (startedGoogle = resolve));
    sdk.googleStream.mockResolvedValueOnce({
      [Symbol.asyncIterator]() {
        return {
          next: () => {
            startedGoogle();
            return new Promise<IteratorResult<unknown>>((resolve) => (resolveGoogle = resolve));
          },
          return: googleReturn,
        };
      },
    });
    const google = createGoogleAdapter().converseStream({ ...request, signal: googleController.signal });
    const googleNext = google.next();
    await googleStarted;
    googleController.abort(new Error("cancelled"));
    resolveGoogle({ done: true, value: undefined });
    await expect(googleNext).rejects.toThrow("cancelled");
    expect(googleReturn).toHaveBeenCalled();
  });

  it("does not invent usage when an OpenAI-compatible provider omits it", async () => {
    sdk.openai.mockResolvedValueOnce({ choices: [{ message: { content: "Hi" }, finish_reason: "stop" }] });
    const adapter = createOpenAIAdapter();
    expect((await adapter.converse(request)).totalTokens).toBeUndefined();
    sdk.openai.mockResolvedValueOnce(chunks([{ choices: [{ delta: { content: "Hi" }, finish_reason: "stop" }] }]));
    expect((await Array.fromAsync(adapter.converseStream(request))).some((event) => event.type === "usage")).toBe(
      false,
    );
  });
});
