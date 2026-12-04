import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(new URL(`../../${name}`, import.meta.url), "utf8");
const mongoEntrypoint = fileURLToPath(new URL("../../scripts/mongo-entrypoint.sh", import.meta.url));
const bashAvailable = spawnSync("bash", ["-c", "true"], { stdio: "ignore" }).status === 0;

describe("Compose security defaults", () => {
  it("binds MongoDB and search ports to loopback and requires a search key", () => {
    const compose = read("docker-compose.yml");
    expect(compose).toMatch(/"127\.0\.0\.1:\$\{MONGODB_PORT:-27017\}:27017"/);
    expect(compose).toMatch(/"127\.0\.0\.1:\$\{MEILISEARCH_PORT:-7700\}:7700"/);
    expect(compose).not.toMatch(/MEILI_MASTER_KEY:-/);
    expect(compose).toContain("${MEILI_MASTER_KEY:?");
  });

  it("runs the application container without root privileges", () => {
    const runner = read("Dockerfile").split("AS runner")[1];
    expect(runner).toContain("USER node");
  });

  it("excludes environment variants from container build contexts", () => {
    expect(read(".dockerignore").split("\n")).toContain(".env*");
  });
});

describe.skipIf(!bashAvailable)("local MongoDB credentials", () => {
  it("refuses to start the container without a password", () => {
    const result = spawnSync("bash", [mongoEntrypoint], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("npm run setup:mongo");
  });
});
