import type { ConverseFn, ConverseMessage, ToolSpec } from "../core/types";

export type ConverseStreamEvent =
  | { type: "thinking"; delta: string }
  | { type: "text"; delta: string }
  | {
      type: "tool_use";
      toolUseId: string;
      name: string;
      input: Record<string, unknown>;
      /** Gemini thought signature to echo back with this call in history. */
      thoughtSignature?: string;
    }
  | { type: "stop"; reason: string }
  | {
      type: "usage";
      totalTokens: number;
      /** Prompt tokens, including any read from or written to the provider cache. */
      inputTokens?: number;
      outputTokens?: number;
      /** Prompt tokens served from the provider cache. */
      cachedTokens?: number;
    };

export interface LlmAdapter {
  converse: ConverseFn;
  converseStream(req: {
    messages: ConverseMessage[];
    system: string;
    /** The system prompt stays the same across steps, so providers may cache it. */
    cacheSystem?: boolean;
    toolSpecs: ToolSpec[];
    forceToolUse?: boolean;
    signal?: AbortSignal;
  }): AsyncGenerator<ConverseStreamEvent>;
}
