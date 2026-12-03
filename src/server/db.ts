import mongoose from "mongoose";
import { MAX_TIMER_MS, positiveIntegerEnv } from "./resource-limits";

let connection: Promise<typeof mongoose> | undefined;

/** Connects once to the configured MongoDB deployment. */
export function connectDatabase(): Promise<typeof mongoose> {
  if (!connection) {
    const configuredUri = process.env.MONGODB_URI;
    if (!configuredUri && !process.env.MONGODB_APP_PASSWORD) {
      throw new Error("MONGODB_APP_PASSWORD is required for local MongoDB");
    }
    const uri =
      configuredUri ||
      `mongodb://${encodeURIComponent(process.env.MONGODB_APP_USERNAME ?? "reodite")}:${encodeURIComponent(process.env.MONGODB_APP_PASSWORD ?? "")}@localhost:${positiveIntegerEnv("MONGODB_PORT", 27017, 65_535)}/reodite?authSource=reodite&replicaSet=rs0&directConnection=true`;
    connection = mongoose.connect(uri, {
      maxPoolSize: positiveIntegerEnv("MONGODB_MAX_POOL_SIZE", 10),
      serverSelectionTimeoutMS: positiveIntegerEnv("MONGODB_SERVER_SELECTION_TIMEOUT_MS", 10_000, MAX_TIMER_MS),
    });
    connection.catch(() => {
      connection = undefined;
    });
  }
  return connection;
}

export async function closeDatabase(): Promise<void> {
  if (!connection) return;
  await mongoose.disconnect();
  connection = undefined;
}
