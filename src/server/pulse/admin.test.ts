import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectDatabase: vi.fn(),
  draftFind: vi.fn(),
  draftFindOne: vi.fn(),
  draftCreate: vi.fn(),
  draftFindOneAndUpdate: vi.fn(),
  draftFindOneAndDelete: vi.fn(),
  draftExists: vi.fn(),
  draftUpdateOne: vi.fn(),
  draftDeleteOne: vi.fn(),
  roundFind: vi.fn(),
  roundFindOne: vi.fn(),
  roundFindOneAndUpdate: vi.fn(),
  roundDeleteOne: vi.fn(),
  roundExists: vi.fn(),
  roundStartSession: vi.fn(),
  roundCreate: vi.fn(),
  questionInsertMany: vi.fn(),
  questionFind: vi.fn(),
  questionDeleteMany: vi.fn(),
  voteDeleteMany: vi.fn(),
  counterFindOneAndUpdate: vi.fn(),
}));

const session = {
  withTransaction: vi.fn(async (callback: () => Promise<void>) => callback()),
  endSession: vi.fn(),
};

vi.mock("../db", () => ({ connectDatabase: mocks.connectDatabase }));
vi.mock("../db/models", () => ({
  PulseDraft: {
    schema: {},
    find: mocks.draftFind,
    findOne: mocks.draftFindOne,
    create: mocks.draftCreate,
    findOneAndUpdate: mocks.draftFindOneAndUpdate,
    findOneAndDelete: mocks.draftFindOneAndDelete,
    exists: mocks.draftExists,
    updateOne: mocks.draftUpdateOne,
    deleteOne: mocks.draftDeleteOne,
  },
  PulseRound: {
    find: mocks.roundFind,
    findOne: mocks.roundFindOne,
    findOneAndUpdate: mocks.roundFindOneAndUpdate,
    deleteOne: mocks.roundDeleteOne,
    exists: mocks.roundExists,
    startSession: mocks.roundStartSession,
    create: mocks.roundCreate,
  },
  PulseQuestion: {
    insertMany: mocks.questionInsertMany,
    find: mocks.questionFind,
    deleteMany: mocks.questionDeleteMany,
  },
  PulseVote: { deleteMany: mocks.voteDeleteMany },
  Counter: { findOneAndUpdate: mocks.counterFindOneAndUpdate },
}));

function lean(value: unknown) {
  return { lean: async () => value };
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.connectDatabase.mockResolvedValue(undefined);
  mocks.roundStartSession.mockResolvedValue(session);
  session.withTransaction.mockReset().mockImplementation(async (callback) => callback());
  session.endSession.mockReset().mockResolvedValue(undefined);
  mocks.counterFindOneAndUpdate.mockReturnValue(lean({ value: 8 }));
  mocks.questionInsertMany.mockResolvedValue([]);
  mocks.roundCreate.mockResolvedValue([]);
  mocks.draftUpdateOne.mockResolvedValue({ matchedCount: 1 });
  mocks.draftDeleteOne.mockResolvedValue({ deletedCount: 1 });
});

describe("Pulse draft validation", () => {
  it("allows incomplete ordered drafts and normalizes the optional title", async () => {
    const { validatePulseDraft } = await import("./admin");
    expect(validatePulseDraft({ title: "  Week 1 ", questions: ["", "Second", "First"] })).toEqual({
      title: "Week 1",
      questions: ["", "Second", "First"],
    });
  });

  it("rejects malformed fields and oversized drafts without requiring publish validity", async () => {
    const { PulseAdminError, validatePulseDraft } = await import("./admin");
    expect(() => validatePulseDraft({ title: 1, questions: ["x"], status: "published" })).toThrow(PulseAdminError);
    try {
      validatePulseDraft({ questions: ["x".repeat(4097)] });
      throw new Error("Expected draft validation to fail");
    } catch (error) {
      expect(error).toMatchObject({ fields: ["questions[0] exceeds the draft storage limit"] });
    }
  });
});

describe("Pulse draft persistence", () => {
  it("lists shared drafts in deterministic status and update order", async () => {
    const saved = {
      _id: "draft-1",
      title: null,
      questions: ["A"],
      status: "draft",
      revision: 2,
      createdAt: new Date("2026-12-01T00:00:00Z"),
      updatedAt: new Date("2026-12-02T00:00:00Z"),
      publishedAt: null,
      publishedRoundId: null,
    };
    mocks.draftFind.mockReturnValue({ sort: () => lean([saved]) });
    const { listPulseDrafts } = await import("./admin");

    await expect(listPulseDrafts()).resolves.toMatchObject([{ id: "draft-1", revision: 2, questions: ["A"] }]);
    expect(mocks.draftFind).toHaveBeenCalledWith({});
  });

  it("creates revision zero and compares-and-swaps draft edits", async () => {
    const created = {
      toObject: () => ({
        _id: "draft-1",
        title: null,
        questions: [],
        status: "draft",
        revision: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        publishedAt: null,
        publishedRoundId: null,
      }),
    };
    mocks.draftCreate.mockResolvedValue(created);
    mocks.draftFindOneAndUpdate.mockReturnValue(
      lean({ _id: "draft-1", title: "Week", questions: ["A"], status: "draft", revision: 1 }),
    );
    const { createPulseDraft, updatePulseDraft } = await import("./admin");

    await expect(createPulseDraft({ title: null, questions: [] })).resolves.toMatchObject({
      status: "draft",
      revision: 0,
    });
    await expect(updatePulseDraft("draft-1", 0, { title: "Week", questions: ["A"] })).resolves.toMatchObject({
      id: "draft-1",
      revision: 1,
    });
    expect(mocks.draftFindOneAndUpdate).toHaveBeenCalledWith(
      { _id: "draft-1", status: "draft", $or: [{ revision: 0 }, { revision: { $exists: false } }] },
      { $set: { title: "Week", questions: ["A"], revision: 1, updatedAt: expect.any(Date) } },
      { returnDocument: "after", runValidators: true },
    );
  });

  it("distinguishes stale or published drafts from missing records", async () => {
    mocks.draftFindOneAndDelete.mockReturnValue(lean(null));
    mocks.draftExists.mockResolvedValueOnce({ _id: "draft-1" }).mockResolvedValueOnce(null);
    const { deletePulseDraft } = await import("./admin");

    await expect(deletePulseDraft("draft-1", 4)).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(deletePulseDraft("missing", 0)).rejects.toMatchObject({ code: "not_found" });
  });

  it("publishes a valid draft atomically without locking other active rounds", async () => {
    const publishedAt = new Date("2026-12-03T00:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(publishedAt);
    mocks.draftFindOne.mockReturnValue({
      session: () =>
        lean({ _id: "draft-1", title: "Week 1", questions: [" First ", "Second"], status: "draft", revision: 2 }),
    });
    mocks.counterFindOneAndUpdate.mockReturnValueOnce(lean({ value: 12 })).mockReturnValueOnce(lean({ value: 22 }));
    const { publishPulseDraft } = await import("./admin");

    try {
      await expect(publishPulseDraft("draft-1", 2)).resolves.toEqual({
        roundId: 12,
        title: "Week 1",
        publishedAt: publishedAt.toISOString(),
      });
      expect(mocks.roundCreate).toHaveBeenCalledWith(
        [{ _id: 12, draftId: "draft-1", title: "Week 1", status: "active", revision: 0, publishedAt }],
        { session },
      );
      expect(mocks.questionInsertMany).toHaveBeenCalledWith(
        [
          { _id: 21, roundId: 12, position: 0, text: "First" },
          { _id: 22, roundId: 12, position: 1, text: "Second" },
        ],
        { session },
      );
      expect(mocks.draftUpdateOne).toHaveBeenCalledWith(
        { _id: "draft-1", status: "draft", revision: 2 },
        {
          $set: {
            status: "published",
            revision: 3,
            updatedAt: publishedAt,
            publishedAt,
            publishedRoundId: 12,
          },
        },
        { session },
      );
      expect(mocks.roundFindOneAndUpdate).not.toHaveBeenCalled();
      expect(session.withTransaction).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("unpublishes with a revision predicate and republishes the same round without clearing votes", async () => {
    const round = {
      _id: 12,
      draftId: "draft-1",
      title: "Week 1",
      status: "unpublished",
      revision: 4,
      publishedAt: new Date("2026-11-01T00:00:00Z"),
      lockedAt: new Date("2026-11-02T00:00:00Z"),
      unpublishedAt: new Date("2026-11-03T00:00:00Z"),
    };
    mocks.roundFindOneAndUpdate.mockReturnValue(lean(round));
    mocks.roundExists.mockReturnValue({ session: async () => true });
    const { transitionPulseRound } = await import("./admin");

    await expect(transitionPulseRound(12, 3, "unpublish")).resolves.toMatchObject({
      id: 12,
      status: "unpublished",
      revision: 4,
    });
    expect(mocks.roundFindOneAndUpdate).toHaveBeenCalledWith(
      { _id: 12, status: { $in: ["active", "locked"] }, revision: 3 },
      { $set: { status: "unpublished", unpublishedAt: expect.any(Date), revision: 4 } },
      { returnDocument: "after", runValidators: true, session },
    );
    expect(mocks.counterFindOneAndUpdate).toHaveBeenCalledWith(
      { _id: "pulse-round" },
      [{ $set: { value: { $add: [{ $ifNull: ["$value", 0] }, 1] } } }],
      { upsert: true, returnDocument: "after", updatePipeline: true, session },
    );

    mocks.roundFindOneAndUpdate.mockReturnValueOnce(
      lean({ ...round, status: "active", revision: 5, lockedAt: null, unpublishedAt: null }),
    );
    await expect(transitionPulseRound(12, 4, "republish")).resolves.toMatchObject({
      id: 12,
      status: "active",
      revision: 5,
      publishedAt: round.publishedAt,
    });
    expect(mocks.roundFindOneAndUpdate).toHaveBeenLastCalledWith(
      { _id: 12, status: { $in: ["unpublished"] }, revision: 4 },
      { $set: { status: "active", unpublishedAt: null, lockedAt: null, revision: 5 } },
      { returnDocument: "after", runValidators: true, session },
    );
    expect(mocks.voteDeleteMany).not.toHaveBeenCalled();
  });

  it("deletes an unpublished round, questions, votes, and linked draft in one transaction", async () => {
    const round = {
      _id: 12,
      draftId: "draft-1",
      title: "Week 1",
      status: "unpublished",
      revision: 2,
      publishedAt: new Date("2026-11-01T00:00:00Z"),
      lockedAt: null,
      unpublishedAt: new Date("2026-11-02T00:00:00Z"),
    };
    mocks.roundFindOne.mockReturnValue({ session: () => lean(round) });
    mocks.questionFind.mockReturnValue({ distinct: () => ({ session: async () => [21, 22] }) });
    mocks.roundDeleteOne.mockResolvedValue({ deletedCount: 1 });
    mocks.questionDeleteMany.mockResolvedValue({ deletedCount: 2 });
    mocks.voteDeleteMany.mockResolvedValue({ deletedCount: 4 });
    mocks.draftDeleteOne.mockResolvedValue({ deletedCount: 1 });
    const { deletePulseRound } = await import("./admin");

    await expect(deletePulseRound(12, 2)).resolves.toMatchObject({ id: 12, status: "unpublished" });
    expect(mocks.roundDeleteOne).toHaveBeenCalledWith({ _id: 12, status: "unpublished", revision: 2 }, { session });
    expect(mocks.questionDeleteMany).toHaveBeenCalledWith({ roundId: 12 }, { session });
    expect(mocks.voteDeleteMany).toHaveBeenCalledWith({ questionId: { $in: [21, 22] } }, { session });
    expect(mocks.draftDeleteOne).toHaveBeenCalledWith(
      { _id: "draft-1", status: "published", publishedRoundId: 12 },
      { session },
    );
    expect(session.withTransaction).toHaveBeenCalledOnce();
  });
});
