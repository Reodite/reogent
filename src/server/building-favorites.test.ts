import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectDatabase: vi.fn(),
  userStartSession: vi.fn(),
  userFindOneAndUpdate: vi.fn(),
  find: vi.fn(),
  updateOne: vi.fn(),
  deleteOne: vi.fn(),
}));
const mongoSession = {
  withTransaction: vi.fn(async (callback: () => Promise<void>) => callback()),
  endSession: vi.fn(),
};
vi.mock("./db", () => ({ connectDatabase: mocks.connectDatabase }));
vi.mock("./db/models", () => ({
  User: { startSession: mocks.userStartSession, findOneAndUpdate: mocks.userFindOneAndUpdate },
  BuildingFavorite: mocks,
}));

const { listBuildingFavorites, setBuildingFavorite } = await import("./building-favorites");

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.connectDatabase.mockResolvedValue(undefined);
  mocks.userStartSession.mockResolvedValue(mongoSession);
  mocks.userFindOneAndUpdate.mockResolvedValue({ _id: "u1" });
  mongoSession.withTransaction.mockReset().mockImplementation(async (callback) => callback());
  mongoSession.endSession.mockReset().mockResolvedValue(undefined);
});

describe("building favorites", () => {
  it("lists the caller's codes in recency order", async () => {
    mocks.find.mockReturnValue({
      sort: () => ({ lean: async () => [{ buildingCode: "IBLC" }, { buildingCode: "NEST" }] }),
    });

    await expect(listBuildingFavorites("u1")).resolves.toEqual(["IBLC", "NEST"]);
    expect(mocks.find).toHaveBeenCalledWith({ userId: "u1" });
    expect(mocks.connectDatabase).toHaveBeenCalledOnce();
  });

  it("upserts an idempotent saved state and returns the current list", async () => {
    mocks.updateOne.mockResolvedValue(undefined);
    mocks.find.mockReturnValue({ sort: () => ({ lean: async () => [{ buildingCode: "IBLC" }] }) });

    await expect(setBuildingFavorite("u1", "IBLC", true)).resolves.toEqual(["IBLC"]);
    expect(mocks.updateOne).toHaveBeenCalledWith(
      { userId: "u1", buildingCode: "IBLC" },
      { $setOnInsert: { createdAt: expect.any(Date) } },
      { upsert: true, session: mongoSession },
    );
    expect(mocks.connectDatabase).toHaveBeenCalledOnce();
  });

  it("removes only the caller's favorite", async () => {
    mocks.deleteOne.mockResolvedValue({ deletedCount: 1 });
    mocks.find.mockReturnValue({ sort: () => ({ lean: async () => [] }) });

    await expect(setBuildingFavorite("u2", "CHEM", false)).resolves.toEqual([]);
    expect(mocks.deleteOne).toHaveBeenCalledWith({ userId: "u2", buildingCode: "CHEM" }, { session: mongoSession });
  });

  it("ignores an exact duplicate favorite but propagates unrelated unique conflicts", async () => {
    mocks.updateOne.mockRejectedValueOnce({ code: 11000, keyValue: { userId: "u1", buildingCode: "IBLC" } });
    mocks.find.mockReturnValue({ sort: () => ({ lean: async () => [{ buildingCode: "IBLC" }] }) });

    await expect(setBuildingFavorite("u1", "IBLC", true)).resolves.toEqual(["IBLC"]);

    const conflict = { code: 11000, keyValue: { _id: "other" } };
    mocks.updateOne.mockRejectedValueOnce(conflict);
    await expect(setBuildingFavorite("u1", "IBLC", true)).rejects.toBe(conflict);
  });

  it("rejects malformed favorite values before writing", async () => {
    await expect(setBuildingFavorite("u1", "bad code", true)).rejects.toThrow("Invalid building code");
    await expect(setBuildingFavorite("u1", "CHEM", "yes" as never)).rejects.toThrow("Invalid favorite state");
    expect(mocks.updateOne).not.toHaveBeenCalled();
  });

  it("rejects an empty user ID before connecting", async () => {
    await expect(setBuildingFavorite("", "CHEM", true)).rejects.toThrow("Invalid user reference");
    expect(mocks.connectDatabase).not.toHaveBeenCalled();
  });

  it("rejects a missing user reference before writing", async () => {
    mocks.userFindOneAndUpdate.mockResolvedValue(null);
    await expect(setBuildingFavorite("missing", "CHEM", true)).rejects.toThrow("User reference does not exist");
    expect(mocks.updateOne).not.toHaveBeenCalled();
  });
});
