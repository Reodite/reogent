// Core types shared by the agent loop, dataset modules, and API handlers.

import type { ChatMessage } from "@/src/shared/types";
import type { FeatureCollection } from "geojson";
import type { Meilisearch } from "meilisearch";

export type { ActivityBlock, ChatMessage, SessionPage, SessionSummary, ToolCall } from "@/src/shared/types";

export interface ChatRequest {
  session_id?: string;
  messages: ChatMessage[];
}

// LLM message shapes

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: { json: Record<string, unknown> };
}

export interface ContentBlock {
  text?: string;
  toolUse?: {
    toolUseId: string;
    name: string;
    input: Record<string, unknown>;
    /** Gemini reasoning signature that must be echoed back with the call. */
    thoughtSignature?: string;
  };
  toolResult?: { toolUseId: string; name?: string; content: { json: unknown }[]; status?: "error" };
}

export interface ConverseMessage {
  role: "user" | "assistant";
  content: ContentBlock[];
}

export type ConverseFn = (req: {
  messages: ConverseMessage[];
  system: string;
  toolSpecs: ToolSpec[];
  signal?: AbortSignal;
}) => Promise<{ stopReason: string; message: ConverseMessage; totalTokens?: number }>;

// Dataset module system

export interface DataReader {
  getJson(key: string): Promise<unknown>;
  getText(key: string): Promise<string>;
  /** Lists immediate entry names within a dataset directory. */
  list(key: string): Promise<string[]>;
}

export interface DataWriter extends DataReader {
  putJson(key: string, value: unknown): Promise<void>;
}

/** Search client passed to tool execute functions. */
export type SearchClient = Meilisearch;

// biome-ignore lint/suspicious/noExplicitAny: raw rows are dataset-specific
export interface IndexDef<TRaw = any> {
  index: string;
  /** Atomically replaces the complete snapshot instead of upserting documents. */
  replace?: boolean;
  /**
   * Fields left out of the incremental change digest. Use for bulky derived copies of other
   * fields, so a diff compares metadata without reading or hashing full document bodies.
   */
  diffExclude?: string[];
  /** Meilisearch index settings: searchableAttributes, filterableAttributes, sortableAttributes. */
  settings: {
    searchableAttributes?: string[];
    filterableAttributes?: string[];
    sortableAttributes?: string[];
  };
  read(store: DataReader): AsyncIterable<TRaw>;
  transform(raw: TRaw): { id: string; doc: Record<string, unknown> | object } | null;
  derive?(store: DataWriter): Promise<void>;
}

export interface ToolDef {
  spec: ToolSpec;
  /**
   * `signal` is the caller's abort signal, e.g. on a tool timeout. The agent passes a `search`
   * whose requests already carry it; a tool uses `signal` itself only to stop before work
   * that is not a Meilisearch request, such as a shared upstream read.
   */
  execute(input: Record<string, unknown>, search: SearchClient, signal?: AbortSignal): Promise<unknown>;
}

export interface GeoArtifact {
  name: string;
  path?: string;
  load?: () => Promise<FeatureCollection>;
}

export interface DatasetModule {
  name: string;
  indices: IndexDef[];
  tools: ToolDef[];
  geo?: GeoArtifact[];
}
