import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectDatabase: vi.fn(),
  userExists: vi.fn(),
  findById: vi.fn(),
  findOneAndUpdate: vi.fn(),
}));
vi.mock("./db", () => ({ connectDatabase: mocks.connectDatabase }));
vi.mock("./db/models", () => ({ User: { exists: mocks.userExists }, Schedule: mocks }));

const { getSchedule, saveSchedule } = await import("./schedules");
const schedule = { entries: [{ code: "CPSC 110", section: "101", term: "2026W1" }], activeTerm: "2026W1" };

beforeEach(() => {
  mocks.connectDatabase.mockReset().mockResolvedValue(undefined);
  mocks.userExists.mockReset().mockResolvedValue({ _id: "u1" });
  mocks.findById.mockReset();
  mocks.findOneAndUpdate.mockReset().mockResolvedValue(undefined);
});

describe("schedule persistence", () => {
  it("upserts a validated schedule", async () => {
    await saveSchedule("u1", schedule);
    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: "u1" },
      { $set: { data: schedule, updatedAt: expect.any(Date) } },
      { upsert: true, runValidators: true },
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
    mocks.userExists.mockResolvedValue(null);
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
