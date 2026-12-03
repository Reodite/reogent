import { execFileSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const composeAvailable = (() => {
  try {
    execFileSync("docker", ["compose", "version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

function renderCompose(
  env: NodeJS.ProcessEnv,
  files = ["docker-compose.yml"],
): Record<string, { ports: { host_ip: string; published: string; target: number }[] }> {
  return JSON.parse(
    execFileSync("docker", ["compose", ...files.flatMap((file) => ["-f", file]), "config", "--format", "json"], {
      cwd: new URL("..", import.meta.url),
      env,
      encoding: "utf8",
    }),
  ).services;
}

describe("deployment security defaults", () => {
  it("keeps the development origin allowlist closed", () => {
    expect(nextConfig.allowedDevOrigins ?? []).not.toContain("*");
  });

  it("sets framing, MIME, and referrer protections", async () => {
    const rules = await nextConfig.headers?.();
    const headers = Object.fromEntries(
      (rules?.find((rule) => rule.source === "/:path*")?.headers ?? []).map(({ key, value }) => [key, value]),
    );
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
  });

  it("binds MongoDB and search ports to loopback and requires a search key", () => {
    const compose = read("docker-compose.yml");
    expect(compose).toMatch(/"127\.0\.0\.1:\$\{MONGODB_PORT:-27017\}:27017"/);
    expect(compose).toMatch(/"127\.0\.0\.1:\$\{MEILISEARCH_PORT:-7700\}:7700"/);
    expect(compose).not.toMatch(/MEILI_MASTER_KEY:-/);
    expect(compose).toContain("${MEILI_MASTER_KEY:?");
  });

  it.skipIf(!composeAvailable)("resolves default and overridden host ports in Compose config", () => {
    const defaults = { ...process.env, MONGO_ROOT_PASSWORD: "compose-test-password" };
    delete defaults.MONGODB_PORT;
    delete defaults.MEILISEARCH_PORT;
    const defaultServices = renderCompose(defaults);
    const bindings = (ports: { host_ip: string; published: string; target: number }[]) =>
      ports.map(({ host_ip, published, target }) => ({ host_ip, published, target }));

    expect(bindings(defaultServices.mongo.ports)).toContainEqual({
      host_ip: "127.0.0.1",
      published: "27017",
      target: 27017,
    });
    expect(bindings(defaultServices.meilisearch.ports)).toContainEqual({
      host_ip: "127.0.0.1",
      published: "7700",
      target: 7700,
    });

    const overriddenServices = renderCompose({
      ...defaults,
      MONGODB_PORT: "12717",
      MEILISEARCH_PORT: "17700",
    });
    expect(bindings(overriddenServices.mongo.ports)).toContainEqual({
      host_ip: "127.0.0.1",
      published: "12717",
      target: 27017,
    });
    expect(bindings(overriddenServices.meilisearch.ports)).toContainEqual({
      host_ip: "127.0.0.1",
      published: "17700",
      target: 7700,
    });
  });

  it.skipIf(!composeAvailable)("uses the configured URI and omits local Mongo in external mode", () => {
    const projectDir = mkdtempSync(resolve(tmpdir(), "reodite-compose-external-"));
    const envFile = resolve(projectDir, "empty.env");
    try {
      closeSync(openSync(envFile, "w"));
      const services = JSON.parse(
        execFileSync(
          "docker",
          [
            "compose",
            "--env-file",
            envFile,
            "-f",
            resolve("docker-compose.yml"),
            "-f",
            resolve("docker-compose.external.yml"),
            "config",
            "--format",
            "json",
          ],
          {
            cwd: new URL("..", import.meta.url),
            env: {
              PATH: process.env.PATH,
              HOME: process.env.HOME,
              MONGODB_URI: "mongodb+srv://app:secret@cluster.example/reodite",
              MEILI_MASTER_KEY: "compose-test-master-key",
            },
            encoding: "utf8",
          },
        ),
      ).services;

      expect(Object.keys(services).sort()).toEqual(["app", "meilisearch"]);
      expect(services.app.depends_on).not.toHaveProperty("mongo");
      expect(services.app.environment.MONGODB_URI).toBe("mongodb+srv://app:secret@cluster.example/reodite");
      expect(services.app.environment.MONGODB_APP_PASSWORD).toBe("");

      const opsServices = execFileSync(
        "docker",
        [
          "compose",
          "--env-file",
          envFile,
          "-f",
          resolve("docker-compose.yml"),
          "-f",
          resolve("docker-compose.external.yml"),
          "--profile",
          "ops",
          "config",
          "--services",
        ],
        {
          cwd: new URL("..", import.meta.url),
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            MONGODB_URI: "mongodb+srv://app:secret@cluster.example/reodite",
            MEILI_MASTER_KEY: "compose-test-master-key",
          },
          encoding: "utf8",
        },
      )
        .trim()
        .split("\n")
        .sort();
      expect(opsServices).toEqual(["app", "meilisearch"]);

      expect(() =>
        execFileSync(
          "docker",
          [
            "compose",
            "--env-file",
            envFile,
            "-f",
            resolve("docker-compose.yml"),
            "-f",
            resolve("docker-compose.local.yml"),
            "--profile",
            "local-mongo",
            "config",
            "--format",
            "json",
          ],
          {
            cwd: new URL("..", import.meta.url),
            env: {
              PATH: process.env.PATH,
              HOME: process.env.HOME,
              MEILI_MASTER_KEY: "compose-test-master-key",
            },
            encoding: "utf8",
            stdio: "pipe",
          },
        ),
      ).toThrow(/MONGO_ROOT_PASSWORD|MONGODB_APP_USERNAME|MONGODB_APP_PASSWORD/);
    } finally {
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  it("runs the application container without root privileges", () => {
    const runner = read("Dockerfile").split("AS runner")[1];
    expect(runner).toContain("USER node");
  });

  it("excludes environment variants from container build contexts", () => {
    expect(read(".dockerignore").split("\n")).toContain(".env*");
  });
});
