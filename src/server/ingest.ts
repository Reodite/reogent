import { randomUUID } from "node:crypto";
import type { EnqueuedTask, Meilisearch } from "meilisearch";
import type { DatasetModule, DataWriter } from "./core/types";
import { recordIndexFreshness } from "./freshness";
import { positiveIntegerEnv } from "./resource-limits";

/** A batch result held as a value, so a failure surfaces when its turn comes and is not an unhandled rejection. */
type EnqueueResult = { ok: true; task: EnqueuedTask } | { ok: false; error: unknown };

export type IngestProgress =
  | { type: "index-start"; index: string; position: number; total: number }
  | { type: "documents"; index: string; count: number }
  | { type: "index-complete"; index: string; count: number }
  | { type: "index-failed"; index: string };

export interface IngestOptions {
  onProgress?: (progress: IngestProgress) => void;
  onLog?: (message: string) => void;
  onError?: (message: string) => void;
  /** Compares the source with the live indexes and reports the work a run would do, without writing. */
  diffOnly?: boolean;
}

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
 * Indexes datasets sequentially and atomically swaps complete replacement snapshots.
 * Checks Meilisearch tasks, removes temporary indexes, and aggregates failures after attempting other indexes.
 * Keeps several document batches queued per index so Meilisearch indexes them in fewer operations.
 */
export async function runIngest(
  modules: DatasetModule[],
  search: Meilisearch,
  store: DataWriter,
  options: IngestOptions = {},
): Promise<void> {
  const batchTargetBytes = positiveIntegerEnv("INGEST_BATCH_BYTES", 8 * 1024 * 1024);
  const maxRequestBytes = positiveIntegerEnv("INGEST_MAX_REQUEST_BYTES", 100_000_000);
  const inFlightLimitBytes = positiveIntegerEnv("INGEST_INFLIGHT_BYTES", 256 * 1024 * 1024);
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
      const result = await search.tasks.waitForTask((await task).taskUid, { timeout: 300_000, interval: 100 });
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
      const cause = e instanceof Error ? e.cause : null;
      if (typeof cause !== "object" || cause === null || !("code" in cause) || cause.code !== "index_already_exists") {
        throw e;
      }
    }
  };

  for (const module of modules) {
    for (const idx of module.indices) {
      position++;
      reportProgress({ type: "index-start", index: idx.index, position, total: indices.length });
      timing = { reading: 0, diff: 0, waiting: 0 };
      const indexStarted = performance.now();
      const target = idx.replace ? `${idx.index}__${randomUUID()}` : idx.index;
      let temporaryCreated = false;
      try {
        if (idx.replace) {
          await removeStaleStaging(idx.index);
          await waitForTask(search.createIndex(target, { primaryKey: "id" }));
          temporaryCreated = true;
        } else {
          await ensureIndex(target);
        }

        const index = search.index(target);
        await waitForTask(
          index.updateSettings({
            searchableAttributes: idx.settings.searchableAttributes,
            filterableAttributes: idx.settings.filterableAttributes,
            sortableAttributes: idx.settings.sortableAttributes,
          }),
        );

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
          const enqueued = index.addDocuments(batch).then<EnqueueResult>(
            (task) => ({ ok: true, task }),
            (error: unknown) => ({ ok: false, error }),
          );
          batch = [];
          batchBytes = 2;
          inFlight.push({ bytes, count, enqueued });
          inFlightBytes += bytes;
          if (inFlightBytes >= inFlightLimitBytes) await settleOldest();
        };

        const source = idx.read(store);
        for (;;) {
          const readStarted = performance.now();
          const next = await source.next();
          if (next.done) {
            timing.reading += performance.now() - readStarted;
            break;
          }
          const t = idx.transform(next.value);
          timing.reading += performance.now() - readStarted;
          if (!t) continue;
          // The sanitized id must win the spread: several docs carry their own
          // `id` field (events use "events.ubc.ca?id=N") which would otherwise
          // override the sanitized primary key and make Meilisearch reject the
          // batch with an invalid-document-identifier error.
          const document = { ...t.doc, id: sanitizeMeiliId(t.id) };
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

        if (idx.derive) {
          await idx.derive(store);
          log(`${idx.index}: derived artifacts written`);
        }
        if (idx.replace) {
          await ensureIndex(idx.index);
          await waitForTask(search.swapIndexes([{ indexes: [idx.index, target], rename: false }]));
        }

        // Freshness describes the completed snapshot; cleanup errors do not roll it back.
        await recordIndexFreshness(idx.index);
        reportProgress({ type: "index-complete", index: idx.index, count });
        log(
          `${idx.index}: indexed ${count} docs in ${seconds(performance.now() - indexStarted)} (reading ${seconds(timing.reading)}, diff ${seconds(timing.diff)}, waiting ${seconds(timing.waiting)})`,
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
