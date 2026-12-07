import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import type { Citation } from "@/src/shared/citations/citation";
import {
  activityBlockListSchema,
  citationListSchema,
  MAX_MESSAGE_METADATA_BYTES,
  MAX_STORED_MESSAGE,
} from "@/src/shared/user-data-schemas";
import { getSecret } from "../auth";
import type { ActivityBlock, ChatMessage, SessionPage } from "../core/types";
import { connectDatabase } from "../db";
import { Message, OAuthAccount, Session, User } from "../db/models";
import { lockUserForWrite } from "../db/references";

const DEFAULT_SESSION_PAGE_SIZE = 50;
const MAX_SESSION_PAGE_SIZE = 100;

interface SessionCursor {
  updatedAt: number;
  sessionId: string;
}

export class InvalidSessionCursorError extends Error {
  constructor() {
    super("Invalid session cursor");
    this.name = "InvalidSessionCursorError";
  }
}

function encodeSessionCursor(cursor: SessionCursor): string {
  const payload = Buffer.from(JSON.stringify({ v: 1, ...cursor })).toString("base64url");
  const signature = createHmac("sha256", getSecret()).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function decodeSessionCursor(value: string): SessionCursor {
  try {
    if (!value || value.length > 512) throw new Error();
    const [payload, signature, ...extra] = value.split(".");
    if (!payload || !signature || extra.length || !/^[A-Za-z0-9_-]{43}$/.test(signature)) throw new Error();
    const expected = createHmac("sha256", getSecret()).update(payload).digest();
    const supplied = Buffer.from(signature, "base64url");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new Error();
    const decoded = Buffer.from(payload, "base64url").toString("utf8");
    if (Buffer.from(decoded, "utf8").toString("base64url") !== payload) throw new Error();
    const parsed: unknown = JSON.parse(decoded);
    const keys = parsed && typeof parsed === "object" ? Object.keys(parsed) : [];
    if (
      !parsed ||
      typeof parsed !== "object" ||
      keys.length !== 3 ||
      !keys.includes("v") ||
      !keys.includes("updatedAt") ||
      !keys.includes("sessionId") ||
      (parsed as { v?: unknown }).v !== 1 ||
      !Number.isSafeInteger((parsed as { updatedAt?: unknown }).updatedAt) ||
      (parsed as { updatedAt: number }).updatedAt < 0 ||
      typeof (parsed as { sessionId?: unknown }).sessionId !== "string" ||
      !(parsed as { sessionId: string }).sessionId ||
      (parsed as { sessionId: string }).sessionId.length > 128
    ) {
      throw new Error();
    }
    const { updatedAt, sessionId } = parsed as SessionCursor;
    if (!Number.isFinite(new Date(updatedAt).getTime())) throw new Error();
    return { updatedAt, sessionId };
  } catch {
    throw new InvalidSessionCursorError();
  }
}

/** Sessions for this user, most recently updated first, in a bounded page. */
export async function listSessions(
  userId: string,
  options: { limit?: number; cursor?: string } = {},
): Promise<SessionPage> {
  const limit = options.limit ?? DEFAULT_SESSION_PAGE_SIZE;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_SESSION_PAGE_SIZE) {
    throw new RangeError("Session page limit is out of range");
  }
  const cursor = options.cursor === undefined ? undefined : decodeSessionCursor(options.cursor);
  await connectDatabase();
  const filter = cursor
    ? {
        userId,
        $or: [
          { updatedAt: { $lt: new Date(cursor.updatedAt) } },
          { updatedAt: new Date(cursor.updatedAt), _id: { $lt: cursor.sessionId } },
        ],
      }
    : { userId };
  const results = await Session.find(filter)
    .sort({ updatedAt: -1, _id: -1 })
    .limit(limit + 1)
    .lean();
  const hasMore = results.length > limit;
  const sessions = results.slice(0, limit);
  const last = sessions.at(-1);
  return {
    sessions: sessions.map((session) => ({
      session_id: session._id,
      title: session.title ?? "",
      updatedAt: session.updatedAt.toISOString(),
    })),
    next_cursor:
      hasMore && last ? encodeSessionCursor({ updatedAt: last.updatedAt.getTime(), sessionId: last._id }) : null,
  };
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

/** Allows an existing session owned by this user. Persistence rechecks ownership atomically. */
export async function canWriteSession(userId: string, sessionId: string): Promise<boolean> {
  await connectDatabase();
  const session = await Session.findById(sessionId).select({ userId: 1 }).lean();
  return session?.userId === userId;
}

/** Creates an empty session with a server-generated ID. */
export async function createSession(userId: string): Promise<string> {
  await connectDatabase();
  const mongoSession = await Session.startSession();
  try {
    let sessionId: string | undefined;
    await mongoSession.withTransaction(async () => {
      const user = await User.findOneAndUpdate(
        { _id: userId, deletionPending: { $ne: true } },
        { $currentDate: { sharerGroupUpdatedAt: true } },
        { session: mongoSession, returnDocument: "after" },
      );
      if (!user) throw new Error("Account not found");
      const [session] = await Session.create([{ userId }], { session: mongoSession });
      sessionId = session._id;
    });
    if (!sessionId) throw new Error("Could not create session");
    return sessionId;
  } finally {
    await mongoSession.endSession();
  }
}

/** Atomically persists a paired exchange for an existing session owned by the user. */
export async function appendExchange(
  userId: string,
  sessionId: string,
  userMessage: string,
  assistantMessage: string,
  activity?: ActivityBlock[],
  citations?: Citation[] | null,
): Promise<void> {
  // The chat route fits an answer with fitExchange first; these only guard other callers.
  if (typeof userMessage !== "string" || userMessage.length > MAX_STORED_MESSAGE) {
    throw new Error("Invalid user message");
  }
  if (typeof assistantMessage !== "string" || assistantMessage.length > MAX_STORED_MESSAGE) {
    throw new Error("Invalid assistant message");
  }
  const parsedActivity = activity === undefined ? undefined : activityBlockListSchema.parse(activity);
  const parsedCitations = citations == null ? null : citationListSchema.parse(citations);
  const extraBytes = Buffer.byteLength(
    JSON.stringify({ activity: parsedActivity ?? null, citations: parsedCitations }),
  );
  if (extraBytes > MAX_MESSAGE_METADATA_BYTES) throw new Error("Message metadata exceeds the size limit");
  await connectDatabase();
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await appendExchangeTransaction(
        userId,
        sessionId,
        userMessage,
        assistantMessage,
        parsedActivity,
        parsedCitations,
      );
      return;
    } catch (error) {
      if (isDuplicateKey(error)) {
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
      await lockUserForWrite(userId, mongoSession);
      const now = new Date();
      const owned = await Session.findOneAndUpdate(
        { _id: sessionId, userId },
        { $inc: { nextMessageOrder: 2 }, $set: { updatedAt: now } },
        { returnDocument: "after", session: mongoSession },
      );
      if (!owned) throw new Error("Session not found");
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
    });
  } finally {
    await mongoSession.endSession();
  }
}

/** Updates the first-exchange title and recency only before another exchange or rename. */
export async function updateSessionTitle(userId: string, sessionId: string, title: string): Promise<void> {
  await connectDatabase();
  const mongoSession = await Session.startSession();
  try {
    await mongoSession.withTransaction(async () => {
      try {
        await lockUserForWrite(userId, mongoSession);
      } catch (error) {
        if (error instanceof Error && error.message === "User reference does not exist") return;
        throw error;
      }
      await Session.updateOne(
        { _id: sessionId, userId, title: null, nextMessageOrder: 2 },
        { $set: { title, updatedAt: new Date() } },
        { session: mongoSession },
      );
    });
  } finally {
    await mongoSession.endSession();
  }
}

/** Renames a session. Returns false if session doesn't belong to user. */
export async function renameSession(userId: string, sessionId: string, title: string): Promise<boolean> {
  await connectDatabase();
  const mongoSession = await Session.startSession();
  let renamed = false;
  try {
    await mongoSession.withTransaction(async () => {
      try {
        await lockUserForWrite(userId, mongoSession);
      } catch (error) {
        if (error instanceof Error && error.message === "User reference does not exist") return;
        throw error;
      }
      const result = await Session.updateOne(
        { _id: sessionId, userId },
        { $set: { title, updatedAt: new Date() } },
        { session: mongoSession },
      );
      renamed = result.matchedCount > 0;
    });
    return renamed;
  } finally {
    await mongoSession.endSession();
  }
}

/** Deletes an owned session and fences any append that is still in flight. */
export async function deleteSession(userId: string, sessionId: string): Promise<boolean> {
  await connectDatabase();
  for (let attempt = 0; attempt < 3; attempt++) {
    const mongoSession = await Session.startSession();
    let deleted = false;
    try {
      await mongoSession.withTransaction(async () => {
        deleted = false;
        const existing = await Session.exists({ _id: sessionId, userId }).session(mongoSession).lean();
        if (!existing) return;
        const result = await Session.deleteOne({ _id: sessionId, userId }, { session: mongoSession });
        if (!result.deletedCount) return;
        await Message.deleteMany({ sessionId }, { session: mongoSession });
        deleted = true;
      });
      return deleted;
    } catch (error) {
      if (!isRetryableSessionTransactionConflict(error)) throw error;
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
  const user = await User.findOne({ username, deletionPending: { $ne: true } })
    .select({ username: 1, passwordHash: 1 })
    .lean();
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
    const mongoSession = await User.startSession();
    try {
      let account: { id: string; username: string } | undefined;
      await mongoSession.withTransaction(async () => {
        const current = await OAuthAccount.findOne({ provider, providerSubject }).session(mongoSession).lean();
        if (!current) throw new Error("OAuth account has no user");
        const user = await User.findById(current.userId).session(mongoSession).lean();
        if (!user) throw new Error("OAuth account has no user");
        await lockUserForWrite(user._id, mongoSession);
        await updateOAuthClaims(current._id, profile, email, displayName, avatarUrl, mongoSession);
        account = { id: user._id, username: user.username };
      });
      if (!account) throw new Error("OAuth account has no user");
      return account;
    } finally {
      await mongoSession.endSession();
    }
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
          await lockUserForWrite(user._id, mongoSession);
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
        const recoverySession = await User.startSession();
        try {
          let account: { id: string; username: string } | undefined;
          await recoverySession.withTransaction(async () => {
            const current = await OAuthAccount.findOne({ provider, providerSubject }).session(recoverySession).lean();
            if (!current) return;
            const user = await User.findById(current.userId).session(recoverySession).lean();
            if (!user) return;
            await lockUserForWrite(user._id, recoverySession);
            await updateOAuthClaims(current._id, profile, email, displayName, avatarUrl, recoverySession);
            account = { id: user._id, username: user.username };
          });
          if (account) return account;
        } finally {
          await recoverySession.endSession();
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
  session: import("mongoose").ClientSession,
): Promise<void> {
  const update = {
    $set: {
      ...(email !== undefined ? { email, emailVerified: profile.emailVerified ?? false } : {}),
      ...(displayName ? { displayName } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
      profileUpdatedAt: new Date(),
    },
  };
  await OAuthAccount.updateOne({ _id: accountId }, update, { session });
}
