import OpenAI from "openai";
import type { ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions";
import type { ContentBlock, ConverseMessage, ToolSpec } from "../core/types";
import { createThinkTagSplitter, stripThinkTags } from "./think-tags";
import type { ConverseStreamEvent, LlmAdapter } from "./types";

function toOpenAIMessages(messages: ConverseMessage[], system: string): ChatCompletionMessageParam[] {
  const out: ChatCompletionMessageParam[] = [{ role: "system", content: system }];

  for (const m of messages) {
    if (m.role === "user") {
      for (const block of m.content) {
        if (block.toolResult) {
          out.push({
            role: "tool",
            tool_call_id: block.toolResult.toolUseId,
            content: JSON.stringify(block.toolResult.content.map((c) => c.json)),
          });
        } else if (block.text) {
          out.push({ role: "user", content: block.text });
        }
      }
    } else {
      const textParts = m.content
        .filter((b) => b.text)
        .map((b) => b.text ?? "")
        .join("");
      const toolCalls = m.content.flatMap(({ toolUse }) =>
        toolUse
          ? [
              {
                id: toolUse.toolUseId,
                type: "function" as const,
                function: { name: toolUse.name, arguments: JSON.stringify(toolUse.input) },
              },
            ]
          : [],
      );

      out.push({
        role: "assistant",
        content: textParts || null,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      });
    }
  }

  return out;
}

function toOpenAITools(specs: ToolSpec[]): ChatCompletionTool[] {
  return specs.map((s) => ({
    type: "function",
    function: {
      name: s.name,
      description: s.description,
      parameters: s.inputSchema.json,
    },
  }));
}

export function createOpenAIAdapter(): LlmAdapter {
  let client: OpenAI | undefined;

  const getClient = () => {
    client ??= new OpenAI({
      baseURL: process.env.LLM_BASE_URL || "http://localhost:11434/v1",
      apiKey: process.env.LLM_API_KEY || "unused",
    });
    return client;
  };

  const getModel = () => process.env.LLM_MODEL || "llama3.1";

  const converse = async ({
    messages,
    system,
    toolSpecs,
    signal,
  }: {
    messages: ConverseMessage[];
    system: string;
    toolSpecs: ToolSpec[];
    signal?: AbortSignal;
  }) => {
    signal?.throwIfAborted();
    const res = await getClient().chat.completions.create(
      {
        model: getModel(),
        messages: toOpenAIMessages(messages, system),
        tools: toolSpecs.length ? toOpenAITools(toolSpecs) : undefined,
        parallel_tool_calls: toolSpecs.length > 0 ? true : undefined,
      },
      { signal },
    );
    signal?.throwIfAborted();

    const choice = res.choices[0];
    const content: ContentBlock[] = [];

    if (choice.message.content) {
      const text = stripThinkTags(choice.message.content);
      if (text) content.push({ text });
    }
    if (choice.message.tool_calls) {
      for (const tc of choice.message.tool_calls) {
        if (tc.type !== "function") continue;
        let input: Record<string, unknown> = {};
        try {
          input = JSON.parse(tc.function.arguments || "{}");
        } catch {
          /* pass */
        }
        content.push({
          toolUse: { toolUseId: tc.id, name: tc.function.name, input },
        });
      }
    }

    const stopReason = choice.finish_reason === "tool_calls" ? "tool_use" : "end_turn";
    return { stopReason, message: { role: "assistant" as const, content }, totalTokens: res.usage?.total_tokens };
  };

  async function* converseStream(req: {
    messages: ConverseMessage[];
    system: string;
    toolSpecs: ToolSpec[];
    forceToolUse?: boolean;
    signal?: AbortSignal;
  }): AsyncGenerator<ConverseStreamEvent> {
    req.signal?.throwIfAborted();
    const tools = req.toolSpecs.length ? toOpenAITools(req.toolSpecs) : undefined;
    const stream = await getClient().chat.completions.create(
      {
        model: getModel(),
        messages: toOpenAIMessages(req.messages, req.system),
        tools,
        parallel_tool_calls: !!tools,
        // Force the first turn to call a tool so the model can't answer from
        // memory. Later turns revert to auto (called by loop.ts after a nudge).
        ...(req.forceToolUse && tools ? { tool_choice: "required" as const } : {}),
        stream: true,
        stream_options: { include_usage: true },
      },
      { signal: req.signal },
    );

    let totalTokens: number | undefined;
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    let cachedTokens: number | undefined;
    const toolCalls = new Map<number, { id: string; name: string; args: string }>();
    // Reclassifies inline <think>…</think> in content as thinking; buffers
    // partial tags across chunk boundaries so a split tag never leaks.
    const splitter = createThinkTagSplitter();

    for await (const chunk of stream) {
      req.signal?.throwIfAborted();
      totalTokens = chunk.usage?.total_tokens ?? totalTokens;
      if (chunk.usage) {
        inputTokens = chunk.usage.prompt_tokens;
        outputTokens = chunk.usage.completion_tokens;
        cachedTokens = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
      }
      const delta = chunk.choices[0]?.delta;
      if (!delta) continue;

      // Reasoning tokens (provider-dependent field)
      const reasoning =
        (delta as Record<string, unknown>).reasoning_content ?? (delta as Record<string, unknown>).reasoning;
      if (typeof reasoning === "string" && reasoning) {
        yield { type: "thinking", delta: reasoning };
      }

      if (delta.content) {
        yield* splitter.push(delta.content);
      }

      if (delta.tool_calls) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index;
          let entry = toolCalls.get(idx);
          if (!entry) {
            entry = { id: tc.id || "", name: tc.function?.name || "", args: "" };
            toolCalls.set(idx, entry);
          }
          if (tc.id) entry.id = tc.id;
          if (tc.function?.name) entry.name = tc.function.name;
          if (tc.function?.arguments) entry.args += tc.function.arguments;
        }
      }

      const finishReason = chunk.choices[0]?.finish_reason;
      if (finishReason) {
        yield* splitter.flush();
        for (const [, tc] of toolCalls) {
          let input: Record<string, unknown> = {};
          try {
            input = JSON.parse(tc.args || "{}");
          } catch {
            /* pass */
          }
          yield { type: "tool_use", toolUseId: tc.id, name: tc.name, input };
        }
        toolCalls.clear();

        const reason = finishReason === "tool_calls" ? "tool_use" : "end_turn";
        yield { type: "stop", reason };
      }
    }
    req.signal?.throwIfAborted();
    if (totalTokens !== undefined) yield { type: "usage", totalTokens, inputTokens, outputTokens, cachedTokens };
  }

  return { converse, converseStream };
}
