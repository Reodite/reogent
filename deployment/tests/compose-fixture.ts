import { execFileSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const projectDirectory = resolve(import.meta.dirname, "../..");

export function withComposeEnvironment<T>(
  environment: NodeJS.ProcessEnv,
  files: string[],
  run: (compose: (args: string[]) => string) => T,
): T {
  const temporaryDirectory = mkdtempSync(resolve(tmpdir(), "reodite-compose-test-"));
  const envFile = resolve(temporaryDirectory, "empty.env");
  try {
    closeSync(openSync(envFile, "w"));
    const compose = (args: string[], overrides: Partial<NodeJS.ProcessEnv> = {}) =>
      execFileSync(
        "docker",
        [
          "compose",
          "--env-file",
          envFile,
          ...files.flatMap((file) => ["-f", resolve(projectDirectory, file)]),
          ...args,
        ],
        { cwd: projectDirectory, env: { ...environment, ...overrides }, encoding: "utf8" },
      );
    return run(compose);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

export const composeAvailable = (() => {
  try {
    execFileSync("docker", ["compose", "version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

export const externalMongoEnvironment: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  NODE_ENV: "test",
  MONGODB_URI: "mongodb+srv://app:secret@cluster.example/reodite",
  MEILI_MASTER_KEY: "compose-test-master-key",
};

export const composeOnlyEnvironment: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  NODE_ENV: "test",
  MEILI_MASTER_KEY: "compose-test-master-key",
};
