import Anthropic from "@anthropic-ai/sdk";
import type { ContentBlock, ConverseMessage, ToolSpec } from "../core/types";
import type { ConverseStreamEvent, LlmAdapter } from "./types";
import { UsageReporter } from "./usage";

type AnthropicMessage = Anthropic.MessageParam;
type AnthropicContent = Anthropic.ContentBlockParam;
type AnthropicTool = Anthropic.Tool;

function toAnthropicMessages(messages: ConverseMessage[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];

  for (const m of messages) {
    if (m.role === "user") {
      const content: AnthropicContent[] = [];
      for (const block of m.content) {
        if (block.toolResult) {
          content.push({
            type: "tool_result",
            tool_use_id: block.toolResult.toolUseId,
            content: JSON.stringify(block.toolResult.content.map((c) => c.json)),
            ...(block.toolResult.status === "error" ? { is_error: true } : {}),
          });
        } else if (block.text) {
          content.push({ type: "text", text: block.text });
        }
      }
      out.push({ role: "user", content });
    } else {
      const content: AnthropicContent[] = [];
      for (const block of m.content) {
        if (block.text) {
          content.push({ type: "text", text: block.text });
        } else if (block.toolUse) {
          content.push({
            type: "tool_use",
            id: block.toolUse.toolUseId,
            name: block.toolUse.name,
            input: block.toolUse.input,
          });
        }
      }
      out.push({ role: "assistant", content });
    }
  }

  return out;
}

/** Puts a cache breakpoint on the conversation's last block, so each step of a tool loop
 * reads the earlier steps from cache and pays full price only for the new tail, and a second
 * one where the next request will find a cache entry. Anthropic looks back only about 20
 * blocks from a breakpoint for an earlier entry, and a step with many parallel calls adds
 * more than that. With the tools and system breakpoints this makes Anthropic's four. */
function withCachedTail(messages: AnthropicMessage[]): AnthropicMessage[] {
  const lastIndex = messages.length - 1;
  const last = messages[lastIndex];
  if (!last || typeof last.content === "string" || last.content.length === 0) return messages;
  const out = [...messages];
  const mark = (index: number, block: number) => {
    const message = out[index];
    if (typeof message.content === "string" || !message.content[block]) return;
    const content = [...message.content];
    content[block] = { ...content[block], cache_control: { type: "ephemeral" } } as AnthropicContent;
    out[index] = { ...message, content };
  };
  if (last.content.some((block) => block.type === "tool_result")) {
    // A tool step added the assistant's calls and these results: the previous request ended
    // just before them, and its tail is already cached.
    const previous = out[lastIndex - 2];
    if (previous && typeof previous.content !== "string") mark(lastIndex - 2, previous.content.length - 1);
  } else if (last.content.length > 1) {
    // A new question ends with the turn's context note, which later turns replay without:
    // the block before the note is where the next turn's request stops matching this one.
    mark(lastIndex, last.content.length - 2);
  }
  mark(lastIndex, last.content.length - 1);
  return out;
}

function toAnthropicTools(specs: ToolSpec[]): AnthropicTool[] {
  return specs.map((s, i) => ({
    name: s.name,
    description: s.description,
    input_schema: s.inputSchema.json as Anthropic.Tool["input_schema"],
    ...(i === specs.length - 1 ? { cache_control: { type: "ephemeral" as const } } : {}),
  }));
}

function totalTokens(usage: Anthropic.Usage | undefined): number | undefined {
  if (!usage) return undefined;
  return (
    usage.input_tokens +
    usage.output_tokens +
    (usage.cache_creation_input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0)
  );
}

export function createAnthropicAdapter(): LlmAdapter {
  let client: Anthropic | undefined;

  const getClient = () => {
    client ??= new Anthropic({
      apiKey: process.env.LLM_API_KEY || "",
      baseURL: process.env.LLM_BASE_URL || undefined,
    });
    return client;
  };

  const getModel = () => process.env.LLM_MODEL || "claude-sonnet-4-20250514";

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
    const res = await getClient().messages.create(
      {
        model: getModel(),
        max_tokens: 16384,
        system,
        messages: toAnthropicMessages(messages),
        ...(toolSpecs.length ? { tools: toAnthropicTools(toolSpecs) } : {}),
      },
      { signal },
    );
    signal?.throwIfAborted();

    const content: ContentBlock[] = [];
    for (const block of res.content) {
      if (block.type === "text") {
        content.push({ text: block.text });
      } else if (block.type === "tool_use") {
        content.push({
          toolUse: {
            toolUseId: block.id,
            name: block.name,
            input: block.input as Record<string, unknown>,
          },
        });
      }
    }

    const stopReason = res.stop_reason === "tool_use" ? "tool_use" : "end_turn";
    return { stopReason, message: { role: "assistant" as const, content }, totalTokens: totalTokens(res.usage) };
  };

  async function* converseStream(req: {
    messages: ConverseMessage[];
    system: string;
    cacheSystem?: boolean;
    toolSpecs: ToolSpec[];
    signal?: AbortSignal;
  }): AsyncGenerator<ConverseStreamEvent> {
    req.signal?.throwIfAborted();
    const stream = getClient().messages.stream(
      {
        model: getModel(),
        max_tokens: 16384,
        // Cache the fixed prefix (tools, then a system prompt that doesn't change between steps)
        // so later steps and turns reuse it. A changing prompt would only pay for cache writes.
        // The same callers append to one conversation, so its tail is cached too.
        system: req.cacheSystem
          ? [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }]
          : req.system,
        messages: req.cacheSystem
          ? withCachedTail(toAnthropicMessages(req.messages))
          : toAnthropicMessages(req.messages),
        ...(req.toolSpecs.length ? { tools: toAnthropicTools(req.toolSpecs) } : {}),
      },
      { signal: req.signal },
    );

    let currentToolId = "";
    let currentToolName = "";
    let currentToolInput = "";
    // Usage is reported as it arrives, so a step stopped part way still counts what it used.
    const usage = new UsageReporter();
    const known = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
    const reportUsage = (next: {
      input_tokens?: number | null;
      output_tokens?: number | null;
      cache_creation_input_tokens?: number | null;
      cache_read_input_tokens?: number | null;
    }) => {
      known.input = next.input_tokens ?? known.input;
      known.output = next.output_tokens ?? known.output;
      known.cacheWrite = next.cache_creation_input_tokens ?? known.cacheWrite;
      known.cacheRead = next.cache_read_input_tokens ?? known.cacheRead;
      const input = known.input + known.cacheWrite + known.cacheRead;
      return usage.report({
        totalTokens: input + known.output,
        inputTokens: input,
        outputTokens: known.output,
        cachedTokens: known.cacheRead,
      });
    };

    try {
      for await (const event of stream) {
        req.signal?.throwIfAborted();
        if (event.type === "message_start" || event.type === "message_delta") {
          const reported = reportUsage(event.type === "message_start" ? event.message.usage : event.usage);
          if (reported) yield reported;
        } else if (event.type === "content_block_start") {
          const block = event.content_block;
          if (block.type === "thinking") {
            // Thinking block start; deltas follow
          } else if (block.type === "tool_use") {
            currentToolId = block.id;
            currentToolName = block.name;
            currentToolInput = "";
          }
        } else if (event.type === "content_block_delta") {
          const delta = event.delta;
          if (delta.type === "thinking_delta") {
            yield { type: "thinking", delta: delta.thinking };
          } else if (delta.type === "text_delta") {
            yield { type: "text", delta: delta.text };
          } else if (delta.type === "input_json_delta") {
            currentToolInput += delta.partial_json;
          }
        } else if (event.type === "content_block_stop") {
          if (currentToolId) {
            let input: Record<string, unknown> = {};
            try {
              input = JSON.parse(currentToolInput || "{}");
            } catch {
              /* pass */
            }
            yield { type: "tool_use", toolUseId: currentToolId, name: currentToolName, input };
            currentToolId = "";
            currentToolName = "";
            currentToolInput = "";
          }
        } else if (event.type === "message_stop") {
          const msg = await stream.finalMessage();
          const reported = msg.usage ? reportUsage(msg.usage) : undefined;
          if (reported) yield reported;
          const reason = msg.stop_reason === "tool_use" ? "tool_use" : "end_turn";
          yield { type: "stop", reason };
        }
      }
      req.signal?.throwIfAborted();
    } finally {
      if (req.signal?.aborted) stream.abort();
    }
  }

  return { converse, converseStream };
}
