import type { ClientSession } from "mongoose";
import { connectDatabase } from "../db";
import { Counter, PulseDraft, PulseQuestion, PulseRound as PulseRoundModel, PulseVote, User } from "../db/models";
import { PulseAdminError } from "./errors";
import { validatePulseRound } from "./validation";

/** Metadata for the round currently accepting votes. */
export interface PulseRound {
  id: number;
  title: string | null;
  publishedAt: string;
  status: "active" | "locked";
}

/** A feed question with the caller's stored vote and the current tallies. */
export interface PulseFeedQuestion {
  id: number;
  text: string;
  roundId: number;
  roundTitle: string | null;
  /** Null until the caller votes. */
  myAgree: boolean | null;
  agreeCount: number;
  disagreeCount: number;
}

/** Result of a vote: the stored direction (first write wins) and fresh tallies. */
export interface PulseVoteTally {
  agree: boolean;
  agreeCount: number;
  disagreeCount: number;
}

async function questionsForRounds(
  rounds: { _id: number; title?: string | null }[],
  userId: string,
  session?: ClientSession,
): Promise<PulseFeedQuestion[]> {
  if (rounds.length === 0) return [];
  const roundIds = rounds.map(({ _id }) => _id);
  const roundOrder = new Map(rounds.map((round, index) => [round._id, index]));
  const questions = await PulseQuestion.find({ roundId: { $in: roundIds } })
    .sort({ position: 1 })
    .session(session ?? null)
    .lean();
  if (questions.length === 0) return [];
  const questionIds = questions.map(({ _id }) => _id);
  const votesQuery = PulseVote.aggregate([
    { $match: { questionId: { $in: questionIds } } },
    { $group: { _id: { questionId: "$questionId", agree: "$agree" }, count: { $sum: 1 } } },
  ]).session(session ?? null);
  const callerVotesQuery = PulseVote.find({ questionId: { $in: questionIds }, userId })
    .session(session ?? null)
    .lean();
  const [votes, callerVotes] = session
    ? [await votesQuery, await callerVotesQuery]
    : await Promise.all([votesQuery, callerVotesQuery]);
  const myVotes = new Map(callerVotes.map((vote) => [vote.questionId, vote.agree]));
  const tallies = new Map<number, { agree: number; disagree: number }>();
  const roundTitles = new Map(rounds.map(({ _id, title }) => [_id, title ?? null]));
  const positions = new Map(questions.map(({ _id, position }) => [_id, position]));
  for (const vote of votes as { _id: { questionId: number; agree: boolean }; count: number }[]) {
    const tally = tallies.get(vote._id.questionId) ?? { agree: 0, disagree: 0 };
    tally[vote._id.agree ? "agree" : "disagree"] = vote.count;
    tallies.set(vote._id.questionId, tally);
  }
  return questions
    .map((question) => {
      const tally = tallies.get(question._id) ?? { agree: 0, disagree: 0 };
      return {
        id: question._id,
        text: question.text,
        roundId: question.roundId,
        roundTitle: roundTitles.get(question.roundId) ?? null,
        myAgree: myVotes.get(question._id) ?? null,
        agreeCount: tally.agree,
        disagreeCount: tally.disagree,
      };
    })
    .sort(
      (left, right) =>
        (roundOrder.get(left.roundId) ?? Number.MAX_SAFE_INTEGER) -
          (roundOrder.get(right.roundId) ?? Number.MAX_SAFE_INTEGER) ||
        (positions.get(left.id) ?? 0) - (positions.get(right.id) ?? 0),
    );
}

function toRound(round: {
  _id: number;
  title?: string | null;
  publishedAt: Date;
  status: "active" | "locked" | "unpublished";
}): PulseRound {
  if (round.status === "unpublished") throw new Error("Cannot expose an unpublished Pulse round");
  return {
    id: round._id,
    title: round.title ?? null,
    publishedAt: round.publishedAt.toISOString(),
    status: round.status,
  };
}

/** All active round questions in publication order, with caller votes and tallies. */
export async function getActiveFeed(userId: string): Promise<{ rounds: PulseRound[]; questions: PulseFeedQuestion[] }> {
  await connectDatabase();
  const session = await PulseRoundModel.startSession();
  try {
    let feed: { rounds: PulseRound[]; questions: PulseFeedQuestion[] } = { rounds: [], questions: [] };
    await session.withTransaction(
      async () => {
        const rounds = await PulseRoundModel.find({ status: "active" })
          .sort({ publishedAt: 1, _id: 1 })
          .session(session)
          .lean();
        feed = { rounds: rounds.map(toRound), questions: await questionsForRounds(rounds, userId, session) };
      },
      { readConcern: { level: "snapshot" } },
    );
    return feed;
  } finally {
    await session.endSession();
  }
}

/**
 * Public active and locked rounds newest first (at most `limit`), each with its
 * questions in seed order, tallies, and the caller's vote. The route hides
 * active tallies until the caller votes.
 */
export async function getRoundHistory(
  userId: string,
  limit = 10,
): Promise<{ round: PulseRound; questions: PulseFeedQuestion[] }[]> {
  await connectDatabase();
  const session = await PulseRoundModel.startSession();
  try {
    let history: { round: PulseRound; questions: PulseFeedQuestion[] }[] = [];
    await session.withTransaction(
      async () => {
        const rounds = await PulseRoundModel.find({ status: { $in: ["active", "locked"] } })
          .sort({ publishedAt: -1, _id: -1 })
          .limit(limit)
          .session(session)
          .lean();
        history = [];
        for (const round of rounds) {
          history.push({ round: toRound(round), questions: await questionsForRounds([round], userId, session) });
        }
      },
      { readConcern: { level: "snapshot" } },
    );
    return history;
  } finally {
    await session.endSession();
  }
}

/**
 * Records a vote. First write wins and the active-round check and vote insert
 * share a transaction. Returns null for unknown questions or inactive rounds.
 */
export async function castVote(userId: string, questionId: number, agree: boolean): Promise<PulseVoteTally | null> {
  await connectDatabase();
  for (let attempt = 0; attempt < 3; attempt++) {
    const session = await PulseVote.startSession();
    let result: PulseVoteTally | null = null;
    try {
      await session.withTransaction(async () => {
        result = null;
        const user = await User.findOneAndUpdate(
          { _id: userId, deletionPending: { $ne: true } },
          { $currentDate: { sharerGroupUpdatedAt: true } },
          { session, returnDocument: "after" },
        );
        if (!user) return;
        const question = await PulseQuestion.findById(questionId).session(session).lean();
        if (!question) return;
        const round = await PulseRoundModel.findById(question.roundId).session(session).lean();
        if (round?.status === "unpublished") return;
        const existing = await PulseVote.findOne({ questionId, userId }).session(session).lean();
        if (existing) {
          const votes = await voteCounts(questionId, session);
          result = voteTally(existing.agree, votes);
          return;
        }
        if (round?.status !== "active") return;
        const active = await PulseRoundModel.updateOne(
          { _id: question.roundId, status: "active" },
          { $inc: { voteRevision: 1 } },
          { session },
        );
        if (!active.matchedCount) return;
        await PulseVote.create([{ questionId, userId, agree }], { session });
        const saved = await PulseVote.findOne({ questionId, userId }).session(session).lean();
        result = voteTally(saved?.agree, await voteCounts(questionId, session));
      });
      return result;
    } catch (error) {
      if (isVoteDuplicate(error, questionId, userId)) {
        const existing = await PulseVote.findOne({ questionId, userId }).lean();
        if (!existing) throw error;
        return voteTally(existing.agree, await voteCounts(questionId));
      }
      if (!isTransientTransactionError(error) || attempt === 2) throw error;
    } finally {
      await session.endSession();
    }
    if (attempt < 2) await waitForTransactionRetry(attempt);
  }
  return null;
}

async function voteCounts(questionId: number, session?: ClientSession): Promise<{ _id: boolean; count: number }[]> {
  return (await PulseVote.aggregate([
    { $match: { questionId } },
    { $group: { _id: "$agree", count: { $sum: 1 } } },
  ]).session(session ?? null)) as { _id: boolean; count: number }[];
}

function voteTally(agree: boolean | undefined, votes: { _id: boolean; count: number }[]): PulseVoteTally | null {
  if (agree === undefined) return null;
  return {
    agree,
    agreeCount: votes.find(({ _id }) => _id)?.count ?? 0,
    disagreeCount: votes.find(({ _id }) => !_id)?.count ?? 0,
  };
}

function isVoteDuplicate(error: unknown, questionId: number, userId: string): boolean {
  if (typeof error !== "object" || error === null || !("code" in error) || error.code !== 11000) return false;
  const duplicate = error as { keyValue?: Record<string, unknown>; keyPattern?: Record<string, unknown> };
  if (duplicate.keyValue?.questionId === questionId && duplicate.keyValue.userId === userId) return true;
  return (
    duplicate.keyPattern !== undefined &&
    Object.keys(duplicate.keyPattern).length === 2 &&
    duplicate.keyPattern.questionId === 1 &&
    duplicate.keyPattern.userId === 1
  );
}

function isTransientTransactionError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const mongoError = error as { code?: number; hasErrorLabel?: (label: string) => boolean };
  return mongoError.code === 112 || mongoError.hasErrorLabel?.("TransientTransactionError") === true;
}

function waitForTransactionRetry(attempt: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
}

/** Locks the active round and publishes the next round with its questions atomically. */
export async function publishRound(input: {
  title: string | null;
  questions: string[];
}): Promise<{ lockedRoundId: number | null; roundId: number; publishedAt: string }> {
  await connectDatabase();
  for (let attempt = 0; attempt < 3; attempt++) {
    const session = await PulseRoundModel.startSession();
    let result: { lockedRoundId: number | null; roundId: number; publishedAt: string } | undefined;
    try {
      await session.withTransaction(async () => {
        const publishedAt = new Date();
        const active = await PulseRoundModel.findOneAndUpdate(
          { status: "active" },
          { $set: { status: "locked", lockedAt: new Date() }, $inc: { revision: 1 } },
          { returnDocument: "after", session },
        ).lean();
        const round = await insertRoundAndQuestions(input, { publishedAt, session });
        result = { lockedRoundId: active?._id ?? null, roundId: round.id, publishedAt: publishedAt.toISOString() };
      });
      if (!result) throw new Error("Could not publish pulse round");
      return result;
    } catch (error) {
      if (!isTransientTransactionError(error) || attempt === 2) throw error;
    } finally {
      await session.endSession();
    }
    await waitForTransactionRetry(attempt);
  }
  throw new Error("Could not publish pulse round");
}

export async function publishDraftRound(draftId: string, expectedRevision: number) {
  await connectDatabase();
  for (let attempt = 0; attempt < 3; attempt++) {
    const session = await PulseRoundModel.startSession();
    const result: { value: { roundId: number; title: string | null; publishedAt: string } | null } = { value: null };
    try {
      await session.withTransaction(async () => {
        result.value = null;
        const draft = await PulseDraft.findOne({
          _id: draftId,
          status: "draft",
          ...pulseRevisionFilter(expectedRevision),
        })
          .session(session)
          .lean();
        if (!draft) {
          if (!(await PulseDraft.exists({ _id: draftId }).session(session))) {
            throw new PulseAdminError("not_found", "Pulse draft not found");
          }
          throw new PulseAdminError("conflict", "Pulse draft changed or has already been published");
        }
        const checked = validatePulseRound({ title: draft.title, questions: draft.questions });
        if (!checked.ok) throw new PulseAdminError("validation", "Invalid Pulse draft", checked.errors);
        const publishedAt = new Date();
        const round = await insertRoundAndQuestions(checked.value, { publishedAt, session, draftId });
        const updated = await PulseDraft.updateOne(
          { _id: draftId, status: "draft", ...pulseRevisionFilter(expectedRevision) },
          {
            $set: {
              status: "published",
              revision: expectedRevision + 1,
              updatedAt: publishedAt,
              publishedAt,
              publishedRoundId: round.id,
            },
          },
          { session },
        );
        if (!updated.matchedCount) throw new PulseAdminError("conflict", "Pulse draft changed during publication");
        result.value = { roundId: round.id, title: checked.value.title, publishedAt: publishedAt.toISOString() };
      });
      if (!result.value) throw new Error("Could not publish Pulse draft");
      return result.value;
    } catch (error) {
      if (error instanceof PulseAdminError || !isTransientTransactionError(error) || attempt === 2) throw error;
    } finally {
      await session.endSession();
    }
    await waitForTransactionRetry(attempt);
  }
  throw new Error("Could not publish Pulse draft");
}

async function insertRoundAndQuestions(
  input: { title: string | null; questions: string[] },
  options: { publishedAt: Date; session: ClientSession; draftId?: string },
): Promise<{ id: number }> {
  const counter = await Counter.findOneAndUpdate(
    { _id: "pulse-round" },
    [{ $set: { value: { $add: [{ $ifNull: ["$value", 0] }, 1] } } }],
    { upsert: true, returnDocument: "after", updatePipeline: true, session: options.session },
  ).lean();
  const roundId = counter?.value;
  if (!roundId) throw new Error("Could not allocate a Pulse round ID");
  await PulseRoundModel.create(
    [
      {
        _id: roundId,
        draftId: options.draftId ?? null,
        title: input.title,
        status: "active",
        revision: 0,
        publishedAt: options.publishedAt,
      },
    ],
    { session: options.session },
  );
  if (input.questions.length) {
    const questionCounter = await Counter.findOneAndUpdate(
      { _id: "pulse-question" },
      [{ $set: { value: { $add: [{ $ifNull: ["$value", 0] }, input.questions.length] } } }],
      { upsert: true, returnDocument: "after", updatePipeline: true, session: options.session },
    ).lean();
    if (!questionCounter) throw new Error("Could not allocate Pulse question IDs");
    const firstQuestionId = questionCounter.value - input.questions.length + 1;
    await PulseQuestion.insertMany(
      input.questions.map((text, position) => ({ _id: firstQuestionId + position, roundId, position, text })),
      { session: options.session },
    );
  }
  return { id: roundId };
}

function pulseRevisionFilter(revision: number) {
  return revision === 0 ? { $or: [{ revision: 0 }, { revision: { $exists: false } }] } : { revision };
}
