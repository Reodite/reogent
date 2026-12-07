import { randomUUID } from "node:crypto";
import type { EnqueuedTask, Meilisearch } from "meilisearch";
import type { DatasetModule, DataWriter } from "./core/types";
import { recordIndexFreshness } from "./freshness";
import { positiveIntegerEnv } from "./resource-limits";

const TASK_TIMEOUT_MS = 300_000;
const TASK_POLL_MS = 100;

/** Result of enqueueing one batch, kept as a value so a later failure cannot surface as an unhandled rejection. */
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
}

/** Meilisearch IDs must be alphanumeric, hyphens, or underscores only. */
export function sanitizeMeiliId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_");
}

/**
 * Indexes datasets sequentially and atomically swaps complete replacement snapshots.
 * Checks Meilisearch tasks, removes temporary indexes, and aggregates failures after attempting other indexes.
 * Keeps several document batches in flight per index so Meilisearch batches consecutive additions
 * instead of committing once per batch.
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
    const result = await search.tasks.waitForTask((await task).taskUid, {
      timeout: TASK_TIMEOUT_MS,
      interval: TASK_POLL_MS,
    });
    if (result.status !== "succeeded") {
      throw new Error(`Task ${result.uid} ${result.status}: ${result.error?.message ?? "No error details"}`, {
        cause: result.error,
      });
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
      const target = idx.replace ? `${idx.index}__${randomUUID()}` : idx.index;
      let temporaryCreated = false;
      try {
        if (idx.replace) {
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

        const drain = async () => {
          while (inFlight.length > 0) await settleOldest();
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

        for await (const raw of idx.read(store)) {
          const t = idx.transform(raw);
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
        await drain();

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
        log(`${idx.index}: indexed ${count} docs`);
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
