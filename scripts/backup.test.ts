import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const backupScript = new URL("./backup.ts", import.meta.url);

describe("backup command arguments", () => {
  it("rejects unsupported arguments before invoking Docker", () => {
    const result = spawnSync(process.execPath, ["--import", "tsx", backupScript.pathname, "unexpected"], {
      encoding: "utf8",
      env: process.env,
      timeout: 10_000,
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Usage: npm run backup [-- --project-dir <directory>]");
  });

  it("rejects a missing project directory before invoking Docker", () => {
    const result = spawnSync(process.execPath, ["--import", "tsx", backupScript.pathname, "--project-dir"], {
      encoding: "utf8",
      env: process.env,
      timeout: 10_000,
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Usage: npm run backup [-- --project-dir <directory>]");
  });
});
