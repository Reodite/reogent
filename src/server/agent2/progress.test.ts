import { expect, it, vi } from "vitest";

const fs = vi.hoisted(() => ({ readFile: vi.fn() }));
vi.mock("node:fs/promises", () => ({ readFile: fs.readFile }));

const { plannerData } = await import("./progress");

// plannerData caches the promise, including a rejection, so a failed read never retries.
it("reads the program files again after a failed read", async () => {
  fs.readFile.mockRejectedValueOnce(new Error("ENOENT: program_registry.json")).mockResolvedValue("[]");

  await expect(plannerData()).rejects.toThrow("ENOENT");
  await expect(plannerData()).resolves.toBeTruthy();
});
