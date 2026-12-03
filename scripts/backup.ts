import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

function main(): void {
  const args = process.argv.slice(2);
  let projectDir = process.cwd();
  if (args.length) {
    if (args.length !== 2 || args[0] !== "--project-dir" || !args[1] || args[1].startsWith("--")) {
      throw new Error("Usage: npm run backup [-- --project-dir <directory>]");
    }
    projectDir = resolve(args[1]);
  }
  const result = spawnSync(
    "docker",
    [
      "compose",
      "--project-directory",
      projectDir,
      "-f",
      resolve(projectDir, "docker-compose.yml"),
      "-f",
      resolve(projectDir, "docker-compose.local.yml"),
      "-f",
      resolve(projectDir, "docker-compose.production.yml"),
      "--profile",
      "ops",
      "--profile",
      "local-mongo",
      "run",
      "--rm",
      "backup",
    ],
    { stdio: "inherit", env: process.env },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}

try {
  main();
} catch (error) {
  console.error("Backup failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
