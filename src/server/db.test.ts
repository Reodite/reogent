import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
vi.mock("mongoose", () => ({ default: { connect: mocks.connect, disconnect: mocks.disconnect } }));

describe("MongoDB connection", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv("USE_EXTERNAL_MONGODB", "false");
    vi.stubEnv("MONGODB_APP_USERNAME", "reodite");
    vi.stubEnv("MONGODB_APP_PASSWORD", "secret");
    mocks.connect.mockReset().mockResolvedValue({});
    mocks.disconnect.mockReset().mockResolvedValue(undefined);
  });

  it("uses a local authenticated URI and reuses the connection", async () => {
    const { connectDatabase } = await import("./db");

    await connectDatabase();
    await connectDatabase();

    expect(mocks.connect).toHaveBeenCalledExactlyOnceWith(
      "mongodb://reodite:secret@localhost:27017/reodite?authSource=reodite&replicaSet=rs0&directConnection=true",
      { maxPoolSize: 10, serverSelectionTimeoutMS: 10_000 },
    );
  });

  it("encodes local credentials and validates the host port", async () => {
    vi.stubEnv("MONGODB_APP_USERNAME", "app user");
    vi.stubEnv("MONGODB_APP_PASSWORD", "p@ss:/word");
    vi.stubEnv("MONGODB_PORT", "27018");
    vi.stubEnv("MONGODB_MAX_POOL_SIZE", "4");
    vi.stubEnv("MONGODB_SERVER_SELECTION_TIMEOUT_MS", "2500");
    const { connectDatabase } = await import("./db");

    await connectDatabase();

    expect(mocks.connect).toHaveBeenCalledExactlyOnceWith(
      "mongodb://app%20user:p%40ss%3A%2Fword@localhost:27018/reodite?authSource=reodite&replicaSet=rs0&directConnection=true",
      { maxPoolSize: 4, serverSelectionTimeoutMS: 2500 },
    );
  });

  it("requires a local password unless explicit Docker mode is enabled", async () => {
    vi.stubEnv("MONGODB_APP_PASSWORD", "");
    vi.stubEnv("MONGODB_DOCKER_URI", "mongodb://stale:stale@mongo/reodite");
    const { connectDatabase } = await import("./db");
    expect(() => connectDatabase()).toThrow("MONGODB_APP_PASSWORD is required for local MongoDB");
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it("uses the Docker URI only when Docker mode is explicit", async () => {
    vi.stubEnv("MONGODB_IN_DOCKER", "true");
    vi.stubEnv("MONGODB_DOCKER_URI", "mongodb://reodite:secret@mongo:27017/reodite?authSource=reodite&replicaSet=rs0");
    vi.stubEnv("MONGODB_APP_PASSWORD", "");
    const { connectDatabase } = await import("./db");

    await connectDatabase();

    expect(mocks.connect.mock.calls[0]?.[0]).toBe(
      "mongodb://reodite:secret@mongo:27017/reodite?authSource=reodite&replicaSet=rs0",
    );
  });

  it("uses the Compose URI when configured without external Mongo mode", async () => {
    vi.stubEnv("MONGODB_IN_DOCKER", "true");
    vi.stubEnv("MONGODB_DOCKER_URI", "mongodb://mongo:27017/reodite?replicaSet=rs0");
    vi.stubEnv("MONGODB_APP_PASSWORD", "");
    const { connectDatabase } = await import("./db");

    await connectDatabase();

    expect(mocks.connect.mock.calls[0]?.[0]).toBe("mongodb://mongo:27017/reodite?replicaSet=rs0");
  });

  it("prefers the external URI over the Compose URI when external mode is enabled", async () => {
    vi.stubEnv("USE_EXTERNAL_MONGODB", "true");
    vi.stubEnv("MONGODB_URI", "mongodb+srv://user:secret@cluster.example/reodite");
    vi.stubEnv("MONGODB_IN_DOCKER", "true");
    vi.stubEnv("MONGODB_DOCKER_URI", "mongodb://mongo:27017/reodite?replicaSet=rs0");
    const { connectDatabase } = await import("./db");

    await connectDatabase();

    expect(mocks.connect.mock.calls[0]?.[0]).toBe("mongodb+srv://user:secret@cluster.example/reodite");
  });

  it("requires and uses the external Mongo URI only when enabled", async () => {
    vi.stubEnv("USE_EXTERNAL_MONGODB", "true");
    vi.stubEnv("MONGODB_URI", "mongodb+srv://user:secret@cluster.example/reodite");
    const { connectDatabase } = await import("./db");

    await connectDatabase();

    expect(mocks.connect.mock.calls[0]?.[0]).toBe("mongodb+srv://user:secret@cluster.example/reodite");
  });

  it.each(["0", "1.5", "2147483648"])('rejects invalid local port "%s"', async (port) => {
    vi.stubEnv("MONGODB_PORT", port);
    const { connectDatabase } = await import("./db");
    expect(() => connectDatabase()).toThrow("MONGODB_PORT must be an integer");
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it("clears failed connection attempts and reconnects after close", async () => {
    mocks.connect.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue({});
    const { closeDatabase, connectDatabase } = await import("./db");

    await expect(connectDatabase()).rejects.toThrow("unavailable");
    await connectDatabase();
    await closeDatabase();
    await connectDatabase();

    expect(mocks.connect).toHaveBeenCalledTimes(3);
    expect(mocks.disconnect).toHaveBeenCalledOnce();
  });
});
