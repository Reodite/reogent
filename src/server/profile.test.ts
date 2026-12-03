import { beforeEach, describe, expect, it, vi } from "vitest";
import { getProfile, saveProfile } from "./profile";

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
  UserProfile: { findById: mocks.findById, findOneAndUpdate: mocks.findOneAndUpdate },
}));

beforeEach(() => {
  mocks.connectDatabase.mockReset().mockResolvedValue(undefined);
  mocks.userStartSession.mockReset().mockResolvedValue(mongoSession);
  mocks.userFindOneAndUpdate.mockReset().mockResolvedValue({ _id: "u1" });
  mocks.findById.mockReset();
  mocks.findOneAndUpdate.mockReset().mockResolvedValue(undefined);
  mongoSession.withTransaction.mockReset().mockImplementation(async (callback) => callback());
  mongoSession.endSession.mockReset().mockResolvedValue(undefined);
});

describe("profile persistence", () => {
  it("returns null when the account has no profile", async () => {
    mocks.findById.mockReturnValue({ lean: async () => null });

    await expect(getProfile("u1")).resolves.toBeNull();
    expect(mocks.connectDatabase).toHaveBeenCalledOnce();
  });

  it.each([undefined, "system", "invalid"])("omits unsupported theme %s", async (theme) => {
    const profile = { preferred_name: "Sam", year: 3, student_type: "domestic", onboarding_completed: true };
    mocks.findById.mockReturnValue({ lean: async () => ({ data: { ...profile, theme } }) });

    await expect(getProfile("u1")).resolves.toStrictEqual(profile);
  });

  it.each(["light", "dark"])("retains the supported %s theme", async (theme) => {
    const profile = { program: "Science", theme, onboarding_completed: true };
    mocks.findById.mockReturnValue({ lean: async () => ({ data: profile }) });

    await expect(getProfile("u1")).resolves.toEqual(profile);
  });

  it("upserts the complete profile with validation", async () => {
    const profile = { year: 10, theme: "dark", onboarding_completed: true } as const;

    await saveProfile("u1", profile);

    expect(mocks.connectDatabase).toHaveBeenCalledOnce();
    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: "u1" },
      { $set: { data: profile, updatedAt: expect.any(Date) } },
      { upsert: true, runValidators: true, session: mongoSession },
    );
  });

  it("rejects malformed profiles before connecting or writing", async () => {
    await expect(saveProfile("u1", { year: 11 })).rejects.toThrow("year must be an integer from 1 to 10");
    expect(mocks.connectDatabase).not.toHaveBeenCalled();
    expect(mocks.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("rejects a missing user reference before upserting", async () => {
    mocks.userFindOneAndUpdate.mockResolvedValue(null);
    await expect(saveProfile("missing", { year: 3 })).rejects.toThrow("User reference does not exist");
    expect(mocks.findOneAndUpdate).not.toHaveBeenCalled();
  });
});
