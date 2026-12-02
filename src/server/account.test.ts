import { beforeEach, describe, expect, it, vi } from "vitest";
import { consumeDailyChatMessage, DAILY_CHAT_LIMIT, deleteAccount, getAccount, recordTokenUsage } from "./account";

const mocks = vi.hoisted(() => ({
  connectDatabase: vi.fn(),
  userFindById: vi.fn(),
  userFindOne: vi.fn(),
  userFindOneAndUpdate: vi.fn(),
  userUpdateOne: vi.fn(),
  oauthFindOne: vi.fn(),
  profileFindById: vi.fn(),
  voteCountDocuments: vi.fn(),
}));

vi.mock("./db", () => ({ connectDatabase: mocks.connectDatabase }));
vi.mock("./db/models", () => ({
  User: {
    findById: mocks.userFindById,
    findOne: mocks.userFindOne,
    findOneAndUpdate: mocks.userFindOneAndUpdate,
    updateOne: mocks.userUpdateOne,
  },
  OAuthAccount: { findOne: mocks.oauthFindOne },
  UserProfile: { findById: mocks.profileFindById },
  PulseVote: { countDocuments: mocks.voteCountDocuments },
}));

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.connectDatabase.mockResolvedValue(undefined);
  mocks.userFindOne.mockReturnValue({ lean: async () => null });
});

describe("account details", () => {
  it("combines account, verified identity, profile, and vote count", async () => {
    mocks.userFindOne.mockReturnValue({
      lean: async () => ({
        username: "ada",
        createdAt: new Date("2025-09-01T12:00:00Z"),
        tokensSpent: 12345,
        tokenTrackingStartedAt: new Date("2026-10-01T12:00:00Z"),
      }),
    });
    mocks.oauthFindOne.mockReturnValue({
      sort: () => ({
        lean: async () => ({ displayName: "Ada Lovelace", email: "ada@example.com", emailVerified: true }),
      }),
    });
    mocks.profileFindById.mockReturnValue({ lean: async () => ({ data: { preferred_name: "Ada" } }) });
    mocks.voteCountDocuments.mockResolvedValue(12);

    await expect(getAccount("u1")).resolves.toEqual({
      username: "ada",
      displayName: "Ada Lovelace",
      email: "ada@example.com",
      createdAt: "2025-09-01T12:00:00.000Z",
      profile: { preferred_name: "Ada" },
      tokensSpent: 12345,
      tokenTrackingStartedAt: "2026-10-01T12:00:00.000Z",
      pulseQuestionsAnswered: 12,
    });
    expect(mocks.connectDatabase).toHaveBeenCalledOnce();
    expect(mocks.voteCountDocuments).toHaveBeenCalledWith({ userId: "u1" });
  });

  it("returns null when the user is missing and hides unverified email", async () => {
    mocks.userFindOne.mockReturnValueOnce({ lean: async () => null });
    await expect(getAccount("missing")).resolves.toBeNull();
    expect(mocks.oauthFindOne).not.toHaveBeenCalled();

    mocks.userFindOne.mockReturnValueOnce({
      lean: async () => ({ username: "student", tokensSpent: 0, tokenTrackingStartedAt: new Date() }),
    });
    mocks.oauthFindOne.mockReturnValue({ sort: () => ({ lean: async () => ({ email: "private@example.com" }) }) });
    mocks.profileFindById.mockReturnValue({ lean: async () => null });
    mocks.voteCountDocuments.mockResolvedValue(0);
    await expect(getAccount("u1")).resolves.toMatchObject({ email: null, profile: null });
  });

  it("falls back to creation time and then epoch for missing tracking dates", async () => {
    mocks.userFindOne
      .mockReturnValueOnce({ lean: async () => ({ username: "student", createdAt: new Date("2025-01-02T03:04:05Z") }) })
      .mockReturnValueOnce({ lean: async () => ({ username: "student" }) });
    mocks.oauthFindOne.mockReturnValue({ sort: () => ({ lean: async () => null }) });
    mocks.profileFindById.mockReturnValue({ lean: async () => null });
    mocks.voteCountDocuments.mockResolvedValue(0);

    await expect(getAccount("u1")).resolves.toMatchObject({
      tokenTrackingStartedAt: "2025-01-02T03:04:05.000Z",
    });
    await expect(getAccount("u2")).resolves.toMatchObject({
      tokenTrackingStartedAt: "1970-01-01T00:00:00.000Z",
    });
  });
});

describe("account deletion guards", () => {
  it("refuses to delete the local development account", async () => {
    await expect(deleteAccount("default")).rejects.toThrow("This account cannot be deleted");
    expect(mocks.connectDatabase).not.toHaveBeenCalled();
  });
});

describe("token usage", () => {
  it("increments tokens atomically", async () => {
    mocks.userUpdateOne.mockResolvedValue({ matchedCount: 1 });
    await recordTokenUsage("u1", 250);
    expect(mocks.userUpdateOne).toHaveBeenCalledExactlyOnceWith(
      { _id: "u1", deletionPending: { $ne: true } },
      { $inc: { tokensSpent: 250 } },
    );
  });

  it.each([undefined, 0])("skips absent or zero usage: %s", async (tokens) => {
    await recordTokenUsage("u1", tokens);
    expect(mocks.connectDatabase).not.toHaveBeenCalled();
  });

  it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects invalid usage: %s", async (tokens) => {
    await expect(recordTokenUsage("u1", tokens)).rejects.toThrow("Invalid token usage");
    expect(mocks.userUpdateOne).not.toHaveBeenCalled();
    expect(mocks.connectDatabase).not.toHaveBeenCalled();
  });
});

describe("daily chat allowance", () => {
  it("increments or resets atomically and treats missing counters as zero", async () => {
    mocks.userFindOneAndUpdate.mockReturnValue({ lean: async () => ({ _id: "u1" }) });
    await expect(consumeDailyChatMessage("u1")).resolves.toBe(true);

    const [filter, update, options] = mocks.userFindOneAndUpdate.mock.calls[0];
    expect(filter).toMatchObject({
      _id: "u1",
      $or: [
        { chatDay: { $ne: expect.any(String) } },
        { $expr: { $lt: [{ $ifNull: ["$chatMessages", 0] }, DAILY_CHAT_LIMIT] } },
      ],
    });
    expect(update[0].$set.chatMessages.$cond).toEqual([
      { $eq: ["$chatDay", expect.any(String)] },
      { $add: [{ $ifNull: ["$chatMessages", 0] }, 1] },
      1,
    ]);
    expect(options).toMatchObject({ returnDocument: "after", runValidators: true, updatePipeline: true });
  });

  it("refuses when the account is missing or the limit is reached", async () => {
    mocks.userFindOneAndUpdate.mockReturnValue({ lean: async () => null });
    await expect(consumeDailyChatMessage("u1")).resolves.toBe(false);
  });
});
