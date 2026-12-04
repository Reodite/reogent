import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectDatabase: vi.fn(),
  draftFind: vi.fn(),
  draftFindOne: vi.fn(),
  draftExists: vi.fn(),
  draftUpdateOne: vi.fn(),
  roundFindOne: vi.fn(),
  roundFind: vi.fn(),
  roundFindById: vi.fn(),
  roundUpdateOne: vi.fn(),
  roundFindOneAndUpdate: vi.fn(),
  roundCreate: vi.fn(),
  roundStartSession: vi.fn(),
  questionFind: vi.fn(),
  questionFindById: vi.fn(),
  questionInsertMany: vi.fn(),
  voteAggregate: vi.fn(),
  voteFind: vi.fn(),
  voteFindOne: vi.fn(),
  voteCreate: vi.fn(),
  voteStartSession: vi.fn(),
  counterFindOneAndUpdate: vi.fn(),
  userFindOneAndUpdate: vi.fn(),
}));

const mongoSession = {
  withTransaction: vi.fn(async (callback: () => Promise<void>) => callback()),
  endSession: vi.fn(),
};

vi.mock("../db", () => ({ connectDatabase: mocks.connectDatabase }));
vi.mock("../db/models", () => ({
  PulseDraft: {
    find: mocks.draftFind,
    findOne: mocks.draftFindOne,
    exists: mocks.draftExists,
    updateOne: mocks.draftUpdateOne,
  },
  PulseRound: {
    findOne: mocks.roundFindOne,
    find: mocks.roundFind,
    findById: mocks.roundFindById,
    updateOne: mocks.roundUpdateOne,
    findOneAndUpdate: mocks.roundFindOneAndUpdate,
    create: mocks.roundCreate,
    startSession: mocks.roundStartSession,
  },
  PulseQuestion: { find: mocks.questionFind, findById: mocks.questionFindById, insertMany: mocks.questionInsertMany },
  PulseVote: {
    aggregate: mocks.voteAggregate,
    find: mocks.voteFind,
    findOne: mocks.voteFindOne,
    create: mocks.voteCreate,
    startSession: mocks.voteStartSession,
  },
  Counter: { findOneAndUpdate: mocks.counterFindOneAndUpdate },
  User: { findOneAndUpdate: mocks.userFindOneAndUpdate },
}));

function lean(value: unknown) {
  return { lean: async () => value };
}

function sessionLean(value: unknown) {
  return { session: () => lean(value) };
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.connectDatabase.mockResolvedValue(undefined);
  mocks.draftUpdateOne.mockResolvedValue({ matchedCount: 1 });
  mocks.voteStartSession.mockResolvedValue(mongoSession);
  mocks.roundStartSession.mockResolvedValue(mongoSession);
  mocks.userFindOneAndUpdate.mockResolvedValue({ _id: "u1" });
  mongoSession.withTransaction.mockReset().mockImplementation(async (callback) => callback());
  mongoSession.endSession.mockReset().mockResolvedValue(undefined);
});

describe("active Pulse feed", () => {
  it("returns an empty feed when no round is active", async () => {
    mocks.roundStartSession.mockResolvedValue(mongoSession);
    mocks.roundFind.mockReturnValue({
      sort: () => ({ session: () => lean([]) }),
    });
    const { getActiveFeed } = await import("./store");

    await expect(getActiveFeed("u1")).resolves.toEqual({ rounds: [], questions: [] });
    expect(mocks.connectDatabase).toHaveBeenCalledOnce();
    expect(mocks.questionFind).not.toHaveBeenCalled();
  });

  it("returns all active rounds and orders questions by round publication, ID, then position", async () => {
    const firstPublishedAt = new Date("2026-08-25T00:00:00Z");
    mocks.roundFind.mockReturnValue({
      sort: (order: unknown) => {
        expect(order).toEqual({ publishedAt: 1, _id: 1 });
        return {
          session: () =>
            lean([
              { _id: 3, title: "Week 1", publishedAt: firstPublishedAt, status: "active" },
              { _id: 4, title: null, publishedAt: firstPublishedAt, status: "active" },
            ]),
        };
      },
    });
    mocks.questionFind.mockReturnValue({
      sort: () => ({
        session: () =>
          lean([
            { _id: 21, roundId: 4, position: 1, text: "Round 4 second" },
            { _id: 11, roundId: 3, position: 1, text: "Round 3 second" },
            { _id: 10, roundId: 3, position: 0, text: "Round 3 first" },
            { _id: 20, roundId: 4, position: 0, text: "Round 4 first" },
          ]),
      }),
    });
    mocks.voteAggregate.mockReturnValue({
      session: async () => [
        { _id: { questionId: 10, agree: true }, count: 6 },
        { _id: { questionId: 10, agree: false }, count: 4 },
      ],
    });
    mocks.voteFind.mockReturnValue({ session: () => lean([{ questionId: 10, agree: true }]) });
    const { getActiveFeed } = await import("./store");

    await expect(getActiveFeed("u1")).resolves.toEqual({
      rounds: [
        { id: 3, title: "Week 1", publishedAt: "2026-08-25T00:00:00.000Z", status: "active" },
        { id: 4, title: null, publishedAt: "2026-08-25T00:00:00.000Z", status: "active" },
      ],
      questions: [
        {
          id: 10,
          text: "Round 3 first",
          roundId: 3,
          roundTitle: "Week 1",
          myAgree: true,
          agreeCount: 6,
          disagreeCount: 4,
        },
        {
          id: 11,
          text: "Round 3 second",
          roundId: 3,
          roundTitle: "Week 1",
          myAgree: null,
          agreeCount: 0,
          disagreeCount: 0,
        },
        { id: 20, text: "Round 4 first", roundId: 4, roundTitle: null, myAgree: null, agreeCount: 0, disagreeCount: 0 },
        {
          id: 21,
          text: "Round 4 second",
          roundId: 4,
          roundTitle: null,
          myAgree: null,
          agreeCount: 0,
          disagreeCount: 0,
        },
      ],
    });
    expect(mocks.roundFind).toHaveBeenCalledWith({ status: "active" });
    expect(mongoSession.withTransaction).toHaveBeenCalledWith(expect.any(Function), {
      readConcern: { level: "snapshot" },
    });
  });
});

describe("Pulse history", () => {
  it("returns no history without reading questions", async () => {
    mocks.roundStartSession.mockResolvedValue(mongoSession);
    mocks.roundFind.mockReturnValue({
      sort: () => ({ limit: () => ({ session: () => lean([]) }) }),
    });
    const { getRoundHistory } = await import("./store");

    await expect(getRoundHistory("u1")).resolves.toEqual([]);
    expect(mongoSession.withTransaction).toHaveBeenCalledWith(expect.any(Function), {
      readConcern: { level: "snapshot" },
    });
    expect(mocks.questionFind).not.toHaveBeenCalled();
    expect(mongoSession.endSession).toHaveBeenCalledOnce();
  });

  it("loads round questions and votes in the same snapshot transaction", async () => {
    mocks.roundFind.mockImplementation((filter: unknown) => {
      expect(filter).toEqual({ status: { $in: ["active", "locked"] } });
      return {
        sort: () => ({
          limit: () => ({
            session: () => lean([{ _id: 2, title: "Week 2", publishedAt: new Date(), status: "locked" }]),
          }),
        }),
      };
    });
    mocks.questionFind.mockReturnValue({
      sort: () => ({ session: () => lean([{ _id: 20, text: "Q", roundId: 2, position: 0 }]) }),
    });
    mocks.voteAggregate.mockReturnValue({ session: async () => [{ _id: { questionId: 20, agree: true }, count: 3 }] });
    mocks.voteFind.mockReturnValue({ session: () => lean([{ questionId: 20, agree: false }]) });
    const { getRoundHistory } = await import("./store");

    await expect(getRoundHistory("u1")).resolves.toMatchObject([
      {
        round: { id: 2, title: "Week 2", status: "locked" },
        questions: [{ id: 20, text: "Q", myAgree: false, agreeCount: 3, disagreeCount: 0 }],
      },
    ]);
    expect(mongoSession.withTransaction).toHaveBeenCalledOnce();
  });
});

describe("vote persistence", () => {
  it("stores a vote and returns its tally inside one transaction", async () => {
    mocks.questionFindById.mockReturnValue(sessionLean({ _id: 10, roundId: 3 }));
    mocks.voteFindOne.mockReturnValueOnce(sessionLean(null)).mockReturnValueOnce(sessionLean({ agree: true }));
    mocks.roundFindById.mockReturnValue(sessionLean({ _id: 3, status: "active" }));
    mocks.roundUpdateOne.mockResolvedValue({ matchedCount: 1 });
    mocks.voteCreate.mockResolvedValue([]);
    mocks.voteAggregate.mockReturnValue({ session: async () => [{ _id: true, count: 1 }] });
    const { castVote } = await import("./store");

    await expect(castVote("u1", 10, true)).resolves.toEqual({ agree: true, agreeCount: 1, disagreeCount: 0 });
    expect(mocks.roundUpdateOne).toHaveBeenCalledWith(
      { _id: 3, status: "active" },
      { $inc: { voteRevision: 1 } },
      { session: mongoSession },
    );
    expect(mongoSession.withTransaction).toHaveBeenCalledOnce();
  });

  it("returns a stored vote after the round locks and rejects a new vote", async () => {
    mocks.questionFindById.mockReturnValue(sessionLean({ _id: 10, roundId: 3 }));
    mocks.roundFindById.mockReturnValue(sessionLean({ _id: 3, status: "locked" }));
    mocks.voteFindOne.mockReturnValueOnce(sessionLean({ agree: false })).mockReturnValueOnce(sessionLean(null));
    mocks.voteAggregate.mockReturnValue({ session: async () => [{ _id: false, count: 1 }] });
    const { castVote } = await import("./store");

    await expect(castVote("u1", 10, true)).resolves.toEqual({ agree: false, agreeCount: 0, disagreeCount: 1 });
    expect(mocks.voteCreate).not.toHaveBeenCalled();
  });

  it("does not return a stored vote for a question in an unpublished round", async () => {
    mocks.questionFindById.mockReturnValue(sessionLean({ _id: 10, roundId: 3 }));
    mocks.roundFindById.mockReturnValue(sessionLean({ _id: 3, status: "unpublished" }));
    mocks.voteFindOne.mockReturnValue(sessionLean({ agree: true }));
    const { castVote } = await import("./store");

    await expect(castVote("u1", 10, false)).resolves.toBeNull();
    expect(mocks.voteCreate).not.toHaveBeenCalled();
    expect(mocks.voteAggregate).not.toHaveBeenCalled();
  });

  it("retries transient transaction failures with a new session", async () => {
    mongoSession.withTransaction
      .mockRejectedValueOnce({ code: 112 })
      .mockImplementationOnce(async (callback) => callback());
    mocks.questionFindById.mockReturnValue(sessionLean(null));
    const { castVote } = await import("./store");

    await expect(castVote("u1", 10, true)).resolves.toBeNull();
    expect(mongoSession.withTransaction).toHaveBeenCalledTimes(2);
    expect(mongoSession.endSession).toHaveBeenCalledTimes(2);
  });

  it("does not recover unrelated duplicate-key failures", async () => {
    mocks.questionFindById.mockReturnValue(sessionLean({ _id: 10, roundId: 3 }));
    mocks.voteFindOne.mockReturnValue(sessionLean(null));
    mocks.roundFindById.mockReturnValue(sessionLean({ _id: 3, status: "active" }));
    mocks.roundUpdateOne.mockResolvedValue({ matchedCount: 1 });
    const conflict = { code: 11000, keyValue: { _id: "other" } };
    mocks.voteCreate.mockRejectedValueOnce(conflict);
    const { castVote } = await import("./store");

    await expect(castVote("u1", 10, true)).rejects.toBe(conflict);
  });
});

describe("round publishing", () => {
  it("locks the current round and inserts a new round and questions atomically", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-03T00:00:00.000Z"));
    mocks.roundFindOneAndUpdate.mockReturnValue(lean({ _id: 2 }));
    mocks.counterFindOneAndUpdate.mockReturnValueOnce(lean({ value: 3 })).mockReturnValueOnce(lean({ value: 2 }));
    mocks.roundCreate.mockResolvedValue([]);
    mocks.questionInsertMany.mockResolvedValue([]);
    const { publishRound } = await import("./store");

    try {
      await expect(publishRound({ title: "Week 3", questions: ["A", "B"] })).resolves.toEqual({
        lockedRoundId: 2,
        roundId: 3,
        publishedAt: "2026-12-03T00:00:00.000Z",
      });
      expect(mocks.roundCreate).toHaveBeenCalledWith(
        [
          {
            _id: 3,
            draftId: null,
            title: "Week 3",
            status: "active",
            revision: 0,
            publishedAt: new Date("2026-12-03T00:00:00.000Z"),
          },
        ],
        { session: mongoSession },
      );
      expect(mocks.roundFindOneAndUpdate).toHaveBeenCalledWith(
        { status: "active" },
        { $set: { status: "locked", lockedAt: expect.any(Date) }, $inc: { revision: 1 } },
        { returnDocument: "after", session: mongoSession },
      );
      expect(mocks.questionInsertMany).toHaveBeenCalledWith(
        [
          { _id: 1, roundId: 3, position: 0, text: "A" },
          { _id: 2, roundId: 3, position: 1, text: "B" },
        ],
        { session: mongoSession },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("allocates IDs from missing counters and retries transient transaction failures", async () => {
    mongoSession.withTransaction
      .mockRejectedValueOnce({ code: 112 })
      .mockImplementationOnce(async (callback) => callback());
    mocks.roundFindOneAndUpdate.mockReturnValue(lean(null));
    mocks.counterFindOneAndUpdate.mockReturnValueOnce(lean({ value: 1 })).mockReturnValueOnce(lean({ value: 2 }));
    mocks.roundCreate.mockResolvedValue([]);
    mocks.questionInsertMany.mockResolvedValue([]);
    const { publishRound } = await import("./store");

    await expect(publishRound({ title: null, questions: ["A", "B"] })).resolves.toEqual({
      lockedRoundId: null,
      roundId: 1,
      publishedAt: expect.any(String),
    });
    expect(mocks.counterFindOneAndUpdate.mock.calls[0]?.[2]).toMatchObject({ updatePipeline: true });
    expect(mongoSession.withTransaction).toHaveBeenCalledTimes(2);
    expect(mongoSession.endSession).toHaveBeenCalledTimes(2);
  });

  it("publishes a revision-checked draft through the shared round transaction", async () => {
    const publishedAt = new Date("2026-12-03T00:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(publishedAt);
    mocks.draftFindOne.mockReturnValue({
      session: () =>
        lean({ _id: "draft-1", title: "Week 1", questions: ["First", "Second"], status: "draft", revision: 3 }),
    });
    mocks.counterFindOneAndUpdate.mockReturnValueOnce(lean({ value: 12 })).mockReturnValueOnce(lean({ value: 22 }));
    mocks.roundCreate.mockResolvedValue([]);
    mocks.questionInsertMany.mockResolvedValue([]);
    const { publishDraftRound } = await import("./store");

    try {
      await expect(publishDraftRound("draft-1", 3)).resolves.toEqual({
        roundId: 12,
        title: "Week 1",
        publishedAt: publishedAt.toISOString(),
      });
      expect(mocks.draftFindOne).toHaveBeenCalledWith({ _id: "draft-1", status: "draft", revision: 3 });
      expect(mocks.roundCreate).toHaveBeenCalledWith(
        [{ _id: 12, draftId: "draft-1", title: "Week 1", status: "active", revision: 0, publishedAt }],
        { session: mongoSession },
      );
      expect(mocks.questionInsertMany).toHaveBeenCalledWith(
        [
          { _id: 21, roundId: 12, position: 0, text: "First" },
          { _id: 22, roundId: 12, position: 1, text: "Second" },
        ],
        { session: mongoSession },
      );
      expect(mocks.draftUpdateOne).toHaveBeenCalledWith(
        { _id: "draft-1", status: "draft", revision: 3 },
        {
          $set: {
            status: "published",
            revision: 4,
            updatedAt: publishedAt,
            publishedAt,
            publishedRoundId: 12,
          },
        },
        { session: mongoSession },
      );
      expect(mocks.roundFindOneAndUpdate).not.toHaveBeenCalled();
      expect(mongoSession.withTransaction).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
