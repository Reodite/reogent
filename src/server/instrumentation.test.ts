import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ migrate: vi.fn() }));
vi.mock("./db/migrate", () => ({ migrate: mocks.migrate }));
vi.mock("./auth", () => ({ getSecret: vi.fn() }));
vi.mock("./search", () => ({ getSearch: vi.fn() }));

describe("server startup", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("NODE_ENV", "development");
    mocks.migrate.mockReset().mockResolvedValue(undefined);
  });

  it("rejects startup when Mongo migration fails in development", async () => {
    const failure = new Error("MongoDB unavailable");
    mocks.migrate.mockRejectedValueOnce(failure);
    vi.spyOn(console, "error").mockImplementation(() => {});

    const { register } = await import("../../instrumentation");
    await expect(register()).rejects.toBe(failure);
  });

  it("exits when migration fails in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("JWT_SECRET", "a-production-secret-that-is-long-enough");
    const exitSignal = new Error("process exit");
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {
      throw exitSignal;
    }) as never);
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.migrate.mockRejectedValueOnce(new Error("MongoDB unavailable"));

    const { register } = await import("../../instrumentation");
    await expect(register()).rejects.toBe(exitSignal);
    expect(exit).toHaveBeenCalledWith(1);
  });
});
