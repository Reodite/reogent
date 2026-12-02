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
  DegreePlan: { findById: mocks.findById, findOneAndUpdate: mocks.findOneAndUpdate },
}));

const { getPlan, savePlan } = await import("./plans");

const plan = {
  schemaVersion: 2,
  years: Array.from({ length: 3 }, (_, index) => ({
    id: `year-${index + 1}`,
    label: `Year ${index + 1}`,
    terms: [
      { season: "w1", kind: "study", blocks: [{ id: `block-${index + 1}`, code: "CPSC 110" }] },
      { season: "w2", kind: "study", blocks: [] },
    ],
  })),
  faculty: null,
  major: null,
  minor: null,
  coop: false,
  sidebarCollapsed: false,
  lookupQuery: "",
  ignoredBlocks: [],
  checkedRequirements: [],
};

beforeEach(() => {
  mocks.connectDatabase.mockReset().mockResolvedValue(undefined);
  mocks.userStartSession.mockReset().mockResolvedValue(mongoSession);
  mocks.userFindOneAndUpdate.mockReset().mockResolvedValue({ _id: "u1" });
  mocks.findById.mockReset();
  mocks.findOneAndUpdate.mockReset().mockResolvedValue(undefined);
  mongoSession.withTransaction.mockReset().mockImplementation(async (callback) => callback());
  mongoSession.endSession.mockReset().mockResolvedValue(undefined);
});

describe("plan persistence", () => {
  it("upserts a validated current plan", async () => {
    await savePlan("u1", plan);
    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: "u1" },
      { $set: { data: plan, updatedAt: expect.any(Date) } },
      { upsert: true, runValidators: true, session: mongoSession },
    );
    expect(mocks.userFindOneAndUpdate).toHaveBeenCalledWith(
      { _id: "u1", deletionPending: { $ne: true } },
      { $currentDate: { sharerGroupUpdatedAt: true } },
      { session: mongoSession, returnDocument: "after" },
    );
  });

  it("rejects malformed plans before connecting or writing", async () => {
    await expect(savePlan("u1", { years: [] })).rejects.toThrow("value.schemaVersion");
    expect(mocks.connectDatabase).not.toHaveBeenCalled();
    expect(mocks.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("rejects a user ID that is not a non-empty string", async () => {
    await expect(savePlan("", plan)).rejects.toThrow("Invalid user reference");
    expect(mocks.connectDatabase).not.toHaveBeenCalled();
  });

  it("rejects a missing user reference before upserting", async () => {
    mocks.userFindOneAndUpdate.mockResolvedValue(null);
    await expect(savePlan("missing", plan)).rejects.toThrow("User reference does not exist");
    expect(mocks.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("returns the stored plan or null", async () => {
    mocks.findById.mockReturnValue({ lean: async () => ({ data: plan }) });
    await expect(getPlan("u1")).resolves.toEqual(plan);
    mocks.findById.mockReturnValue({ lean: async () => null });
    await expect(getPlan("u1")).resolves.toBeNull();
  });
});
