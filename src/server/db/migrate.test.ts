import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectDatabase: vi.fn(),
  createIndexes: Array.from({ length: 18 }, () => vi.fn()),
  pulseIndexes: vi.fn(),
  pulseDropIndex: vi.fn(),
  userUpdateOne: vi.fn(),
}));

vi.mock("../db", () => ({ connectDatabase: mocks.connectDatabase }));
vi.mock("./models", () => ({
  AccountDeletionReceipt: { createIndexes: mocks.createIndexes[0] },
  AnnouncementRecord: { createIndexes: mocks.createIndexes[1] },
  BuildingFavorite: { createIndexes: mocks.createIndexes[2] },
  Counter: { createIndexes: mocks.createIndexes[3] },
  DegreePlan: { createIndexes: mocks.createIndexes[4] },
  Message: { createIndexes: mocks.createIndexes[5] },
  OAuthAccount: { createIndexes: mocks.createIndexes[6] },
  PulseQuestion: { createIndexes: mocks.createIndexes[7] },
  PulseRound: {
    createIndexes: mocks.createIndexes[8],
    collection: { indexes: mocks.pulseIndexes, dropIndex: mocks.pulseDropIndex },
  },
  PulseDraft: { createIndexes: mocks.createIndexes[9] },
  PulseVote: { createIndexes: mocks.createIndexes[10] },
  Schedule: { createIndexes: mocks.createIndexes[11] },
  Session: { createIndexes: mocks.createIndexes[12] },
  SharerGroup: { createIndexes: mocks.createIndexes[13] },
  SharerGroupMember: { createIndexes: mocks.createIndexes[14] },
  SharerPerson: { createIndexes: mocks.createIndexes[15] },
  User: {
    createIndexes: mocks.createIndexes[16],
    updateOne: mocks.userUpdateOne,
  },
  UserProfile: { createIndexes: mocks.createIndexes[17] },
}));

beforeEach(() => {
  vi.stubEnv("AUTH_ENABLED", "true");
  vi.stubEnv("NODE_ENV", "test");
  mocks.connectDatabase.mockReset().mockResolvedValue(undefined);
  mocks.pulseIndexes.mockReset().mockResolvedValue([]);
  mocks.pulseDropIndex.mockReset().mockResolvedValue(undefined);
  mocks.userUpdateOne.mockReset().mockResolvedValue({ acknowledged: true });
  for (const createIndexes of mocks.createIndexes) createIndexes.mockReset().mockResolvedValue(undefined);
});

describe("MongoDB startup migration", () => {
  it("connects before creating every model index", async () => {
    const { migrate } = await import("./migrate");

    await migrate();

    expect(mocks.connectDatabase).toHaveBeenCalledOnce();
    for (const createIndexes of mocks.createIndexes) expect(createIndexes).toHaveBeenCalledOnce();
    expect(mocks.pulseIndexes).toHaveBeenCalledOnce();
    expect(mocks.pulseDropIndex).not.toHaveBeenCalled();
  });

  it("drops only the legacy unique active-round index before creating indexes", async () => {
    mocks.pulseIndexes.mockResolvedValueOnce([
      { name: "_id_", key: { _id: 1 } },
      {
        name: "status_1",
        key: { status: 1 },
        unique: true,
        partialFilterExpression: { status: "active" },
      },
      { name: "other_unique", key: { title: 1 }, unique: true },
    ]);
    mocks.createIndexes[0].mockImplementationOnce(async () => {
      expect(mocks.pulseDropIndex).toHaveBeenCalledExactlyOnceWith("status_1");
    });
    const { migrate } = await import("./migrate");

    await migrate();

    expect(mocks.pulseDropIndex).toHaveBeenCalledExactlyOnceWith("status_1");
  });

  it("ignores a concurrently removed legacy index but propagates other drop failures", async () => {
    mocks.pulseIndexes.mockResolvedValue([
      {
        name: "status_1",
        key: { status: 1 },
        unique: true,
        partialFilterExpression: { status: "active" },
      },
    ]);
    mocks.pulseDropIndex.mockRejectedValueOnce({ code: 27 });
    const { migrate } = await import("./migrate");

    await expect(migrate()).resolves.toBeUndefined();
    mocks.pulseDropIndex.mockRejectedValueOnce({ code: 13 });
    await expect(migrate()).rejects.toMatchObject({ code: 13 });
  });

  it("creates Pulse indexes when the collection does not exist yet", async () => {
    mocks.pulseIndexes.mockRejectedValueOnce({ code: 26 });
    const { migrate } = await import("./migrate");

    await expect(migrate()).resolves.toBeUndefined();
    expect(mocks.createIndexes[8]).toHaveBeenCalledOnce();
    expect(mocks.createIndexes[9]).toHaveBeenCalledOnce();
  });

  it("rejects startup when an index cannot be created", async () => {
    mocks.createIndexes[10].mockRejectedValueOnce(new Error("index failed"));
    const { migrate } = await import("./migrate");

    await expect(migrate()).rejects.toThrow("index failed");
  });

  it("creates the local bypass user without replacing an existing account", async () => {
    vi.stubEnv("AUTH_ENABLED", "false");
    const { migrate } = await import("./migrate");

    await migrate();

    expect(mocks.userUpdateOne).toHaveBeenCalledExactlyOnceWith(
      { _id: "default" },
      { $setOnInsert: { username: "local", role: 0 } },
      { upsert: true },
    );
  });

  it.each([
    { nodeEnv: "test", authEnabled: "true" },
    { nodeEnv: "production", authEnabled: "false" },
  ])("does not create the bypass user for $nodeEnv with auth=$authEnabled", async ({ nodeEnv, authEnabled }) => {
    vi.stubEnv("NODE_ENV", nodeEnv);
    vi.stubEnv("AUTH_ENABLED", authEnabled);
    const { migrate } = await import("./migrate");

    await migrate();

    expect(mocks.userUpdateOne).not.toHaveBeenCalled();
  });
});
