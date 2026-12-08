import { createHash, randomUUID } from "node:crypto";
import type { EnqueuedTask, Meilisearch } from "meilisearch";
import type { DatasetModule, DataWriter, IndexDef } from "./core/types";
import { recordIndexFreshness } from "./freshness";
import { positiveIntegerEnv } from "./resource-limits";

/** A batch result held as a value, so a failure surfaces when its turn comes and is not an unhandled rejection. */
type EnqueueResult = { ok: true; task: EnqueuedTask } | { ok: false; error: unknown };

/** Per-task wait budget. Segment merges at the end of a large build run for minutes. */
export const TASK_TIMEOUT_MS = 30 * 60_000;

export type IngestProgress =
  | { type: "index-start"; index: string; position: number; total: number }
  | { type: "documents"; index: string; count: number }
  | { type: "index-complete"; index: string; count: number }
  | { type: "index-failed"; index: string }
  | {
      type: "diff";
      index: string;
      added: number;
      changed: number;
      unchanged: number;
      deleted: number;
      rebuild: boolean;
    };

/** What an existing live index holds compared with the source it is built from. */
export interface IndexDiff {
  added: number;
  changed: number;
  unchanged: number;
  deleted: number;
  /** True when staging a complete snapshot costs less than updating the live index in place. */
  rebuild: boolean;
}

export interface IngestOptions {
  onProgress?: (progress: IngestProgress) => void;
  onLog?: (message: string) => void;
  onError?: (message: string) => void;
  /** Compares the source with the live indexes and reports the work a run would do, without writing. */
  diffOnly?: boolean;
  /** Stages and swaps a complete snapshot for every index instead of updating changed documents in place. */
  rebuild?: boolean;
}

/**
 * Share of the live index that may change before a full snapshot rebuild replaces in-place updates.
 * Above this point every document is reindexed either way, so the swap stops trading atomic
 * visibility for less work.
 */
export const REBUILD_CHANGED_FRACTION = 0.5;

/** Documents read per request while comparing the live index with the source. */
const DIFF_PAGE_SIZE = 1000;

/** Document ids per delete request while removing documents whose source rows disappeared. */
const DELETE_BATCH_SIZE = 10_000;

/** Bytes per document batch. Larger payloads cut the number of batches Meilisearch has to merge. */
export const DEFAULT_INGEST_BATCH_BYTES = 64 * 1024 * 1024;

/** Bytes of queued batches allowed before waiting, so the indexing queue stays fed. */
export const DEFAULT_INGEST_INFLIGHT_BYTES = 512 * 1024 * 1024;

/** Wall-clock milliseconds spent in each named phase of one index. */
interface IndexTiming {
  reading: number;
  diff: number;
  waiting: number;
}

/** Seconds at one decimal place for the per-index timing line. */
function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

/** Meilisearch IDs must be alphanumeric, hyphens, or underscores only. */
export function sanitizeMeiliId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_");
}

/**
 * Renders a number at a precision Meilisearch preserves. It stores and returns floats with a
 * last-digit wobble (e.g. a coordinate comes back as `-123.25029136823764` instead of
 * `-123.25029136823763`), which would otherwise mark every float-bearing document as changed.
 */
function canonicalNumber(value: number): string {
  if (!Number.isFinite(value)) return "null";
  return String(Number(value.toPrecision(12)));
}

/** Serializes a value with sorted keys, so equal documents hash equally regardless of field order. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, field]) => field !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, field]) => `${JSON.stringify(key)}:${canonicalJson(field)}`).join(",")}}`;
  }
  if (typeof value === "number") return canonicalNumber(value);
  return JSON.stringify(value) ?? "null";
}

/** SHA-256 over the fields that decide whether a document changed, skipping bulky derived copies. */
export function documentDigest(document: Record<string, unknown>, exclude: string[] = []): string {
  const comparable =
    exclude.length > 0
      ? Object.fromEntries(Object.entries(document).filter(([key]) => !exclude.includes(key)))
      : document;
  return createHash("sha256").update(canonicalJson(comparable)).digest("hex");
}

/** True when a client error carries a Meilisearch error code. */
function hasMeiliCode(error: unknown, code: string): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return typeof cause === "object" && cause !== null && "code" in cause && (cause as { code?: unknown }).code === code;
}

function documentLine(name: string, diff: IndexDiff, rebuild: boolean): string {
  const action = rebuild ? "full rebuild" : "incremental update";
  return `${name}: ${diff.added} new, ${diff.changed} changed, ${diff.unchanged} unchanged, ${diff.deleted} deleted; ${action}`;
}

/**
 * Indexes datasets sequentially. A run compares each live index with its source first: small
 * changes update only new and changed documents in place and delete documents whose source rows
 * disappeared, while a large change stages a complete snapshot and swaps it in atomically.
 * Checks every Meilisearch task, removes temporary indexes, and aggregates failures after
 * attempting other indexes. Keeps several document batches queued per index.
 */
export async function runIngest(
  modules: DatasetModule[],
  search: Meilisearch,
  store: DataWriter,
  options: IngestOptions = {},
): Promise<void> {
  const batchTargetBytes = positiveIntegerEnv("INGEST_BATCH_BYTES", DEFAULT_INGEST_BATCH_BYTES);
  const maxRequestBytes = positiveIntegerEnv("INGEST_MAX_REQUEST_BYTES", 100_000_000);
  const inFlightLimitBytes = positiveIntegerEnv("INGEST_INFLIGHT_BYTES", DEFAULT_INGEST_INFLIGHT_BYTES);
  if (batchTargetBytes > maxRequestBytes) {
    throw new Error("INGEST_BATCH_BYTES must not exceed INGEST_MAX_REQUEST_BYTES");
  }
  const failures: Error[] = [];
  const indices = modules.flatMap((module) => module.indices);
  let position = 0;
  let timing: IndexTiming | undefined;
  const log = (message: string) => {
    try {
      if (options.onLog) options.onLog(message);
      else console.log(message);
    } catch {
      // Logging must not interrupt indexing.
    }
  };
  const reportError = (message: string) => {
    try {
      if (options.onError) options.onError(message);
      else console.error(message);
    } catch {
      // Error reporting must not interrupt indexing.
    }
  };
  const reportProgress = (progress: IngestProgress) => {
    try {
      options.onProgress?.(progress);
    } catch {
      // Progress reporting must not interrupt indexing.
    }
  };
  const waitForTask = async (task: EnqueuedTask | Promise<EnqueuedTask>) => {
    const started = performance.now();
    try {
      const result = await search.tasks.waitForTask((await task).taskUid, {
        timeout: TASK_TIMEOUT_MS,
        interval: 100,
      });
      if (result.status !== "succeeded") {
        throw new Error(`Task ${result.uid} ${result.status}: ${result.error?.message ?? "No error details"}`, {
          cause: result.error,
        });
      }
    } finally {
      if (timing) timing.waiting += performance.now() - started;
    }
  };

  /** Deletes staging indexes that an interrupted run left behind for a replacement index. */
  const removeStaleStaging = async (name: string) => {
    const prefix = `${name}__`;
    const stale: string[] = [];
    for (let offset = 0; ;) {
      const page = await search.getRawIndexes({ limit: 1000, offset });
      for (const { uid } of page.results) if (uid.startsWith(prefix)) stale.push(uid);
      offset += page.results.length;
      if (page.results.length === 0 || offset >= page.total) break;
    }
    for (const uid of stale) {
      await waitForTask(search.deleteIndex(uid));
      log(`${name}: removed stale staging index ${uid}`);
    }
  };

  const ensureIndex = async (name: string) => {
    try {
      await waitForTask(search.createIndex(name, { primaryKey: "id" }));
      log(`${name}: created index`);
    } catch (e) {
      if (!hasMeiliCode(e, "index_already_exists")) throw e;
    }
  };

  const configureSettings = async (index: ReturnType<Meilisearch["index"]>, idx: IndexDef) => {
    await waitForTask(
      index.updateSettings({
        searchableAttributes: idx.settings.searchableAttributes,
        filterableAttributes: idx.settings.filterableAttributes,
        sortableAttributes: idx.settings.sortableAttributes,
      }),
    );
  };

  /**
   * Reads the live index's ids and comparison digests. Returns null when the index does not exist,
   * which forces a rebuild. Bulky fields declared by `diffExclude` stay out of the comparison.
   *
   * The requested fields come from the index-wide field distribution. A sample document would miss
   * fields that only some documents carry, and every such document would look changed on each run.
   */
  const readLive = async (idx: IndexDef): Promise<Map<string, string> | null> => {
    const index = search.index(idx.index);
    const exclude = idx.diffExclude ?? [];
    let fields: string[] | undefined;
    try {
      if (exclude.length > 0) {
        const { fieldDistribution } = await index.getStats();
        fields = Object.keys(fieldDistribution ?? {}).filter((key) => !exclude.includes(key));
        // A server without a field distribution reads whole documents instead of guessing fields.
        if (fields.length === 0) fields = undefined;
      }
      const live = new Map<string, string>();
      for (let offset = 0; ;) {
        const page = await index.getDocuments<Record<string, unknown>>({
          limit: DIFF_PAGE_SIZE,
          offset,
          ...(fields ? { fields } : {}),
        });
        for (const document of page.results) {
          live.set(String(document.id), documentDigest(document, exclude));
        }
        offset += page.results.length;
        if (page.results.length === 0 || offset >= page.total) break;
      }
      return live;
    } catch (e) {
      if (hasMeiliCode(e, "index_not_found")) return null;
      throw e;
    }
  };

  /**
   * Compares the live index with the source. Reads the source once, so the caller can reuse the
   * changed and deleted ids for the write pass.
   */
  const diffIndex = async (
    idx: IndexDef,
  ): Promise<{ diff: IndexDiff; pending: Set<string>; deleted: string[]; sourceCount: number }> => {
    const live = await readLive(idx);
    const pending = new Set<string>();
    const sourceIds = new Set<string>();
    let added = 0;
    let changed = 0;
    let unchanged = 0;
    const exclude = idx.diffExclude ?? [];
    for await (const raw of idx.read(store)) {
      const t = idx.transform(raw);
      if (!t) continue;
      const id = sanitizeMeiliId(t.id);
      if (sourceIds.has(id)) continue;
      sourceIds.add(id);
      const digest = documentDigest({ ...t.doc, id }, exclude);
      const previous = live?.get(id);
      if (previous === undefined) {
        added++;
        pending.add(id);
      } else if (previous === digest) {
        unchanged++;
      } else {
        changed++;
        pending.add(id);
      }
    }
    if (!live)
      return {
        diff: { added, changed, unchanged, deleted: 0, rebuild: true },
        pending,
        deleted: [],
        sourceCount: sourceIds.size,
      };
    const deleted = [...live.keys()].filter((id) => !sourceIds.has(id));
    const changedShare = (added + changed + deleted.length) / Math.max(live.size, 1);
    return {
      diff: { added, changed, unchanged, deleted: deleted.length, rebuild: changedShare >= REBUILD_CHANGED_FRACTION },
      pending,
      deleted,
      sourceCount: sourceIds.size,
    };
  };

  /** Streams the source and sends the documents selected by `include`, batching by serialized bytes. */
  const writeDocuments = async (
    index: ReturnType<Meilisearch["index"]>,
    idx: IndexDef,
    include: (id: string) => boolean,
    phases: IndexTiming,
  ): Promise<number> => {
    let batch: Record<string, unknown>[] = [];
    let batchBytes = 2;
    let count = 0;
    const inFlight: { bytes: number; count: number; enqueued: Promise<EnqueueResult> }[] = [];
    let inFlightBytes = 0;

    // Settles the oldest batch, which keeps failures reported in enqueue order.
    const settleOldest = async () => {
      const oldest = inFlight.shift();
      if (!oldest) return;
      inFlightBytes -= oldest.bytes;
      const result = await oldest.enqueued;
      if (!result.ok) throw result.error;
      await waitForTask(result.task);
      reportProgress({ type: "documents", index: idx.index, count: oldest.count });
    };

    const flush = async () => {
      if (batch.length === 0) return;
      const bytes = batchBytes;
      const enqueued = (async (): Promise<EnqueueResult> => {
        try {
          return { ok: true, task: await index.addDocuments(batch) };
        } catch (error) {
          return { ok: false, error };
        }
      })();
      batch = [];
      batchBytes = 2;
      inFlight.push({ bytes, count, enqueued });
      inFlightBytes += bytes;
      if (inFlightBytes >= inFlightLimitBytes) await settleOldest();
    };

    const source = idx.read(store)[Symbol.asyncIterator]();
    for (;;) {
      const readStarted = performance.now();
      const next = await source.next();
      if (next.done) {
        phases.reading += performance.now() - readStarted;
        break;
      }
      const t = idx.transform(next.value);
      phases.reading += performance.now() - readStarted;
      if (!t) continue;
      // The sanitized id must win the spread: several docs carry their own
      // `id` field (events use "events.ubc.ca?id=N") which would otherwise
      // override the sanitized primary key and make Meilisearch reject the
      // batch with an invalid-document-identifier error.
      const document = { ...t.doc, id: sanitizeMeiliId(t.id) };
      if (!include(document.id as string)) continue;
      const documentBytes = Buffer.byteLength(JSON.stringify(document), "utf8");
      if (documentBytes + 2 > maxRequestBytes) {
        throw new Error(
          `document ${document.id} requires ${documentBytes + 2} bytes, exceeding INGEST_MAX_REQUEST_BYTES (${maxRequestBytes})`,
        );
      }
      const separatorBytes = batch.length > 0 ? 1 : 0;
      if (batch.length > 0 && batchBytes + separatorBytes + documentBytes > batchTargetBytes) await flush();
      batchBytes += (batch.length > 0 ? 1 : 0) + documentBytes;
      batch.push(document);
      count++;
    }
    await flush();
    while (inFlight.length > 0) await settleOldest();
    return count;
  };

  const deleteDocuments = async (index: ReturnType<Meilisearch["index"]>, ids: string[]) => {
    for (let start = 0; start < ids.length; start += DELETE_BATCH_SIZE) {
      await waitForTask(index.deleteDocuments(ids.slice(start, start + DELETE_BATCH_SIZE)));
    }
  };

  /** Fails the index when the live document count disagrees with the source, so nothing is silently dropped. */
  const verifyPublished = async (name: string, expected: number) => {
    const stats = await search.index(name).getStats();
    if (stats.numberOfDocuments !== expected) {
      throw new Error(
        `live index holds ${stats.numberOfDocuments} documents but the source has ${expected}; nothing was removed to hide the difference`,
      );
    }
  };

  for (const module of modules) {
    for (const idx of module.indices) {
      position++;
      reportProgress({ type: "index-start", index: idx.index, position, total: indices.length });
      const phases: IndexTiming = { reading: 0, diff: 0, waiting: 0 };
      timing = phases;
      const indexStarted = performance.now();
      const diffStarted = performance.now();
      let plan: Awaited<ReturnType<typeof diffIndex>>;
      try {
        plan = await diffIndex(idx);
      } catch (e) {
        phases.diff += performance.now() - diffStarted;
        reportProgress({ type: "index-failed", index: idx.index });
        const error = new Error(`${idx.index}: failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
        failures.push(error);
        reportError(error.message);
        continue;
      }
      phases.diff += performance.now() - diffStarted;

      if (options.diffOnly) {
        reportProgress({ type: "diff", index: idx.index, ...plan.diff });
        log(`${documentLine(idx.index, plan.diff, plan.diff.rebuild)} (diff ${seconds(phases.diff)})`);
        reportProgress({ type: "index-complete", index: idx.index, count: 0 });
        continue;
      }

      const rebuild = options.rebuild === true || plan.diff.rebuild;
      const target = idx.replace && rebuild ? `${idx.index}__${randomUUID()}` : idx.index;
      let temporaryCreated = false;
      try {
        if (rebuild && idx.replace) {
          await removeStaleStaging(idx.index);
          await waitForTask(search.createIndex(target, { primaryKey: "id" }));
          temporaryCreated = true;
        } else {
          await ensureIndex(target);
        }

        const index = search.index(target);
        await configureSettings(index, idx);

        const count = rebuild
          ? await writeDocuments(index, idx, () => true, phases)
          : plan.pending.size === 0
            ? 0
            : await writeDocuments(index, idx, (id) => plan.pending.has(id), phases);

        if (idx.derive) {
          await idx.derive(store);
          log(`${idx.index}: derived artifacts written`);
        }
        if (rebuild && idx.replace) {
          await ensureIndex(idx.index);
          await waitForTask(search.swapIndexes([{ indexes: [idx.index, target], rename: false }]));
        } else if (plan.deleted.length > 0) {
          await deleteDocuments(index, plan.deleted);
        }

        await verifyPublished(idx.index, plan.sourceCount);

        // Freshness describes the completed snapshot; cleanup errors do not roll it back.
        await recordIndexFreshness(idx.index);
        reportProgress({ type: "index-complete", index: idx.index, count });
        log(
          `${documentLine(idx.index, plan.diff, rebuild)}; indexed ${count} docs in ${seconds(performance.now() - indexStarted)} (reading ${seconds(phases.reading)}, diff ${seconds(phases.diff)}, waiting ${seconds(phases.waiting)})`,
        );
      } catch (e) {
        reportProgress({ type: "index-failed", index: idx.index });
        const error = new Error(`${idx.index}: failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
        failures.push(error);
        reportError(error.message);
      } finally {
        if (temporaryCreated) {
          try {
            await waitForTask(search.deleteIndex(target));
          } catch (e) {
            const error = new Error(
              `${idx.index}: cleanup failed for ${target}: ${e instanceof Error ? e.message : String(e)}`,
              { cause: e },
            );
            failures.push(error);
            reportError(error.message);
          }
        }
      }
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, "Ingest failed");
}
