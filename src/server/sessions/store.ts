import { randomInt } from "node:crypto";
import type { Citation } from "@/src/shared/citations/citation";
import type { ActivityBlock, ChatMessage, SessionSummary } from "../core/types";
import { connectDatabase } from "../db";
import { Message, OAuthAccount, Session, SessionTombstone, User } from "../db/models";

/** Sessions for this user, most recently updated first. */
export async function listSessions(userId: string): Promise<SessionSummary[]> {
  await connectDatabase();
  const sessions = await Session.find({ userId }).sort({ updatedAt: -1 }).lean();
  return sessions.map((session) => ({
    session_id: session._id,
    title: session.title ?? "",
    updatedAt: session.updatedAt.toISOString(),
  }));
}

/** Chronological message history, or null if the session doesn't belong to this user. */
export async function getSessionMessages(userId: string, sessionId: string): Promise<ChatMessage[] | null> {
  await connectDatabase();
  const mongoSession = await Session.startSession();
  let messages: { role: "user" | "assistant"; content: string; activity?: unknown; citations?: unknown }[] | null;
  try {
    messages = await mongoSession.withTransaction(async () => {
      const owned = await Session.exists({ _id: sessionId, userId }).session(mongoSession).lean();
      if (!owned) return null;
      return Message.find({ sessionId }).sort({ order: 1 }).session(mongoSession).lean();
    });
  } finally {
    await mongoSession.endSession();
  }
  if (!messages) return null;
  return messages.map((message) => {
    const result: ChatMessage = { role: message.role, content: message.content };
    if (message.activity) result.activity = message.activity as ActivityBlock[];
    result.citations = (message.citations as Citation[] | null) ?? null;
    return result;
  });
}

/** Allows a new or owned session. Persistence must recheck ownership atomically. */
export async function canWriteSession(userId: string, sessionId: string): Promise<boolean> {
  await connectDatabase();
  const session = await Session.findById(sessionId).select({ userId: 1 }).lean();
  if (session) return session.userId === userId;
  const lifecycle = await SessionTombstone.findById(sessionId).select({ userId: 1, deletedAt: 1 }).lean();
  return !lifecycle || (lifecycle.userId === userId && lifecycle.deletedAt === null);
}

/** Atomically persists a paired exchange, creating new sessions and rejecting non-owners. */
export async function appendExchange(
  userId: string,
  sessionId: string,
  userMessage: string,
  assistantMessage: string,
  activity?: ActivityBlock[],
  citations?: Citation[] | null,
): Promise<void> {
  await connectDatabase();
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await appendExchangeTransaction(userId, sessionId, userMessage, assistantMessage, activity, citations);
      return;
    } catch (error) {
      if (isSessionIdDuplicate(error, sessionId) || isSessionTombstoneDuplicate(error, sessionId)) {
        const lifecycle = await findSessionLifecycleAfterDuplicate(sessionId);
        if (lifecycle) {
          if (lifecycle.userId !== userId || lifecycle.deletedAt) throw new Error("Session not found");
          if (isSessionTombstoneDuplicate(error, sessionId)) {
            const session = await Session.findById(sessionId).select({ userId: 1 }).lean();
            if (!session || session.userId !== userId) throw new Error("Session not found");
          }
        } else {
          throw new Error("Session not found");
        }
      } else if (isDuplicateKey(error)) {
        throw error;
      } else if (!isRetryableSessionTransactionConflict(error)) {
        throw error;
      }
      if (attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
    }
  }
}

function isRetryableSessionTransactionConflict(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const mongoError = error as { code?: number; hasErrorLabel?: (label: string) => boolean };
  return mongoError.code === 112 || mongoError.hasErrorLabel?.("TransientTransactionError") === true;
}

function isDuplicateKey(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === 11000;
}

function duplicateKeyValue(error: unknown): Record<string, unknown> | undefined {
  return typeof error === "object" && error !== null && "keyValue" in error
    ? (error as { keyValue?: Record<string, unknown> }).keyValue
    : undefined;
}

function isOAuthIdentityDuplicate(error: unknown, provider: string, providerSubject: string): boolean {
  if (!isDuplicateKey(error)) return false;
  const duplicate = error as { keyValue?: Record<string, unknown>; keyPattern?: Record<string, unknown> };
  if (duplicate.keyValue?.provider === provider && duplicate.keyValue.providerSubject === providerSubject) return true;
  return (
    duplicate.keyPattern !== undefined &&
    Object.keys(duplicate.keyPattern).length === 2 &&
    duplicate.keyPattern.provider === 1 &&
    duplicate.keyPattern.providerSubject === 1
  );
}

function isSessionIdDuplicate(error: unknown, sessionId: string): boolean {
  if (!isDuplicateKey(error)) return false;
  const duplicate = error as { keyValue?: Record<string, unknown>; keyPattern?: Record<string, unknown> };
  if (duplicate.keyValue?._id === sessionId) return true;
  return duplicate.keyValue === undefined && duplicate.keyPattern?._id === 1;
}

function isSessionTombstoneDuplicate(error: unknown, sessionId: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "sessionTombstoneId" in error &&
    error.sessionTombstoneId === sessionId
  );
}

async function findSessionLifecycleAfterDuplicate(
  sessionId: string,
): Promise<{ userId: string; deletedAt: Date | null } | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const lifecycle = await SessionTombstone.findById(sessionId).select({ userId: 1, deletedAt: 1 }).lean();
    if (lifecycle) return { userId: lifecycle.userId, deletedAt: lifecycle.deletedAt ?? null };
    const session = await Session.findById(sessionId).select({ userId: 1 }).lean();
    if (session) return { userId: session.userId, deletedAt: null };
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
  }
  return null;
}

async function appendExchangeTransaction(
  userId: string,
  sessionId: string,
  userMessage: string,
  assistantMessage: string,
  activity?: ActivityBlock[],
  citations?: Citation[] | null,
): Promise<void> {
  const mongoSession = await Session.startSession();
  try {
    await mongoSession.withTransaction(async () => {
      let lifecycle: { userId: string; deletedAt?: Date | null } | null;
      try {
        lifecycle = await SessionTombstone.findOneAndUpdate(
          { _id: sessionId },
          { $setOnInsert: { userId, deletedAt: null }, $inc: { revision: 1 } },
          { upsert: true, returnDocument: "after", session: mongoSession },
        ).lean();
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
        throw Object.assign(new Error("Session lifecycle already exists", { cause: error }), {
          code: 11000,
          sessionTombstoneId: sessionId,
        });
      }
      if (lifecycle?.userId !== userId || lifecycle.deletedAt) throw new Error("Session not found");
      const now = new Date();
      const owned = await Session.findOneAndUpdate(
        { _id: sessionId, userId },
        { $inc: { nextMessageOrder: 2 }, $set: { updatedAt: now } },
        { returnDocument: "after", session: mongoSession },
      );
      if (owned) {
        await Message.create(
          [
            { sessionId, order: owned.nextMessageOrder - 2, role: "user", content: userMessage },
            {
              sessionId,
              order: owned.nextMessageOrder - 1,
              role: "assistant",
              content: assistantMessage,
              activity: activity?.length ? activity : null,
              citations: citations?.length ? citations : null,
            },
          ],
          { ordered: true, session: mongoSession },
        );
        return;
      }

      const exists = await Session.exists({ _id: sessionId }).session(mongoSession).lean();
      if (exists) throw new Error("Session not found");
      try {
        await Session.create(
          [{ _id: sessionId, userId, title: userMessage.slice(0, 80), updatedAt: now, nextMessageOrder: 2 }],
          { ordered: true, session: mongoSession },
        );
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
        const duplicateId = duplicateKeyValue(error)?._id;
        if (duplicateId !== undefined && duplicateId !== sessionId) throw error;
        throw Object.assign(new Error("Duplicate session ID", { cause: error }), {
          code: 11000,
          keyValue: { _id: sessionId },
        });
      }
      await Message.create(
        [
          { sessionId, order: 0, role: "user", content: userMessage },
          {
            sessionId,
            order: 1,
            role: "assistant",
            content: assistantMessage,
            activity: activity?.length ? activity : null,
            citations: citations?.length ? citations : null,
          },
        ],
        { ordered: true, session: mongoSession },
      );
    });
  } finally {
    await mongoSession.endSession();
  }
}

/** Updates the first-exchange title and recency only before another exchange or rename. */
export async function updateSessionTitle(
  userId: string,
  sessionId: string,
  initialTitle: string,
  title: string,
): Promise<void> {
  await connectDatabase();
  await Session.updateOne(
    { _id: sessionId, userId, title: initialTitle, nextMessageOrder: 2 },
    { $set: { title, updatedAt: new Date() } },
  );
}

/** Renames a session. Returns false if session doesn't belong to user. */
export async function renameSession(userId: string, sessionId: string, title: string): Promise<boolean> {
  await connectDatabase();
  const result = await Session.updateOne({ _id: sessionId, userId }, { $set: { title, updatedAt: new Date() } });
  return result.matchedCount > 0;
}

/** Deletes or claims a session ID so an in-flight first append cannot recreate it. */
export async function deleteSession(userId: string, sessionId: string): Promise<boolean> {
  await connectDatabase();
  for (let attempt = 0; attempt < 3; attempt++) {
    const mongoSession = await Session.startSession();
    let deleted = false;
    try {
      await mongoSession.withTransaction(async () => {
        deleted = false;
        const lifecycle = await SessionTombstone.findById(sessionId).session(mongoSession).lean();
        if (lifecycle && lifecycle.userId !== userId) return;
        if (lifecycle?.deletedAt) return;

        const result = await Session.deleteOne({ _id: sessionId, userId }, { session: mongoSession });
        if (!result.deletedCount && (await Session.exists({ _id: sessionId }).session(mongoSession).lean())) return;
        await Message.deleteMany({ sessionId }, { session: mongoSession });

        let tombstone: { userId: string } | null;
        try {
          tombstone = await SessionTombstone.findOneAndUpdate(
            { _id: sessionId, userId },
            { $setOnInsert: { userId }, $set: { deletedAt: new Date() }, $inc: { revision: 1 } },
            { upsert: true, returnDocument: "after", session: mongoSession },
          ).lean();
        } catch (error) {
          if (!isDuplicateKey(error)) throw error;
          throw Object.assign(new Error("Session lifecycle already exists", { cause: error }), {
            code: 11000,
            sessionTombstoneId: sessionId,
          });
        }
        deleted = tombstone?.userId === userId;
      });
      return deleted;
    } catch (error) {
      if (isSessionTombstoneDuplicate(error, sessionId)) {
        const lifecycle = await SessionTombstone.findById(sessionId).select({ userId: 1 }).lean();
        if (lifecycle && lifecycle.userId !== userId) return false;
      } else if (!isSessionIdDuplicate(error, sessionId) && !isRetryableSessionTransactionConflict(error)) {
        throw error;
      }
      if (attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
    } finally {
      await mongoSession.endSession();
    }
  }
  throw new Error("Could not delete session");
}

/** Creates an account with a locally hashed password. */
export async function createPasswordUser(username: string, passwordHash: string): Promise<string> {
  await connectDatabase();
  const [user] = await User.create([{ username, passwordHash }]);
  return user._id;
}

/** Returns a local account's password hash, or null when the username is unknown. */
export async function getPasswordUser(username: string): Promise<{ id: string; passwordHash: string | null } | null> {
  await connectDatabase();
  const user = await User.findOne({ username }).select({ username: 1, passwordHash: 1 }).lean();
  return user ? { id: user._id, passwordHash: user.passwordHash ?? null } : null;
}

export interface OAuthProfileClaims {
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
  avatarUrl?: string;
}

/** Returns the account linked to a provider identity, creating one on first sign-in. */
export async function findOrCreateOAuthUser(
  provider: string,
  providerSubject: string,
  profile: OAuthProfileClaims,
): Promise<{ id: string; username: string }> {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(provider)) throw new Error("Invalid OAuth provider");
  if (!providerSubject.trim() || providerSubject.length > 512) throw new Error("Invalid OAuth subject");
  if (profile.email !== undefined && typeof profile.email !== "string") throw new Error("Invalid OAuth email");
  if (profile.emailVerified !== undefined && typeof profile.emailVerified !== "boolean") {
    throw new Error("Invalid OAuth email verification claim");
  }
  if (profile.displayName !== undefined && typeof profile.displayName !== "string") {
    throw new Error("Invalid OAuth display name");
  }
  if (profile.avatarUrl !== undefined && typeof profile.avatarUrl !== "string") {
    throw new Error("Invalid OAuth avatar URL");
  }
  const email = profile.email?.trim() || undefined;
  if (email && email.length > 320) throw new Error("Invalid OAuth email");
  const displayName = profile.displayName?.trim() || undefined;
  if (displayName && displayName.length > 200) throw new Error("Invalid OAuth display name");
  let avatarUrl: string | undefined;
  if (profile.avatarUrl) {
    let parsed: URL;
    try {
      parsed = new URL(profile.avatarUrl);
    } catch {
      throw new Error("Invalid OAuth avatar URL");
    }
    if (parsed.protocol !== "https:") throw new Error("Invalid OAuth avatar URL");
    avatarUrl = parsed.href;
  }
  await connectDatabase();
  const existing = await OAuthAccount.findOne({ provider, providerSubject }).lean();
  if (existing) {
    const user = await User.findById(existing.userId).select({ username: 1 }).lean();
    if (!user) throw new Error("OAuth account has no user");
    await updateOAuthClaims(existing._id, profile, email, displayName, avatarUrl);
    return { id: user._id, username: user.username };
  }

  const base =
    (displayName ?? provider)
      .normalize("NFKD")
      .replace(/[^a-zA-Z0-9_-]/g, "")
      .toLowerCase()
      .slice(0, 32) || "student";
  for (let attempt = 0; attempt < 5; attempt++) {
    const username = `${base}-${randomInt(1000, 10_000)}`;
    const mongoSession = await User.startSession();
    let created: { id: string; username: string } | undefined;
    try {
      await mongoSession.withTransaction(async () => {
        const duplicate = await OAuthAccount.findOne({ provider, providerSubject }).session(mongoSession).lean();
        if (duplicate) {
          const user = await User.findById(duplicate.userId).session(mongoSession).lean();
          if (!user) throw new Error("OAuth account has no user");
          await updateOAuthClaims(duplicate._id, profile, email, displayName, avatarUrl, mongoSession);
          created = { id: user._id, username: user.username };
          return;
        }
        const [user] = await User.create([{ username }], { session: mongoSession });
        await OAuthAccount.create(
          [
            {
              userId: user._id,
              provider,
              providerSubject,
              isPrimary: true,
              email: email ?? null,
              emailVerified: profile.emailVerified ?? false,
              displayName: displayName ?? null,
              avatarUrl: avatarUrl ?? null,
            },
          ],
          { session: mongoSession },
        );
        created = { id: user._id, username: user.username };
      });
      if (!created) throw new Error("Could not create OAuth account");
      return created;
    } catch (error) {
      if (isDuplicateKey(error) && duplicateKeyValue(error)?.username === username) continue;
      if (isOAuthIdentityDuplicate(error, provider, providerSubject)) {
        const winner = await findOAuthWinner(provider, providerSubject);
        if (winner) {
          await updateOAuthClaims(winner.accountId, profile, email, displayName, avatarUrl);
          return winner.user;
        }
      }
      if (isRetryableSessionTransactionConflict(error) && attempt < 4) {
        await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
        continue;
      }
      throw error;
    } finally {
      await mongoSession.endSession();
    }
  }
  throw new Error("Could not allocate a username for the OAuth account");
}

async function updateOAuthClaims(
  accountId: string,
  profile: OAuthProfileClaims,
  email: string | undefined,
  displayName: string | undefined,
  avatarUrl: string | undefined,
  session?: import("mongoose").ClientSession,
): Promise<void> {
  const update = {
    $set: {
      ...(email !== undefined ? { email, emailVerified: profile.emailVerified ?? false } : {}),
      ...(displayName ? { displayName } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
      profileUpdatedAt: new Date(),
    },
  };
  if (session) await OAuthAccount.updateOne({ _id: accountId }, update, { session });
  else await OAuthAccount.updateOne({ _id: accountId }, update);
}

async function findOAuthWinner(
  provider: string,
  providerSubject: string,
): Promise<{ accountId: string; user: { id: string; username: string } } | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const winner = await OAuthAccount.findOne({ provider, providerSubject }).lean();
    if (winner) {
      const user = await User.findById(winner.userId).select({ username: 1 }).lean();
      if (user) return { accountId: winner._id, user: { id: user._id, username: user.username } };
    }
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
  }
  return null;
}
