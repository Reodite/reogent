import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectDatabase: vi.fn(),
  userStartSession: vi.fn(),
  userFindOneAndUpdate: vi.fn(),
  findById: vi.fn(),
  findOneAndUpdate: vi.fn(),
}));
const mongoSession = {
  withTransaction: vi.fn(async (callback: () => Promise<void>) => callback()),
  endSession: vi.fn(),
};
vi.mock("./db", () => ({ connectDatabase: mocks.connectDatabase }));
vi.mock("./db/models", () => ({
  User: { startSession: mocks.userStartSession, findOneAndUpdate: mocks.userFindOneAndUpdate },
  Schedule: { findById: mocks.findById, findOneAndUpdate: mocks.findOneAndUpdate },
}));

const { getSchedule, saveSchedule } = await import("./schedules");
const schedule = { entries: [{ code: "CPSC 110", section: "101", term: "2026W1" }], activeTerm: "2026W1" };

beforeEach(() => {
  mocks.connectDatabase.mockReset().mockResolvedValue(undefined);
  mocks.userStartSession.mockReset().mockResolvedValue(mongoSession);
  mocks.userFindOneAndUpdate.mockReset().mockResolvedValue({ _id: "u1" });
  mocks.findById.mockReset();
  mocks.findOneAndUpdate.mockReset().mockResolvedValue(undefined);
  mongoSession.withTransaction.mockReset().mockImplementation(async (callback) => callback());
  mongoSession.endSession.mockReset().mockResolvedValue(undefined);
});

describe("schedule persistence", () => {
  it("upserts a validated schedule", async () => {
    await saveSchedule("u1", schedule);
    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: "u1" },
      { $set: { data: schedule, updatedAt: expect.any(Date) } },
      { upsert: true, runValidators: true, session: mongoSession },
    );
  });

  it("rejects malformed schedules before connecting or writing", async () => {
    await expect(saveSchedule("u1", { entries: [{ code: "CPSC 110" }] })).rejects.toThrow("value.entries[0].section");
    expect(mocks.connectDatabase).not.toHaveBeenCalled();
    expect(mocks.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("rejects a user ID that is not a non-empty string", async () => {
    await expect(saveSchedule("", schedule)).rejects.toThrow("Invalid user reference");
    expect(mocks.connectDatabase).not.toHaveBeenCalled();
  });

  it("rejects a missing user reference before upserting", async () => {
    mocks.userFindOneAndUpdate.mockResolvedValue(null);
    await expect(saveSchedule("missing", schedule)).rejects.toThrow("User reference does not exist");
    expect(mocks.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("returns the stored schedule or null", async () => {
    mocks.findById.mockReturnValue({ lean: async () => ({ data: schedule }) });
    await expect(getSchedule("u1")).resolves.toEqual(schedule);
    mocks.findById.mockReturnValue({ lean: async () => null });
    await expect(getSchedule("u1")).resolves.toBeNull();
  });
});
