import { beforeEach, describe, expect, it, vi } from "vitest";
import { getProfile, saveProfile } from "./profile";

const mocks = vi.hoisted(() => ({ connectDatabase: vi.fn(), findById: vi.fn(), findOneAndUpdate: vi.fn() }));
vi.mock("./db", () => ({ connectDatabase: mocks.connectDatabase }));
vi.mock("./db/models", () => ({ UserProfile: mocks }));

beforeEach(() => {
  mocks.connectDatabase.mockReset().mockResolvedValue(undefined);
  mocks.findById.mockReset();
  mocks.findOneAndUpdate.mockReset().mockResolvedValue(undefined);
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
      { upsert: true, runValidators: true },
    );
  });
});
