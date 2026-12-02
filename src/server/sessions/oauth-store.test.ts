import { beforeEach, describe, expect, it, vi } from "vitest";
import { findOrCreateOAuthUser } from "./store";

const cryptoMocks = vi.hoisted(() => ({ randomInt: vi.fn() }));
vi.mock("node:crypto", () => ({ randomInt: cryptoMocks.randomInt }));

const mocks = vi.hoisted(() => ({
  connectDatabase: vi.fn(),
  oauthFindOne: vi.fn(),
  oauthUpdateOne: vi.fn(),
  oauthCreate: vi.fn(),
  userFindOneAndUpdate: vi.fn(),
  userFindById: vi.fn(),
  userStartSession: vi.fn(),
  userCreate: vi.fn(),
}));

const mongoSession = {
  withTransaction: vi.fn(async (callback: () => Promise<void>) => callback()),
  endSession: vi.fn(),
};

vi.mock("../db", () => ({ connectDatabase: mocks.connectDatabase }));
vi.mock("../db/models", () => ({
  OAuthAccount: { findOne: mocks.oauthFindOne, updateOne: mocks.oauthUpdateOne, create: mocks.oauthCreate },
  User: {
    findById: mocks.userFindById,
    findOneAndUpdate: mocks.userFindOneAndUpdate,
    startSession: mocks.userStartSession,
    create: mocks.userCreate,
  },
}));

function lean(value: unknown) {
  return { lean: async () => value };
}

function inSession(value: unknown) {
  return { session: () => lean(value), ...lean(value) };
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.connectDatabase.mockResolvedValue(undefined);
  cryptoMocks.randomInt.mockReset().mockReturnValue(4721);
  mocks.userStartSession.mockResolvedValue(mongoSession);
  mocks.userFindOneAndUpdate.mockResolvedValue({ _id: "user-1" });
  mocks.userCreate.mockResolvedValue([{ _id: "user-2", username: "adalovelace-4721" }]);
  mocks.oauthCreate.mockResolvedValue([{ _id: "oauth-2" }]);
  mongoSession.withTransaction.mockReset().mockImplementation(async (callback) => callback());
  mongoSession.endSession.mockReset().mockResolvedValue(undefined);
});

describe("existing OAuth identity", () => {
  it("updates supplied claims without changing the linked user", async () => {
    mocks.oauthFindOne
      .mockReturnValueOnce(lean({ _id: "oauth-1", userId: "user-1" }))
      .mockReturnValue(inSession({ _id: "oauth-1", userId: "user-1" }));
    mocks.userFindById.mockReturnValue(inSession({ _id: "user-1", username: "ada-1234" }));

    await expect(
      findOrCreateOAuthUser("google", "subject-1", {
        email: "ada@example.com",
        emailVerified: true,
        displayName: "Ada Lovelace",
        avatarUrl: "https://images.example/ada.png",
      }),
    ).resolves.toEqual({ id: "user-1", username: "ada-1234" });
    expect(mocks.oauthUpdateOne).toHaveBeenCalledWith(
      { _id: "oauth-1" },
      { $set: expect.objectContaining({ email: "ada@example.com", emailVerified: true, displayName: "Ada Lovelace" }) },
      { session: mongoSession },
    );
    expect(mongoSession.withTransaction).toHaveBeenCalledOnce();
    expect(mocks.userFindOneAndUpdate).toHaveBeenCalledWith(
      { _id: "user-1", deletionPending: { $ne: true } },
      { $currentDate: { sharerGroupUpdatedAt: true } },
      { session: mongoSession, returnDocument: "after" },
    );
  });

  it("preserves email claims the provider omits", async () => {
    mocks.oauthFindOne
      .mockReturnValueOnce(lean({ _id: "oauth-1", userId: "user-1" }))
      .mockReturnValue(inSession({ _id: "oauth-1", userId: "user-1" }));
    mocks.userFindById.mockReturnValue(inSession({ _id: "user-1", username: "ada-1234" }));

    await findOrCreateOAuthUser("google", "subject-1", {});

    const update = mocks.oauthUpdateOne.mock.calls[0]?.[1].$set;
    expect(update).not.toHaveProperty("email");
    expect(update).not.toHaveProperty("emailVerified");
  });

  it("does not update claims when the identity has no linked user", async () => {
    mocks.oauthFindOne
      .mockReturnValueOnce(lean({ _id: "oauth-1", userId: "missing" }))
      .mockReturnValue(inSession({ _id: "oauth-1", userId: "missing" }));
    mocks.userFindById.mockReturnValue(inSession(null));

    await expect(findOrCreateOAuthUser("google", "subject-1", { email: "new@example.com" })).rejects.toThrow(
      "OAuth account has no user",
    );
    expect(mocks.oauthUpdateOne).not.toHaveBeenCalled();
  });
});

describe("first OAuth sign-in", () => {
  it("creates user and primary identity in one transaction", async () => {
    mocks.oauthFindOne.mockReturnValueOnce(lean(null)).mockReturnValueOnce({ session: () => lean(null) });
    mocks.userFindById.mockReturnValue({ session: () => lean(null) });

    await expect(findOrCreateOAuthUser("google", "subject-1", { displayName: "Ada Lovelace" })).resolves.toEqual({
      id: "user-2",
      username: "adalovelace-4721",
    });
    expect(mocks.userCreate).toHaveBeenCalledWith([{ username: expect.stringMatching(/^adalovelace-\d{4}$/) }], {
      session: mongoSession,
    });
    expect(mocks.oauthCreate).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          userId: "user-2",
          provider: "google",
          providerSubject: "subject-1",
          isPrimary: true,
        }),
      ],
      { session: mongoSession },
    );
    expect(mongoSession.withTransaction).toHaveBeenCalledOnce();
    expect(mongoSession.endSession).toHaveBeenCalledOnce();
  });

  it("retries username conflicts in a fresh transaction", async () => {
    cryptoMocks.randomInt.mockReturnValueOnce(1234).mockReturnValueOnce(5678);
    mocks.oauthFindOne.mockReturnValue({
      ...lean(null),
      session: () => lean(null),
    });
    mocks.userFindById.mockReturnValue({ ...lean(null), session: () => lean(null) });
    mocks.userCreate
      .mockRejectedValueOnce({ code: 11000, keyValue: { username: "adalovelace-1234" } })
      .mockResolvedValueOnce([{ _id: "user-2", username: "adalovelace-5678" }]);

    await expect(findOrCreateOAuthUser("google", "subject-1", { displayName: "Ada Lovelace" })).resolves.toEqual({
      id: "user-2",
      username: "adalovelace-5678",
    });
    expect(mongoSession.withTransaction).toHaveBeenCalledTimes(2);
    expect(mongoSession.endSession).toHaveBeenCalledTimes(2);
  });

  it("returns the winning identity after a provider duplicate race", async () => {
    mocks.oauthFindOne
      .mockReturnValueOnce(lean(null))
      .mockReturnValueOnce({ session: () => lean(null) })
      .mockReturnValue(inSession({ _id: "oauth-winner", userId: "winner" }));
    mocks.userFindById.mockReturnValue(inSession({ _id: "winner", username: "student-1234" }));
    mocks.oauthCreate.mockRejectedValueOnce({
      code: 11000,
      keyValue: { provider: "google", providerSubject: "subject-1" },
    });

    await expect(findOrCreateOAuthUser("google", "subject-1", {})).resolves.toEqual({
      id: "winner",
      username: "student-1234",
    });
    expect(mocks.userFindOneAndUpdate).toHaveBeenCalledWith(
      { _id: "winner", deletionPending: { $ne: true } },
      { $currentDate: { sharerGroupUpdatedAt: true } },
      { session: mongoSession, returnDocument: "after" },
    );
    expect(mocks.oauthUpdateOne).toHaveBeenCalledWith(
      { _id: "oauth-winner" },
      { $set: expect.objectContaining({ profileUpdatedAt: expect.any(Date) }) },
      { session: mongoSession },
    );
  });

  it("does not recover an unrelated duplicate as an identity race", async () => {
    mocks.oauthFindOne.mockReturnValue({ ...lean(null), session: () => lean(null) });
    const conflict = { code: 11000, keyValue: { unrelated: "duplicate" } };
    mocks.userCreate.mockRejectedValueOnce(conflict);

    await expect(findOrCreateOAuthUser("google", "subject-1", {})).rejects.toBe(conflict);
    expect(mocks.oauthFindOne).toHaveBeenCalledTimes(2);
  });
});

describe("OAuth claim validation", () => {
  it.each([
    ["invalid provider", "Google", "subject", {}],
    ["empty subject", "google", " ", {}],
    ["non-string email", "google", "subject", { email: 123 }],
    ["non-boolean verification", "google", "subject", { emailVerified: "true" }],
    ["non-string display name", "google", "subject", { displayName: 42 }],
    ["malformed avatar", "google", "subject", { avatarUrl: "https://[" }],
    ["non-HTTPS avatar", "google", "subject", { avatarUrl: "http://images.example/avatar.png" }],
  ])("rejects %s before connecting", async (_label, provider, subject, profile) => {
    await expect(findOrCreateOAuthUser(provider, subject, profile)).rejects.toThrow();
    expect(mocks.connectDatabase).not.toHaveBeenCalled();
    expect(mocks.oauthFindOne).not.toHaveBeenCalled();
  });
});
