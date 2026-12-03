import type { AccountDetails, StudentProfile } from "@/src/shared/profile";
import { connectDatabase } from "./db";
import {
  AccountDeletionReceipt,
  BuildingFavorite,
  DegreePlan,
  Message,
  OAuthAccount,
  PulseVote,
  Schedule,
  Session,
  SharerGroup,
  SharerGroupMember,
  SharerPerson,
  User,
  UserProfile,
} from "./db/models";

const DELETE_BATCH_SIZE = 100;

async function preserveOrDeleteGroup(code: string, userId: string, session: import("mongoose").ClientSession) {
  const group = await SharerGroup.updateOne(
    { _id: code },
    { $currentDate: { membershipUpdatedAt: true } },
    { session },
  );
  if (!group.matchedCount) return;

  const candidates = await SharerGroupMember.find({ groupCode: code, userId: { $ne: userId } })
    .sort({ joinedAt: 1, userId: 1 })
    .limit(20)
    .session(session)
    .lean();
  for (const candidate of candidates) {
    const owner = await User.findOneAndUpdate(
      { _id: candidate.userId, deletionPending: { $ne: true } },
      { $currentDate: { sharerGroupUpdatedAt: true } },
      { session, returnDocument: "after" },
    );
    if (!owner) continue;
    await SharerGroup.updateOne({ _id: code }, { $set: { createdBy: candidate.userId } }, { session });
    return;
  }

  await SharerGroup.deleteOne({ _id: code }, { session });
  await SharerGroupMember.deleteMany({ groupCode: code }, { session });
}

/** Returns account details for the authenticated user, or null if the user no longer exists. */
export async function getAccount(userId: string): Promise<AccountDetails | null> {
  await connectDatabase();
  const user = await User.findOne({ _id: userId, deletionPending: { $ne: true } }).lean();
  if (!user) return null;
  const [oauth, profile, pulseQuestionsAnswered] = await Promise.all([
    OAuthAccount.findOne({ userId, isPrimary: true }).sort({ createdAt: 1 }).lean(),
    UserProfile.findById(userId).lean(),
    PulseVote.countDocuments({ userId }),
  ]);
  return {
    username: user.username,
    displayName: oauth?.displayName ?? null,
    email: oauth?.emailVerified ? (oauth.email ?? null) : null,
    createdAt: user.createdAt?.toISOString() ?? null,
    profile: (profile?.data as StudentProfile | undefined) ?? null,
    tokensSpent: user.tokensSpent,
    tokenTrackingStartedAt: (user.tokenTrackingStartedAt ?? user.createdAt ?? new Date(0)).toISOString(),
    pulseQuestionsAnswered,
  };
}

export type AccountDeletionResult = "deleted" | "already-deleted" | "missing";

export async function hasAccountDeletionReceipt(userId: string, tokenDigest: string): Promise<boolean> {
  if (!userId || !/^[0-9a-f]{64}$/.test(tokenDigest)) return false;
  await connectDatabase();
  const receipt = await AccountDeletionReceipt.findOne({
    _id: tokenDigest,
    userId,
    expiresAt: { $gt: new Date() },
  })
    .select({ _id: 1 })
    .lean();
  return receipt !== null;
}

export async function deleteAccount(
  userId: string,
  tokenDigest: string,
  tokenExpiresAt: Date,
): Promise<AccountDeletionResult> {
  if (!userId || userId === "default") throw new Error("This account cannot be deleted");
  if (!/^[0-9a-f]{64}$/.test(tokenDigest)) throw new Error("Invalid account deletion token digest");
  if (!(tokenExpiresAt instanceof Date) || !Number.isFinite(tokenExpiresAt.getTime()) || tokenExpiresAt <= new Date()) {
    throw new Error("Invalid account deletion token expiry");
  }
  await connectDatabase();
  const markerSession = await User.startSession();
  let marked = false;
  try {
    await markerSession.withTransaction(async () => {
      const marker = await User.findOneAndUpdate(
        { _id: userId },
        { $set: { deletionPending: true } },
        { session: markerSession, returnDocument: "after" },
      );
      marked = marker !== null;
    });
  } finally {
    await markerSession.endSession();
  }
  if (!marked) return (await hasAccountDeletionReceipt(userId, tokenDigest)) ? "already-deleted" : "missing";

  for (;;) {
    const session = await User.startSession();
    let result: AccountDeletionResult | undefined;
    try {
      await session.withTransaction(async () => {
        const user = await User.findOneAndUpdate(
          { _id: userId, deletionPending: true },
          { $currentDate: { sharerGroupUpdatedAt: true } },
          { session, returnDocument: "after" },
        );
        if (!user) {
          const receipt = await AccountDeletionReceipt.findOne({
            _id: tokenDigest,
            userId,
            expiresAt: { $gt: new Date() },
          })
            .select({ _id: 1 })
            .session(session)
            .lean();
          result = receipt ? "already-deleted" : "missing";
          return;
        }

        const sessions = await Session.find({ userId })
          .select({ _id: 1 })
          .limit(DELETE_BATCH_SIZE)
          .session(session)
          .lean();
        const sessionIds = sessions.map(({ _id }) => _id);
        if (sessionIds.length) {
          const messages = await Message.find({ sessionId: { $in: sessionIds } })
            .select({ _id: 1 })
            .limit(DELETE_BATCH_SIZE)
            .session(session)
            .lean();
          if (messages.length) {
            await Message.deleteMany({ _id: { $in: messages.map(({ _id }) => _id) } }, { session });
            return;
          }
          await Session.deleteMany({ _id: { $in: sessionIds }, userId }, { session });
          return;
        }

        const memberships = await SharerGroupMember.find({ userId })
          .sort({ joinedAt: 1, groupCode: 1 })
          .limit(DELETE_BATCH_SIZE)
          .session(session)
          .lean();
        if (memberships.length) {
          const groupCodes = [...new Set(memberships.map(({ groupCode }) => groupCode))];
          for (const code of groupCodes) await preserveOrDeleteGroup(code, userId, session);
          await SharerGroupMember.deleteMany({ userId, groupCode: { $in: groupCodes } }, { session });
          return;
        }

        const groupOwned = await SharerGroup.find({ createdBy: userId })
          .select({ _id: 1 })
          .limit(DELETE_BATCH_SIZE)
          .session(session)
          .lean();
        if (groupOwned.length) {
          for (const { _id: code } of groupOwned) await preserveOrDeleteGroup(code, userId, session);
          return;
        }

        const [favorites, oauthAccounts, votes] = await Promise.all([
          BuildingFavorite.find({ userId }).select({ _id: 1 }).limit(DELETE_BATCH_SIZE).session(session).lean(),
          OAuthAccount.find({ userId }).select({ _id: 1 }).limit(DELETE_BATCH_SIZE).session(session).lean(),
          PulseVote.find({ userId }).select({ _id: 1 }).limit(DELETE_BATCH_SIZE).session(session).lean(),
        ]);
        await UserProfile.deleteMany({ _id: userId }, { session });
        await Schedule.deleteMany({ _id: userId }, { session });
        await DegreePlan.deleteMany({ _id: userId }, { session });
        await SharerPerson.deleteMany({ _id: userId }, { session });
        if (favorites.length) {
          await BuildingFavorite.deleteMany({ _id: { $in: favorites.map(({ _id }) => _id) } }, { session });
        }
        if (oauthAccounts.length) {
          await OAuthAccount.deleteMany({ _id: { $in: oauthAccounts.map(({ _id }) => _id) } }, { session });
        }
        if (votes.length) await PulseVote.deleteMany({ _id: { $in: votes.map(({ _id }) => _id) } }, { session });
        if (favorites.length || oauthAccounts.length || votes.length) return;
        await AccountDeletionReceipt.updateOne(
          { _id: tokenDigest },
          { $setOnInsert: { userId, expiresAt: tokenExpiresAt } },
          { upsert: true, session },
        );
        await User.deleteOne({ _id: userId, deletionPending: true }, { session });
        result = "deleted";
      });
    } finally {
      await session.endSession();
    }
    if (result) return result;
  }
}

/** Chat messages each account may send per Vancouver calendar day. */
export const DAILY_CHAT_LIMIT = 100;

function vancouverDay(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Vancouver",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

/**
 * Atomically counts one chat message against today's allowance. Returns false
 * when the account has used its daily allowance or no longer exists. The
 * counter resets at midnight America/Vancouver.
 */
export async function consumeDailyChatMessage(userId: string): Promise<boolean> {
  await connectDatabase();
  const day = vancouverDay(new Date());
  const updated = await User.findOneAndUpdate(
    {
      _id: userId,
      deletionPending: { $ne: true },
      $or: [{ chatDay: { $ne: day } }, { $expr: { $lt: [{ $ifNull: ["$chatMessages", 0] }, DAILY_CHAT_LIMIT] } }],
    },
    [
      {
        $set: {
          chatMessages: {
            $cond: [{ $eq: ["$chatDay", day] }, { $add: [{ $ifNull: ["$chatMessages", 0] }, 1] }, 1],
          },
          chatDay: day,
        },
      },
    ],
    { returnDocument: "after", runValidators: true, updatePipeline: true },
  ).lean();
  return updated !== null;
}

/** Adds provider-reported usage atomically; deleting a conversation does not erase the total. */
export async function recordTokenUsage(userId: string, totalTokens: number | undefined): Promise<void> {
  if (totalTokens === undefined || totalTokens === 0) return;
  if (!Number.isSafeInteger(totalTokens) || totalTokens < 0) throw new Error("Invalid token usage");
  await connectDatabase();
  await User.updateOne({ _id: userId, deletionPending: { $ne: true } }, { $inc: { tokensSpent: totalTokens } });
}
