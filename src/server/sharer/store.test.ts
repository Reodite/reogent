import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectDatabase: vi.fn(),
  personFindById: vi.fn(),
  personFindOneAndUpdate: vi.fn(),
  groupStartSession: vi.fn(),
  groupCreate: vi.fn(),
  groupFind: vi.fn(),
  groupExists: vi.fn(),
  groupUpdateOne: vi.fn(),
  groupFindOneAndUpdate: vi.fn(),
  groupFindById: vi.fn(),
  memberCreate: vi.fn(),
  memberFind: vi.fn(),
  memberAggregate: vi.fn(),
  memberExists: vi.fn(),
  memberDeleteOne: vi.fn(),
  memberCountDocuments: vi.fn(),
  userUpdateOne: vi.fn(),
  userFindById: vi.fn(),
  userFindOneAndUpdate: vi.fn(),
  userStartSession: vi.fn(),
  userExists: vi.fn(),
  userFind: vi.fn(),
  peopleFind: vi.fn(),
}));

const mongoSession = {
  withTransaction: vi.fn(async (callback: () => Promise<void>) => callback()),
  endSession: vi.fn(),
};

vi.mock("../db", () => ({ connectDatabase: mocks.connectDatabase }));
vi.mock("../db/models", () => ({
  SharerPerson: {
    findById: mocks.personFindById,
    findOneAndUpdate: mocks.personFindOneAndUpdate,
    find: mocks.peopleFind,
  },
  SharerGroup: {
    startSession: mocks.groupStartSession,
    create: mocks.groupCreate,
    findById: mocks.groupFindById,
    findOneAndUpdate: mocks.groupFindOneAndUpdate,
    find: mocks.groupFind,
    exists: mocks.groupExists,
    updateOne: mocks.groupUpdateOne,
  },
  SharerGroupMember: {
    create: mocks.memberCreate,
    find: mocks.memberFind,
    aggregate: mocks.memberAggregate,
    exists: mocks.memberExists,
    deleteOne: mocks.memberDeleteOne,
    countDocuments: mocks.memberCountDocuments,
  },
  User: {
    find: mocks.userFind,
    updateOne: mocks.userUpdateOne,
    findById: mocks.userFindById,
    findOneAndUpdate: mocks.userFindOneAndUpdate,
    startSession: mocks.userStartSession,
    exists: mocks.userExists,
  },
}));

function lean(value: unknown) {
  return { lean: async () => value };
}

function existsInSession(value: unknown) {
  return { session: async () => value };
}

const {
  createGroup,
  getGroup,
  getGroupForMember,
  joinGroup,
  leaveGroup,
  listGroups,
  savePerson,
  CODE_PATTERN,
  MAX_GROUPS_PER_USER,
  MAX_GROUP_MEMBERS,
} = await import("./store");

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.connectDatabase.mockResolvedValue(undefined);
  mocks.userExists.mockResolvedValue({ _id: "u1" });
  mocks.groupStartSession.mockResolvedValue(mongoSession);
  mocks.userUpdateOne.mockResolvedValue({ matchedCount: 1 });
  mocks.groupUpdateOne.mockResolvedValue({ matchedCount: 1 });
  mocks.userFindOneAndUpdate.mockResolvedValue({ _id: "u1" });
  mocks.userStartSession.mockResolvedValue(mongoSession);
  mocks.groupFindOneAndUpdate.mockResolvedValue({ _id: "aB12cD34" });
  mongoSession.withTransaction.mockReset().mockImplementation(async (callback) => callback());
  mongoSession.endSession.mockReset().mockResolvedValue(undefined);
});

describe("person persistence", () => {
  it("stores caller data with server-owned identity and timestamp", async () => {
    mocks.personFindOneAndUpdate.mockResolvedValue(undefined);
    const schedule = { sections: [], importedAt: "2026-01-01T00:00:00.000Z" };
    const saved = await savePerson("u1", {
      handle: "ada",
      avatar: { kind: "emoji", emoji: "🦊", color: "#4d9de0" },
      schedule,
    });

    expect(saved).toMatchObject({ id: "u1", handle: "ada", schedule });
    expect(mocks.connectDatabase).toHaveBeenCalledOnce();
    expect(mocks.personFindOneAndUpdate).toHaveBeenCalledWith(
      { _id: "u1" },
      { $set: { person: { ...saved, updatedAt: expect.any(String) }, updatedAt: expect.any(Date) } },
      { upsert: true, runValidators: true, session: mongoSession },
    );
  });

  it("rejects malformed person data before connecting or writing", async () => {
    await expect(savePerson("u1", { handle: "ada", avatar: {}, schedule: null })).rejects.toThrow("value.avatar.kind");
    expect(mocks.connectDatabase).not.toHaveBeenCalled();
    expect(mocks.personFindOneAndUpdate).not.toHaveBeenCalled();
  });

  it("rejects a missing user reference before upserting", async () => {
    mocks.userFindOneAndUpdate.mockResolvedValue(null);
    await expect(
      savePerson("missing", {
        handle: "ada",
        avatar: { kind: "initials", initials: "AD", color: "#4d9de0" },
        schedule: null,
      }),
    ).rejects.toThrow("User reference does not exist");
    expect(mocks.personFindOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe("group creation", () => {
  it("creates the group and creator membership in one transaction", async () => {
    mocks.userUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.memberCountDocuments.mockReturnValue({ session: () => 0 });
    mocks.groupCreate.mockResolvedValue([]);
    mocks.memberCreate.mockResolvedValue([]);
    mocks.groupFindById.mockReturnValue(
      lean({ _id: "aB12cD34", name: "Crew", createdBy: "u1", createdAt: new Date() }),
    );
    mocks.memberFind.mockReturnValue({
      sort: () => lean([{ groupCode: "aB12cD34", userId: "u1", joinedAt: new Date() }]),
    });
    mocks.userFind.mockReturnValue({ select: () => lean([{ _id: "u1", username: "ada" }]) });
    mocks.peopleFind.mockReturnValue(lean([]));

    const group = await createGroup("u1", "Crew");

    expect(group.group?.name).toBe("Crew");
    expect(group.reason).toBeNull();
    const code = mocks.groupCreate.mock.calls[0]?.[0][0]._id;
    expect(code).toMatch(CODE_PATTERN);
    expect(code).toHaveLength(8);
    expect(mocks.groupCreate).toHaveBeenCalledWith([{ _id: code, name: "Crew", createdBy: "u1" }], {
      ordered: true,
      session: mongoSession,
    });
    expect(mocks.memberCreate).toHaveBeenCalledWith([{ groupCode: code, userId: "u1" }], {
      ordered: true,
      session: mongoSession,
    });
    expect(mocks.userUpdateOne).toHaveBeenCalledWith(
      { _id: "u1", deletionPending: { $ne: true } },
      { $currentDate: { sharerGroupUpdatedAt: true } },
      { session: mongoSession },
    );
  });

  it("rejects group creation at the 50-group user cap", async () => {
    mocks.memberCountDocuments.mockReturnValue({ session: () => MAX_GROUPS_PER_USER });

    await expect(createGroup("u1", "Crew")).resolves.toEqual({ group: null, reason: "group-limit" });
    expect(mocks.groupCreate).not.toHaveBeenCalled();
    expect(mocks.memberCreate).not.toHaveBeenCalled();
  });

  it("retries only a group ID collision", async () => {
    mocks.groupCreate.mockRejectedValueOnce({ code: 11000, keyPattern: { _id: 1 } }).mockResolvedValueOnce([]);
    mocks.memberCreate.mockResolvedValue([]);
    mocks.groupFindById.mockReturnValue(lean(null));

    mocks.userUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.memberCountDocuments.mockReturnValue({ session: () => 0 });
    await expect(createGroup("u1", "Crew")).resolves.toEqual({ group: null, reason: "allocation-failed" });
    expect(mocks.groupCreate).toHaveBeenCalledTimes(2);

    const conflict = { code: 11000, keyValue: { groupCode: "other", userId: "u1" } };
    mocks.groupCreate.mockRejectedValueOnce(conflict);
    await expect(createGroup("u1", "Crew")).rejects.toBe(conflict);
  });
});

describe("group reads", () => {
  it("returns null for an unknown group without loading members", async () => {
    mocks.groupFindById.mockReturnValue(lean(null));

    await expect(getGroup("zzzzzzzz")).resolves.toBeNull();
    expect(mocks.memberFind).not.toHaveBeenCalled();
    expect(mocks.connectDatabase).toHaveBeenCalledOnce();
  });

  it("uses uploaded people and falls back to member usernames", async () => {
    mocks.groupFindById.mockReturnValue(
      lean({ _id: "aB12cD34", name: "Crew", createdBy: "u1", createdAt: new Date("2026-01-01") }),
    );
    mocks.memberFind.mockReturnValue({
      sort: () =>
        lean([
          { userId: "u1", joinedAt: new Date() },
          { userId: "u2", joinedAt: new Date() },
        ]),
    });
    mocks.userFind.mockReturnValue({
      select: () =>
        lean([
          { _id: "u1", username: "ada" },
          { _id: "u2", username: "grace" },
        ]),
    });
    mocks.peopleFind.mockReturnValue(lean([{ _id: "u1", person: { id: "u1", handle: "Ada", updatedAt: "x" } }]));

    await expect(getGroup("aB12cD34")).resolves.toMatchObject({
      members: [
        { id: "u1", handle: "Ada" },
        { id: "u2", handle: "grace", schedule: null },
      ],
    });
  });

  it("checks membership before reading private group detail", async () => {
    mocks.memberExists.mockResolvedValueOnce(null);
    await expect(getGroupForMember("u2", "aB12cD34")).resolves.toBeNull();
    expect(mocks.groupFindById).not.toHaveBeenCalled();
  });
});

describe("group membership", () => {
  it("does not join an unknown group", async () => {
    mocks.memberExists.mockReturnValue({ session: () => lean(null) });
    mocks.userUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.groupUpdateOne.mockResolvedValue({ matchedCount: 0 });
    mocks.groupExists.mockReturnValue(existsInSession(null));

    await expect(joinGroup("u1", "zzzzzzzz")).resolves.toEqual({ group: null, reason: "unknown-group" });
    expect(mocks.memberCreate).not.toHaveBeenCalled();
  });

  it("creates membership transactionally and returns the group", async () => {
    mocks.memberExists.mockReturnValue({ session: () => lean(null) });
    mocks.userUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.groupUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.memberCountDocuments.mockReturnValueOnce({ session: () => 1 }).mockReturnValueOnce({ session: () => 1 });
    mocks.groupFindById.mockReturnValue(
      lean({ _id: "aB12cD34", name: "Crew", createdBy: "u1", createdAt: new Date() }),
    );
    mocks.groupExists.mockReturnValue(existsInSession({ _id: "aB12cD34" }));
    mocks.memberCreate.mockResolvedValue([]);
    mocks.memberFind.mockReturnValue({ sort: () => lean([]) });
    mocks.userFind.mockReturnValue({ select: () => lean([]) });
    mocks.peopleFind.mockReturnValue(lean([]));

    await expect(joinGroup("u1", "aB12cD34")).resolves.toMatchObject({
      group: { code: "aB12cD34" },
      reason: null,
    });
    expect(mocks.memberCreate).toHaveBeenCalledWith([{ groupCode: "aB12cD34", userId: "u1" }], {
      ordered: true,
      session: mongoSession,
    });
  });

  it("allows an existing member to rejoin at the user and member caps", async () => {
    mocks.memberExists.mockReturnValue({ session: () => lean({ groupCode: "aB12cD34", userId: "u1" }) });
    mocks.groupFindById.mockReturnValue(
      lean({ _id: "aB12cD34", name: "Crew", createdBy: "u1", createdAt: new Date() }),
    );
    mocks.memberFind.mockReturnValue({ sort: () => lean([]) });
    mocks.userFind.mockReturnValue({ select: () => lean([]) });
    mocks.peopleFind.mockReturnValue(lean([]));

    await expect(joinGroup("u1", "aB12cD34")).resolves.toMatchObject({ group: { code: "aB12cD34" }, reason: null });
    expect(mocks.memberCreate).not.toHaveBeenCalled();
  });

  it("rejects a join when the user already belongs to 50 groups", async () => {
    mocks.memberExists.mockReturnValue({ session: () => lean(null) });
    mocks.userUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.groupUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.memberCountDocuments.mockReturnValueOnce({ session: () => MAX_GROUPS_PER_USER });

    await expect(joinGroup("u1", "aB12cD34")).resolves.toEqual({ group: null, reason: "group-limit" });
    expect(mocks.memberCreate).not.toHaveBeenCalled();
  });

  it("rejects a join when the group already has 20 members", async () => {
    mocks.memberExists.mockReturnValue({ session: () => lean(null) });
    mocks.userUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.groupUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.memberCountDocuments
      .mockReturnValueOnce({ session: () => 2 })
      .mockReturnValueOnce({ session: () => MAX_GROUP_MEMBERS });
    await expect(joinGroup("u1", "aB12cD34")).resolves.toEqual({ group: null, reason: "member-limit" });
    expect(mocks.memberCreate).not.toHaveBeenCalled();
  });

  it("retries an exact membership conflict when leave won the race", async () => {
    let memberExistsCalls = 0;
    mocks.memberExists.mockImplementation(() => {
      memberExistsCalls++;
      if (memberExistsCalls === 2) return Promise.resolve(null);
      return { session: () => lean(null) };
    });
    mocks.memberCreate
      .mockRejectedValueOnce({ code: 11000, keyValue: { groupCode: "aB12cD34", userId: "u1" } })
      .mockResolvedValueOnce([]);
    mocks.userUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.groupUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.memberCountDocuments.mockReturnValue({ session: () => 1 });
    mocks.groupExists.mockResolvedValue({ _id: "aB12cD34" });
    mocks.groupFindById.mockReturnValue(
      lean({ _id: "aB12cD34", name: "Crew", createdBy: "u1", createdAt: new Date() }),
    );
    mocks.memberFind.mockReturnValue({ sort: () => lean([]) });
    mocks.userFind.mockReturnValue({ select: () => lean([]) });
    mocks.peopleFind.mockReturnValue(lean([]));

    await expect(joinGroup("u1", "aB12cD34")).resolves.toMatchObject({
      group: { code: "aB12cD34" },
      reason: null,
    });
    expect(mocks.memberCreate).toHaveBeenCalledTimes(2);
  });

  it("propagates unrelated unique constraints", async () => {
    mocks.memberExists.mockReturnValue({ session: () => lean(null) });
    mocks.userUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.groupUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.memberCountDocuments.mockReturnValue({ session: () => 1 });
    mocks.groupExists.mockReturnValue(existsInSession({ _id: "aB12cD34" }));
    const conflict = { code: 11000, keyValue: { _id: "unrelated" } };
    mocks.memberCreate.mockRejectedValueOnce(conflict);

    await expect(joinGroup("u1", "aB12cD34")).rejects.toBe(conflict);
  });

  it("reports whether membership was removed", async () => {
    mocks.memberDeleteOne.mockResolvedValue({ deletedCount: 0 });

    await expect(leaveGroup("u1", "aB12cD34")).resolves.toBe(false);
    expect(mocks.memberDeleteOne).toHaveBeenCalledWith(
      { groupCode: "aB12cD34", userId: "u1" },
      { session: mongoSession },
    );
  });

  it("frees the user's group slot when leaving", async () => {
    mocks.memberDeleteOne.mockResolvedValue({ deletedCount: 1 });
    mocks.userUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.groupUpdateOne.mockResolvedValue({ matchedCount: 1 });

    await expect(leaveGroup("u1", "aB12cD34")).resolves.toBe(true);
    expect(mongoSession.withTransaction).toHaveBeenCalledOnce();
  });

  it("uses memberships as the source of truth for quota checks", async () => {
    mocks.memberExists.mockReturnValue({ session: () => lean(null) });
    mocks.userUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.groupUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.memberCountDocuments.mockReturnValueOnce({ session: () => 49 }).mockReturnValueOnce({ session: () => 19 });
    mocks.memberCreate.mockResolvedValue([]);
    mocks.groupExists.mockReturnValue(existsInSession({ _id: "aB12cD34" }));
    mocks.groupFindById.mockReturnValue(
      lean({ _id: "aB12cD34", name: "Crew", createdBy: "u1", createdAt: new Date() }),
    );
    mocks.memberFind.mockReturnValue({ sort: () => lean([]) });
    mocks.userFind.mockReturnValue({ select: () => lean([]) });
    mocks.peopleFind.mockReturnValue(lean([]));

    await joinGroup("u1", "aB12cD34");

    expect(mocks.memberCountDocuments).toHaveBeenNthCalledWith(1, { userId: "u1" });
    expect(mocks.memberCountDocuments).toHaveBeenNthCalledWith(2, { groupCode: "aB12cD34" });
  });
});

describe("group lists", () => {
  it("limits results to the caller's memberships", async () => {
    mocks.memberFind.mockReturnValue({ sort: () => lean([{ groupCode: "aB12cD34" }]) });
    mocks.groupFind.mockReturnValue({
      sort: () => lean([{ _id: "aB12cD34", name: "Crew", createdAt: new Date("2026-01-01") }]),
    });
    mocks.memberAggregate.mockResolvedValue([{ _id: "aB12cD34", count: 3 }]);

    await expect(listGroups("u1")).resolves.toEqual([
      { code: "aB12cD34", name: "Crew", memberCount: 3, updatedAt: "2026-01-01T00:00:00.000Z" },
    ]);
    expect(mocks.memberFind).toHaveBeenCalledWith({ userId: "u1" });
  });
});
