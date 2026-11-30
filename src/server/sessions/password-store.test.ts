import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPasswordUser, getPasswordUser } from "./store";

const mocks = vi.hoisted(() => ({ connectDatabase: vi.fn(), userCreate: vi.fn(), userFindOne: vi.fn() }));
vi.mock("../db", () => ({ connectDatabase: mocks.connectDatabase }));
vi.mock("../db/models", () => ({ User: { create: mocks.userCreate, findOne: mocks.userFindOne } }));

beforeEach(() => {
  mocks.connectDatabase.mockReset().mockResolvedValue(undefined);
  mocks.userCreate.mockReset();
  mocks.userFindOne.mockReset();
});

describe("password account persistence", () => {
  it("stores the supplied hash and connects before writing", async () => {
    mocks.userCreate.mockResolvedValue([{ _id: "user-1" }]);

    await expect(createPasswordUser("student", "bcrypt-hash")).resolves.toBe("user-1");
    expect(mocks.connectDatabase).toHaveBeenCalledOnce();
    expect(mocks.userCreate).toHaveBeenCalledExactlyOnceWith([{ username: "student", passwordHash: "bcrypt-hash" }]);
  });

  it("returns null for an unknown username", async () => {
    mocks.userFindOne.mockReturnValue({ select: () => ({ lean: async () => null }) });

    await expect(getPasswordUser("missing")).resolves.toBeNull();
  });

  it("returns OAuth-only users with a null password hash", async () => {
    mocks.userFindOne.mockReturnValue({
      select: () => ({ lean: async () => ({ _id: "user-2", username: "oauth-user", passwordHash: null }) }),
    });

    await expect(getPasswordUser("oauth-user")).resolves.toEqual({ id: "user-2", passwordHash: null });
  });
});
