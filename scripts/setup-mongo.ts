import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, readFile, rename, stat, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { stdin, stdout } from "node:process";
import mongoose from "mongoose";
import { positiveIntegerEnv } from "../src/server/resource-limits";
import {
  mongoVolumeName,
  updateMongoEnv,
  validateMongoCredential,
  validateMongoCredentials,
  type MongoCredentials,
} from "./mongo-setup-config";

function resolveProjectDirectory(): string {
  const argumentIndex = process.argv.indexOf("--project-dir");
  return resolve(argumentIndex >= 0 ? (process.argv[argumentIndex + 1] ?? ".") : ".");
}

const projectDir = resolveProjectDirectory();
const envPath = resolve(projectDir, ".env");
const composeFiles = [
  "--project-directory",
  projectDir,
  "-f",
  resolve(projectDir, "docker-compose.yml"),
  "-f",
  resolve(projectDir, "docker-compose.local.yml"),
];

function runDocker(args: string[], input?: string): string {
  const result = spawnSync("docker", args, { encoding: "utf8", input, env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || `docker ${args[0]} failed`);
  return result.stdout.trim();
}

async function prompt(label: string, secret = false): Promise<string> {
  if (!stdin.isTTY || !stdout.isTTY) throw new Error("Mongo setup requires an interactive terminal");
  stdout.write(`${label}: `);
  stdin.setRawMode(true);
  stdin.resume();
  let value = "";
  try {
    await new Promise<void>((resolvePrompt, rejectPrompt) => {
      const onData = (chunk: Buffer) => {
        for (const byte of chunk) {
          if (byte === 3) {
            cleanup();
            rejectPrompt(new Error("Setup cancelled"));
            return;
          }
          if (byte === 10 || byte === 13) {
            cleanup();
            resolvePrompt();
            return;
          }
          if (byte === 8 || byte === 127) value = value.slice(0, -1);
          else if (byte >= 32 && byte <= 126) value += String.fromCharCode(byte);
          if (!secret) stdout.write(byte === 8 || byte === 127 ? "\b \b" : String.fromCharCode(byte));
        }
      };
      const cleanup = () => stdin.off("data", onData);
      stdin.on("data", onData);
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
  }
  stdout.write("\n");
  return value;
}

async function promptCredential(label: string, fallback: string, secret = false): Promise<string> {
  while (true) {
    const value = (await prompt(`${label} [${secret ? "hidden" : fallback}]`, secret)) || fallback;
    try {
      validateMongoCredential(label, value);
      return value;
    } catch (error) {
      stdout.write(`${error instanceof Error ? error.message : error}\n`);
    }
  }
}

async function writeMongoEnv(credentials: MongoCredentials): Promise<void> {
  const existing = await readFile(envPath, "utf8").catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return "";
    throw error;
  });
  const next = updateMongoEnv(existing, credentials);
  const temporary = `${envPath}.${process.pid}.${randomUUID()}.tmp`;
  const existingMode = await stat(envPath)
    .then((info) => info.mode & 0o777)
    .catch(() => 0o600);
  await writeFile(temporary, next, { mode: existingMode, flag: "wx" });
  await chmod(temporary, existingMode);
  await rename(temporary, envPath);
}

async function waitForHealthyMongo(): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt++) {
    const result = spawnSync("docker", ["compose", ...composeFiles, "ps", "--format", "json", "mongo"], {
      encoding: "utf8",
      env: process.env,
    });
    if (result.status === 0 && result.stdout.includes('"Health":"healthy"')) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
  }
  throw new Error("MongoDB did not become healthy; it remains running for manual diagnosis");
}

async function main(): Promise<void> {
  if (process.env.MONGODB_URI) {
    throw new Error("MONGODB_URI is set. Clear it before setting up local MongoDB.");
  }
  const projectName = process.env.COMPOSE_PROJECT_NAME || basename(projectDir);
  const volumeName = mongoVolumeName(projectName);
  const hasVolume = spawnSync("docker", ["volume", "inspect", volumeName], { stdio: "ignore" }).status === 0;
  if (hasVolume) {
    throw new Error("A local Mongo data volume already exists. This setup command only initializes new databases.");
  }

  stdout.write("Set up local MongoDB credentials. Passwords use letters, numbers, hyphens, and underscores.\n");
  const rootUsername = await promptCredential("Mongo root username", "root");
  const rootPassword = await promptCredential("Mongo root password", "", true);
  const appUsername = await promptCredential("Mongo app username", "reodite_app");
  const appPassword = await promptCredential("Mongo app password", "", true);
  const credentials = { mongoUri: "", rootUsername, rootPassword, appUsername, appPassword };
  validateMongoCredentials(credentials);
  await writeMongoEnv(credentials);

  process.env.MONGO_ROOT_USERNAME = rootUsername;
  process.env.MONGO_ROOT_PASSWORD = rootPassword;
  process.env.MONGODB_APP_USERNAME = appUsername;
  process.env.MONGODB_APP_PASSWORD = appPassword;

  runDocker(["compose", ...composeFiles, "--profile", "local-mongo", "up", "-d", "mongo"]);
  await waitForHealthyMongo();

  const appUri = `mongodb://${encodeURIComponent(appUsername)}:${encodeURIComponent(appPassword)}@localhost:${positiveIntegerEnv("MONGODB_PORT", 27017, 65_535)}/reodite?authSource=reodite&directConnection=true&replicaSet=rs0`;
  const appConnection = await mongoose.createConnection(appUri, { dbName: "reodite" }).asPromise();
  try {
    await appConnection.db?.command({ ping: 1 });
  } finally {
    await appConnection.close();
  }

  stdout.write(
    "MongoDB is ready. Reodite will connect with the app user; root credentials are reserved for administration and backups.\n",
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
