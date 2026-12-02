import { spawnSync } from "node:child_process";

export function docker(args: string[]): string {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || `docker ${args[0]} failed`);
  return result.stdout.trim();
}

export function dockerAvailable(): boolean {
  const result = spawnSync("docker", ["info"], { stdio: "ignore" });
  return !result.error && result.status === 0;
}

export function removeContainer(name: string): void {
  const result = spawnSync("docker", ["rm", "--force", name], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0 && !result.stderr.includes("No such container")) {
    throw new Error(result.stderr.trim() || "Could not remove MongoDB test container");
  }
}

export async function waitForMongo(name: string): Promise<void> {
  await waitForDockerValue(name, "db.adminCommand({ping:1}).ok", "MongoDB test container");
}

export async function waitForPrimary(name: string): Promise<void> {
  await waitForDockerValue(name, "db.adminCommand({hello:1}).isWritablePrimary", "MongoDB test replica set");
}

async function waitForDockerValue(name: string, expression: string, label: string): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt++) {
    const result = spawnSync("docker", ["exec", name, "mongosh", "--quiet", "--eval", expression], {
      encoding: "utf8",
    });
    const expected = expression.includes("isWritablePrimary") ? "true" : "1";
    if (result.status === 0 && result.stdout.trim() === expected) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${label} did not become ready`);
}
