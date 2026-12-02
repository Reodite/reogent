import { randomInt } from "node:crypto";
import { sharerPersonDataSchema } from "@/src/shared/user-data-schemas";
import { connectDatabase } from "../db";
import { SharerGroup, SharerGroupMember, SharerPerson as SharerPersonModel, User } from "../db/models";
import { lockUserForWrite, validateUserId } from "../db/references";

const CODE_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const CODE_LENGTH = 8;
const CODE_ATTEMPTS = 8;
const MEMBERSHIP_ATTEMPTS = 5;
export const MAX_GROUPS_PER_USER = 50;
export const MAX_GROUP_MEMBERS = 20;

/** A person as shared inside a group: identity + parsed Workday schedule. */
export interface SharerPerson {
  id: string;
  handle: string;
  avatar: unknown;
  schedule: unknown | null;
  updatedAt: string;
}

export interface GroupSummary {
  code: string;
  name: string;
  memberCount: number;
  updatedAt: string;
}

export interface GroupDetail {
  code: string;
  name: string;
  createdBy: string;
  createdAt: string;
  members: SharerPerson[];
}

export type CreateGroupResult =
  { group: GroupDetail; reason: null } | { group: null; reason: "group-limit" | "allocation-failed" };

export type JoinGroupResult =
  { group: GroupDetail; reason: null } | { group: null; reason: "unknown-group" | "group-limit" | "member-limit" };

function isRetryableMembershipError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const mongoError = error as { code?: number; hasErrorLabel?: (label: string) => boolean };
  return mongoError.code === 112 || mongoError.hasErrorLabel?.("TransientTransactionError") === true;
}

async function claimUserGroupChange(
  userId: string,
  session: Awaited<ReturnType<typeof User.startSession>>,
): Promise<boolean> {
  const result = await User.updateOne(
    { _id: userId, deletionPending: { $ne: true } },
    { $currentDate: { sharerGroupUpdatedAt: true } },
    { session },
  );
  return result.matchedCount > 0;
}

async function claimGroupMembershipChange(
  code: string,
  session: Awaited<ReturnType<typeof SharerGroup.startSession>>,
): Promise<boolean> {
  const result = await SharerGroup.updateOne(
    { _id: code },
    { $currentDate: { membershipUpdatedAt: true } },
    { session },
  );
  return result.matchedCount > 0;
}

function waitForMembershipRetry(attempt: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
}

function drawCode(): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/** The caller's person record, or null before their first upload. */
export async function getPerson(userId: string): Promise<SharerPerson | null> {
  await connectDatabase();
  const saved = await SharerPersonModel.findById(userId).lean();
  return saved ? (saved.person as SharerPerson) : null;
}

/** Upserts the caller's person record. The server owns id/updatedAt. */
export async function savePerson(userId: string, body: { handle: string; avatar: unknown; schedule: unknown }) {
  validateUserId(userId);
  const parsed = sharerPersonDataSchema.parse(body);
  await connectDatabase();
  const person: SharerPerson = {
    id: userId,
    handle: parsed.handle,
    avatar: parsed.avatar,
    schedule: parsed.schedule,
    updatedAt: new Date().toISOString(),
  };
  const session = await User.startSession();
  try {
    await session.withTransaction(async () => {
      await lockUserForWrite(userId, session);
      await SharerPersonModel.findOneAndUpdate(
        { _id: userId },
        { $set: { person, updatedAt: new Date(person.updatedAt) } },
        { upsert: true, runValidators: true, session },
      );
    });
  } finally {
    await session.endSession();
  }
  return person;
}

/** Creates a group owned and auto-joined by the caller, retrying code collisions. */
export async function createGroup(ownerId: string, name: string): Promise<CreateGroupResult> {
  await connectDatabase();
  for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
    const code = drawCode();
    const session = await SharerGroup.startSession();
    let groupLimitReached = false;
    try {
      await session.withTransaction(async () => {
        groupLimitReached = false;
        const ownerExists = await claimUserGroupChange(ownerId, session);
        if (!ownerExists) throw new Error("Group owner not found");
        const groupCount = await SharerGroupMember.countDocuments({ userId: ownerId }).session(session);
        if (groupCount >= MAX_GROUPS_PER_USER) {
          groupLimitReached = true;
          return;
        }
        await SharerGroup.create([{ _id: code, name, createdBy: ownerId }], { ordered: true, session });
        await SharerGroupMember.create([{ groupCode: code, userId: ownerId }], { ordered: true, session });
      });
      if (groupLimitReached) return { group: null, reason: "group-limit" };
      const group = await getGroup(code);
      return group ? { group, reason: null } : { group: null, reason: "allocation-failed" };
    } catch (error) {
      if (isGroupCodeDuplicate(error, code)) continue;
      if (isRetryableMembershipError(error) && attempt < CODE_ATTEMPTS - 1) {
        await waitForMembershipRetry(attempt);
        continue;
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }
  return { group: null, reason: "allocation-failed" };
}

function isGroupCodeDuplicate(error: unknown, code: string): boolean {
  if (typeof error !== "object" || error === null || !("code" in error) || error.code !== 11000) return false;
  const duplicate = error as { keyValue?: Record<string, unknown>; keyPattern?: Record<string, unknown> };
  if (duplicate.keyValue?._id === code) return true;
  return duplicate.keyValue === undefined && duplicate.keyPattern?._id === 1;
}

/** Validates code shape before it hits the DB, keeping queries cheap. */
export const CODE_PATTERN = /^[0-9A-Za-z]{8}$/;

/** Groups the caller belongs to, newest first. */
export async function listGroups(userId: string): Promise<GroupSummary[]> {
  await connectDatabase();
  const memberships = await SharerGroupMember.find({ userId }).sort({ joinedAt: -1 }).lean();
  const codes = memberships.map(({ groupCode }) => groupCode);
  const groups = await SharerGroup.find({ _id: { $in: codes } })
    .sort({ createdAt: -1 })
    .lean();
  const counts = (await SharerGroupMember.aggregate([
    { $match: { groupCode: { $in: codes } } },
    { $group: { _id: "$groupCode", count: { $sum: 1 } } },
  ])) as { _id: string; count: number }[];
  const countByCode = new Map(counts.map(({ _id, count }) => [_id, count]));
  return groups.map((group) => ({
    code: group._id,
    name: group.name,
    memberCount: countByCode.get(group._id) ?? 0,
    updatedAt: group.createdAt.toISOString(),
  }));
}

/**
 * Returns group members, including people who joined but never uploaded a schedule.
 */
export async function getGroup(code: string): Promise<GroupDetail | null> {
  await connectDatabase();
  const group = await SharerGroup.findById(code).lean();
  if (!group) return null;
  const members = await SharerGroupMember.find({ groupCode: code }).sort({ joinedAt: 1 }).lean();
  const userIds = members.map(({ userId }) => userId);
  const [users, people] = await Promise.all([
    User.find({ _id: { $in: userIds } })
      .select({ username: 1 })
      .lean(),
    SharerPersonModel.find({ _id: { $in: userIds } }).lean(),
  ]);
  const usernames = new Map(users.map(({ _id, username }) => [_id, username]));
  const personByUser = new Map(people.map(({ _id, person }) => [_id, person as SharerPerson]));
  return {
    code: group._id,
    name: group.name,
    createdBy: group.createdBy,
    createdAt: group.createdAt.toISOString(),
    members: members.map(
      ({ userId, joinedAt }) =>
        personByUser.get(userId) ?? {
          id: userId,
          handle: usernames.get(userId) ?? userId,
          avatar: null,
          schedule: null,
          updatedAt: joinedAt.toISOString(),
        },
    ),
  };
}

/** Returns group detail only when the caller is already a member. */
export async function getGroupForMember(userId: string, code: string): Promise<GroupDetail | null> {
  await connectDatabase();
  const member = await SharerGroupMember.exists({ groupCode: code, userId });
  return member ? getGroup(code) : null;
}

/** Adds the caller to a group. Null when unknown; rejoining is a no-op. */
export async function joinGroup(userId: string, code: string): Promise<JoinGroupResult> {
  await connectDatabase();
  const result = await createMembership(userId, code);
  if (result !== "joined") return { group: null, reason: result };
  const group = await getGroup(code);
  return group ? { group, reason: null } : { group: null, reason: "unknown-group" };
}

async function createMembership(
  userId: string,
  code: string,
): Promise<"joined" | "unknown-group" | "group-limit" | "member-limit"> {
  for (let attempt = 0; attempt < MEMBERSHIP_ATTEMPTS; attempt++) {
    const session = await SharerGroup.startSession();
    let result: "joined" | "unknown-group" | "group-limit" | "member-limit" = "unknown-group";
    try {
      await session.withTransaction(async () => {
        result = "unknown-group";
        const memberExists = await SharerGroupMember.exists({ groupCode: code, userId }).session(session).lean();
        if (memberExists) {
          result = "joined";
          return;
        }
        const ownerExists = await claimUserGroupChange(userId, session);
        if (!ownerExists) throw new Error("Group member not found");
        const groupExists = await claimGroupMembershipChange(code, session);
        if (!groupExists) return;
        const userGroupCount = await SharerGroupMember.countDocuments({ userId }).session(session);
        if (userGroupCount >= MAX_GROUPS_PER_USER) {
          result = "group-limit";
          return;
        }
        const memberCount = await SharerGroupMember.countDocuments({ groupCode: code }).session(session);
        if (memberCount >= MAX_GROUP_MEMBERS) {
          result = "member-limit";
          return;
        }
        await SharerGroupMember.create([{ groupCode: code, userId }], { ordered: true, session });
        result = "joined";
      });
      return result;
    } catch (error) {
      if (isRetryableMembershipError(error)) {
        if (attempt === MEMBERSHIP_ATTEMPTS - 1) throw error;
        await waitForMembershipRetry(attempt);
        continue;
      }
      if (!isMembershipDuplicate(error, code, userId)) throw error;
      const [group, member] = await Promise.all([
        SharerGroup.exists({ _id: code }),
        SharerGroupMember.exists({ groupCode: code, userId }),
      ]);
      if (!group) return "unknown-group";
      if (member) return "joined";
      if (attempt === MEMBERSHIP_ATTEMPTS - 1) throw error;
    } finally {
      await session.endSession();
    }
  }
  return "unknown-group";
}

function isMembershipDuplicate(error: unknown, code: string, userId: string): boolean {
  if (typeof error !== "object" || error === null || !("code" in error) || error.code !== 11000) return false;
  const keyValue = (error as { keyValue?: Record<string, unknown> }).keyValue;
  return keyValue?.groupCode === code && keyValue.userId === userId;
}

/** Removes the caller from a group. False when they were not a member. */
export async function leaveGroup(userId: string, code: string): Promise<boolean> {
  await connectDatabase();
  const session = await SharerGroup.startSession();
  try {
    let deleted = false;
    await session.withTransaction(async () => {
      deleted = false;
      const userExists = await claimUserGroupChange(userId, session);
      if (!userExists) return;
      const groupExists = await claimGroupMembershipChange(code, session);
      if (!groupExists) return;
      const result = await SharerGroupMember.deleteOne({ groupCode: code, userId }, { session });
      if (result.deletedCount !== 1) return;
      deleted = true;
    });
    return deleted;
  } finally {
    await session.endSession();
  }
}
