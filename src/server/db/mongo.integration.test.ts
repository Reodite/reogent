import { createHash, randomUUID } from "node:crypto";
import type { StudentProfile } from "@/src/shared/profile";
import mongoose, { Schema } from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { consumeDailyChatMessage, deleteAccount, getAccount, hasAccountDeletionReceipt } from "../account";
import { getAnnouncement, getAnnouncements } from "../announcements";
import {
  createAnnouncement,
  deleteAnnouncement,
  listAnnouncements,
  publishAnnouncement,
  unpublishAnnouncement,
  updateAnnouncement,
  validateAnnouncementCreate,
  validateAnnouncementPatch,
} from "../announcements/publishing";
import { listBuildingFavorites, setBuildingFavorite } from "../building-favorites";
import { closeDatabase } from "../db";
import { migrate } from "../db/migrate";
import {
  AccountDeletionReceipt,
  AnnouncementRecord,
  BuildingFavorite,
  Counter,
  DegreePlan,
  Message,
  OAuthAccount,
  PulseDraft,
  PulseQuestion,
  PulseRound,
  PulseVote,
  Schedule,
  Session,
  SharerGroup,
  SharerGroupMember,
  SharerPerson,
  User,
  UserProfile,
} from "../db/models";
import { mongoTestUri } from "../db/test-uri";
import { getPlan, savePlan } from "../plans";
import { getProfile, saveProfile } from "../profile";
import {
  createPulseDraft,
  deletePulseDraft,
  deletePulseRound,
  listPulseDrafts,
  listPulseRounds,
  publishPulseDraft,
  transitionPulseRound,
  updatePulseDraft,
  validatePulseDraft,
} from "../pulse/admin";
import { castVote, getActiveFeed, getRoundHistory, publishRound } from "../pulse/store";
import { getSchedule, saveSchedule } from "../schedules";
import {
  appendExchange,
  createSession,
  deleteSession,
  findOrCreateOAuthUser,
  getSessionMessages,
  listSessions,
  renameSession,
  updateSessionTitle,
} from "../sessions/store";
import { createGroup, joinGroup, leaveGroup, savePerson } from "../sharer/store";

const testUri = mongoTestUri(process.env.MONGODB_TEST_URI, process.env.REQUIRE_MONGODB_TESTS === "true");
const runId = randomUUID();
const collectionName = `reodite_integration_${process.pid}_${runId.replaceAll("-", "")}`;
const recordSchema = new Schema({ value: { type: Number, required: true } }, { collection: collectionName });
const Record = mongoose.model(`ReoditeIntegration_${process.pid}_${runId.replaceAll("-", "")}`, recordSchema);
const importedUsers: string[] = [];
const userDataIds: string[] = [];
const deletionReceiptIds: string[] = [];
const sessionIds: string[] = [];
const groupCodes: string[] = [];
const oauthSubjects: string[] = [];
const pulseRoundIds: number[] = [];
const pulseQuestionIds: number[] = [];
const pulseDraftIds: string[] = [];
const pulseTitlePrefix = `integration-${runId}:`;
const announcementSlugPrefix = `integration-${runId}-`;
const originalMongoUri = process.env.MONGODB_URI;
const originalAuthEnabled = process.env.AUTH_ENABLED;
const originalJwtSecret = process.env.JWT_SECRET;

describe.skipIf(!testUri)("MongoDB replica-set integration", () => {
  beforeAll(async () => {
    process.env.MONGODB_URI = testUri ?? undefined;
    process.env.AUTH_ENABLED = "false";
    process.env.JWT_SECRET = "integration-test-session-pagination-secret";
    await migrate();
  });

  afterAll(async () => {
    try {
      if (mongoose.connection.readyState === 1) {
        const rounds = await PulseRound.find({ title: { $regex: `^${pulseTitlePrefix}` } })
          .select({ _id: 1 })
          .lean();
        const drafts = await PulseDraft.find({ _id: { $in: pulseDraftIds } })
          .select({ publishedRoundId: 1 })
          .lean();
        const roundIds = [
          ...new Set([
            ...pulseRoundIds,
            ...rounds.map(({ _id }) => _id),
            ...drafts.flatMap(({ publishedRoundId }) => (publishedRoundId ? [publishedRoundId] : [])),
          ]),
        ];
        const questions = await PulseQuestion.find({ roundId: { $in: roundIds } })
          .select({ _id: 1 })
          .lean();
        const questionIds = [...new Set([...pulseQuestionIds, ...questions.map(({ _id }) => _id)])];
        const oauthAccounts = await OAuthAccount.find({ provider: "google", providerSubject: { $in: oauthSubjects } })
          .select({ userId: 1 })
          .lean();
        const userIds = [...new Set([...importedUsers, ...oauthAccounts.map(({ userId }) => userId)])];
        await Promise.all([
          Record.collection.drop().catch(() => {}),
          AccountDeletionReceipt.deleteMany({ _id: { $in: deletionReceiptIds } }),
          AnnouncementRecord.deleteMany({ slug: { $regex: `^${announcementSlugPrefix}` } }),
          Session.deleteMany({ _id: { $in: sessionIds } }),
          Message.deleteMany({ sessionId: { $in: sessionIds } }),
          SharerGroupMember.deleteMany({ groupCode: { $in: groupCodes } }),
          SharerGroup.deleteMany({ _id: { $in: groupCodes } }),
          OAuthAccount.deleteMany({
            $or: [{ provider: "google", providerSubject: { $in: oauthSubjects } }, { userId: { $in: userIds } }],
          }),
          User.deleteMany({ _id: { $in: userIds } }),
          UserProfile.deleteMany({ _id: { $in: userDataIds } }),
          Schedule.deleteMany({ _id: { $in: userDataIds } }),
          DegreePlan.deleteMany({ _id: { $in: userDataIds } }),
          BuildingFavorite.deleteMany({ userId: { $in: userDataIds } }),
          PulseVote.deleteMany({ questionId: { $in: questionIds } }),
          PulseDraft.deleteMany({ $or: [{ _id: { $in: pulseDraftIds } }, { publishedRoundId: { $in: roundIds } }] }),
          PulseQuestion.deleteMany({ _id: { $in: questionIds } }),
          PulseRound.deleteMany({ _id: { $in: roundIds } }),
        ]);
      }
    } finally {
      await closeDatabase().catch(() => {});
      if (originalMongoUri === undefined) delete process.env.MONGODB_URI;
      else process.env.MONGODB_URI = originalMongoUri;
      if (originalAuthEnabled === undefined) delete process.env.AUTH_ENABLED;
      else process.env.AUTH_ENABLED = originalAuthEnabled;
      if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = originalJwtSecret;
    }
  });

  it("commits and aborts multi-document transactions", async () => {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await Record.create([{ value: 1 }, { value: 2 }], { ordered: true, session });
      });
      await expect(Record.find().sort({ value: 1 }).lean()).resolves.toMatchObject([{ value: 1 }, { value: 2 }]);
      await expect(
        session.withTransaction(async () => {
          await Record.create([{ value: 3 }], { ordered: true, session });
          throw new Error("abort transaction");
        }),
      ).rejects.toThrow("abort transaction");
      await expect(Record.countDocuments()).resolves.toBe(2);
    } finally {
      await session.endSession();
    }
  });

  it("seeds the local bypass account and increments a daily quota with a missing count", async () => {
    await expect(User.findById("default").lean()).resolves.toMatchObject({ username: "local", role: 0 });
    await expect(getAccount("default")).resolves.toMatchObject({ username: "local" });
    const userId = randomUUID();
    importedUsers.push(userId);
    await User.create({ _id: userId, username: `quota-${userId}` });
    await expect(User.findById(userId).lean()).resolves.toMatchObject({ role: 0 });
    await User.updateOne({ _id: userId }, { $set: { role: 1 } });
    await expect(User.findById(userId).lean()).resolves.toMatchObject({ role: 1 });
    await expect(consumeDailyChatMessage(userId)).resolves.toBe(true);
    await User.updateOne({ _id: userId }, { $unset: { chatMessages: 1 } });
    await expect(consumeDailyChatMessage(userId)).resolves.toBe(true);
    await expect(User.findById(userId).lean()).resolves.toMatchObject({ chatMessages: 1 });
  });

  it("enforces a unique index on the connected Mongo server", async () => {
    await Record.collection.createIndex({ value: 1 }, { unique: true });
    await Record.create({ value: 4 });
    await expect(Record.create({ value: 4 })).rejects.toMatchObject({ code: 11000 });
  });

  it("creates the deletion receipt TTL index", async () => {
    const indexes = await AccountDeletionReceipt.collection.indexes();
    expect(indexes).toContainEqual(expect.objectContaining({ key: { expiresAt: 1 }, expireAfterSeconds: 0 }));
  });

  it("preserves round data and permits multiple active rounds after migration", async () => {
    const publishedAt = new Date("2026-09-01T00:00:00.000Z");
    const firstCounter = await Counter.findOneAndUpdate(
      { _id: "pulse-round" },
      [{ $set: { value: { $add: [{ $ifNull: ["$value", 0] }, 1] } } }],
      { upsert: true, returnDocument: "after", updatePipeline: true },
    ).lean();
    const roundId = firstCounter?.value;
    if (!roundId) throw new Error("Could not allocate legacy test Pulse round ID");
    pulseRoundIds.push(roundId);
    await PulseRound.create({ _id: roundId, title: `${pulseTitlePrefix}legacy-index`, status: "active", publishedAt });

    await migrate();

    await expect(PulseRound.findById(roundId).lean()).resolves.toMatchObject({
      _id: roundId,
      title: `${pulseTitlePrefix}legacy-index`,
      status: "active",
      publishedAt,
    });
    const indexes = await PulseRound.collection.indexes();
    expect(
      indexes.some(
        (index) =>
          index.unique === true && index.key.status === 1 && index.partialFilterExpression?.status === "active",
      ),
    ).toBe(false);
    expect(indexes).toContainEqual(expect.objectContaining({ key: { status: 1, publishedAt: -1, _id: -1 } }));

    const secondCounter = await Counter.findOneAndUpdate(
      { _id: "pulse-round" },
      [{ $set: { value: { $add: [{ $ifNull: ["$value", 0] }, 1] } } }],
      { upsert: true, returnDocument: "after", updatePipeline: true },
    ).lean();
    const secondRoundId = secondCounter?.value;
    if (!secondRoundId) throw new Error("Could not allocate second test Pulse round ID");
    pulseRoundIds.push(secondRoundId);
    await expect(
      PulseRound.create({
        _id: secondRoundId,
        title: `${pulseTitlePrefix}second-active`,
        status: "active",
        publishedAt,
      }),
    ).resolves.toBeTruthy();
  });

  it("creates, edits, publishes, unpublishes, and republishes announcements", async () => {
    const slug = `${announcementSlugPrefix}welcome`;
    const draft = await createAnnouncement(
      validateAnnouncementCreate({
        slug,
        title: "Integration announcement",
        date: "2026-10-13",
        summary: "Initial summary",
        author: "Test operator",
        content: "## Details",
      }),
    );
    expect(draft).toMatchObject({ status: "draft", revision: 0, publishedAt: null });

    const updated = await updateAnnouncement(
      slug,
      draft.revision,
      validateAnnouncementPatch({ summary: "Updated summary" }),
    );
    expect(updated).toMatchObject({
      summary: "Updated summary",
      title: "Integration announcement",
      status: "draft",
      revision: 1,
    });
    expect(updated.updatedAt.getTime()).toBeGreaterThanOrEqual(draft.updatedAt.getTime());
    await expect(AnnouncementRecord.findOne({ slug }).lean()).resolves.toMatchObject({ content: "## Details" });

    const published = await publishAnnouncement(slug, updated.revision);
    expect(published).toMatchObject({ status: "published", revision: 2 });
    expect(published.publishedAt).toBeInstanceOf(Date);
    await expect(publishAnnouncement(slug, updated.revision)).rejects.toMatchObject({ code: "conflict" });

    const unpublished = await unpublishAnnouncement(slug, published.revision);
    expect(unpublished).toMatchObject({ status: "unpublished", revision: 3, publishedAt: published.publishedAt });
    await expect(unpublishAnnouncement(slug, published.revision)).rejects.toMatchObject({ code: "conflict" });

    const republished = await publishAnnouncement(slug, unpublished.revision);
    expect(republished).toMatchObject({ status: "published", revision: 4 });
    expect(republished.publishedAt).toBeInstanceOf(Date);
  });

  it("lists announcements by status and exposes the admin revision projection", async () => {
    const slug = `${announcementSlugPrefix}admin-list`;
    await createAnnouncement(
      validateAnnouncementCreate({
        slug,
        title: "Admin list item",
        date: "2026-10-13",
        summary: "Summary",
        author: "Test operator",
        content: "Body",
      }),
    );
    const all = await listAnnouncements();
    const draft = all.find((item) => item.slug === slug);
    expect(draft).toMatchObject({ slug, status: "draft", revision: 0, content: "Body" });
    expect((await listAnnouncements("draft")).some((item) => item.slug === slug)).toBe(true);
    expect((await listAnnouncements("published")).some((item) => item.slug === slug)).toBe(false);
  });

  it("uses missing legacy revisions as zero and rejects stale concurrent edits", async () => {
    const slug = `${announcementSlugPrefix}legacy-revision`;
    const draft = await createAnnouncement(
      validateAnnouncementCreate({
        slug,
        title: "Legacy revision item",
        date: "2026-10-13",
        summary: "Summary",
        author: "Test operator",
        content: "Body",
      }),
    );
    await AnnouncementRecord.updateOne({ slug }, { $unset: { revision: 1 } });
    const saves = await Promise.allSettled([
      updateAnnouncement(slug, 0, validateAnnouncementPatch({ summary: "First update" })),
      updateAnnouncement(slug, 0, validateAnnouncementPatch({ summary: "Second update" })),
    ]);
    expect(saves.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(saves.filter((result) => result.status === "rejected")).toHaveLength(1);
    const current = await AnnouncementRecord.findOne({ slug }).lean();
    expect(current?.revision).toBe(1);
    expect(current?.summary).toMatch(/First update|Second update/);
    await expect(updateAnnouncement(slug, 0, validateAnnouncementPatch({ summary: "Stale" }))).rejects.toMatchObject({
      code: "conflict",
    });
    expect(draft.revision).toBe(0);
  });

  it("deletes draft and unpublished announcements only at the current revision", async () => {
    const draftSlug = `${announcementSlugPrefix}delete-draft`;
    const unpublishedSlug = `${announcementSlugPrefix}delete-unpublished`;
    const makeInput = (slug: string) =>
      validateAnnouncementCreate({
        slug,
        title: slug,
        date: "2026-10-13",
        summary: "Summary",
        author: "Test operator",
        content: "Body",
      });
    const draft = await createAnnouncement(makeInput(draftSlug));
    await expect(deleteAnnouncement(draftSlug, 1)).rejects.toMatchObject({ code: "conflict" });
    await expect(deleteAnnouncement(draftSlug, draft.revision)).resolves.toMatchObject({ slug: draftSlug });

    const unpublishedDraft = await createAnnouncement(makeInput(unpublishedSlug));
    const published = await publishAnnouncement(unpublishedSlug, unpublishedDraft.revision);
    await expect(deleteAnnouncement(unpublishedSlug, published.revision)).rejects.toMatchObject({ code: "conflict" });
    const unpublished = await unpublishAnnouncement(unpublishedSlug, published.revision);
    await expect(deleteAnnouncement(unpublishedSlug, unpublished.revision)).resolves.toMatchObject({
      slug: unpublishedSlug,
      status: "unpublished",
    });
  });

  it("rejects duplicate announcement slugs without replacing records", async () => {
    const slug = `${announcementSlugPrefix}duplicate`;
    const input = (title: string) =>
      validateAnnouncementCreate({
        slug,
        title,
        date: "2026-10-13",
        summary: "Summary",
        author: "Test operator",
        content: "Body",
      });
    await createAnnouncement(input("Original"));
    await expect(createAnnouncement(input("Replacement"))).rejects.toMatchObject({
      code: "conflict",
      fields: ["slug"],
    });
    await expect(AnnouncementRecord.findOne({ slug }).lean()).resolves.toMatchObject({ title: "Original" });
  });

  it("creates a unique canonical announcement slug index", async () => {
    const indexes = await AnnouncementRecord.collection.indexes();
    expect(indexes).toContainEqual(expect.objectContaining({ key: { slug: 1 }, unique: true }));
  });

  it("exposes only published announcements in stable order", async () => {
    const makeInput = (slug: string, date: string) =>
      validateAnnouncementCreate({
        slug,
        title: slug,
        date,
        summary: "Summary",
        author: "Test operator",
        content: "Body",
      });
    const firstSlug = `${announcementSlugPrefix}a`;
    const secondSlug = `${announcementSlugPrefix}b`;
    const draftSlug = `${announcementSlugPrefix}draft`;
    await createAnnouncement(makeInput(firstSlug, "2026-10-13"));
    await createAnnouncement(makeInput(secondSlug, "2026-10-13"));
    await createAnnouncement(makeInput(draftSlug, "2026-10-14"));
    await publishAnnouncement(firstSlug, 0);
    const secondPublished = await publishAnnouncement(secondSlug, 0);

    const list = await getAnnouncements();
    expect(list.filter(({ slug }) => [firstSlug, secondSlug].includes(slug)).map(({ slug }) => slug)).toEqual([
      firstSlug,
      secondSlug,
    ]);
    expect(list.find(({ slug }) => slug === firstSlug)).toEqual({
      slug: firstSlug,
      title: firstSlug,
      date: "2026-10-13",
      summary: "Summary",
      author: "Test operator",
      content: "Body",
    });
    expect(await getAnnouncement(draftSlug)).toBeUndefined();

    await unpublishAnnouncement(secondSlug, secondPublished.revision);
    expect((await getAnnouncements()).some(({ slug }) => slug === secondSlug)).toBe(false);
    expect(await getAnnouncement(secondSlug)).toBeUndefined();
  });

  it("persists per-user profile, schedule, plan, and favorite records", async () => {
    const userIds = [randomUUID(), randomUUID()];
    userDataIds.push(...userIds);
    importedUsers.push(...userIds);
    const profiles: StudentProfile[] = [{ preferred_name: "Ada" }, { preferred_name: "Grace" }];
    const schedules = ["CPSC 110", "MATH 100"].map((code) => ({
      entries: [{ code, section: "101", term: "2026W1" }],
      activeTerm: "2026W1",
    }));
    const plans = userIds.map((id) => ({
      schemaVersion: 2 as const,
      years: Array.from({ length: 3 }, (_, index) => ({
        id: `${id}-year-${index + 1}`,
        label: `Year ${index + 1}`,
        terms: [
          { season: "w1" as const, kind: "study" as const, blocks: [] },
          { season: "w2" as const, kind: "study" as const, blocks: [] },
        ],
      })),
      faculty: null,
      major: null,
      minor: null,
      coop: false,
      sidebarCollapsed: false,
      lookupQuery: "",
      ignoredBlocks: [],
      checkedRequirements: [],
    }));

    await User.create(
      userIds.map((id, index) => ({ _id: id, username: `user-data-${index}-${id}` })),
      {
        ordered: true,
      },
    );

    await Promise.all([
      saveProfile(userIds[0], profiles[0]),
      saveProfile(userIds[1], profiles[1]),
      saveSchedule(userIds[0], schedules[0]),
      saveSchedule(userIds[1], schedules[1]),
      savePlan(userIds[0], plans[0]),
      savePlan(userIds[1], plans[1]),
    ]);
    await expect(getProfile(userIds[0])).resolves.toEqual(profiles[0]);
    await expect(getSchedule(userIds[1])).resolves.toEqual(schedules[1]);
    await expect(getPlan(userIds[0])).resolves.toEqual(plans[0]);
    await expect(setBuildingFavorite(userIds[0], "IKB", true)).resolves.toEqual(["IKB"]);
    await expect(setBuildingFavorite(userIds[0], "IKB", true)).resolves.toEqual(["IKB"]);
    await expect(listBuildingFavorites(userIds[1])).resolves.toEqual([]);
    await expect(setBuildingFavorite(userIds[0], "IKB", false)).resolves.toEqual([]);
    await expect(saveProfile(randomUUID(), { preferred_name: "Unknown" })).rejects.toThrow(
      "User reference does not exist",
    );
  });

  it("deletes account data, chats, votes, and personal schedules while preserving shared groups", async () => {
    const userId = randomUUID();
    const peerId = randomUUID();
    importedUsers.push(userId, peerId);
    userDataIds.push(userId);
    await User.create(
      [
        { _id: userId, username: `delete-target-${userId}` },
        { _id: peerId, username: `delete-peer-${peerId}` },
      ],
      { ordered: true },
    );

    const [sessionId, linkedGroup, emptyGroup, round] = await Promise.all([
      createSession(userId),
      createGroup(userId, "Shared after account deletion"),
      createGroup(userId, "Removed with account"),
      publishRound({ title: `${pulseTitlePrefix}delete-account`, questions: ["Deletion test question"] }),
    ]);
    sessionIds.push(sessionId);
    if (!linkedGroup.group || !emptyGroup.group) throw new Error("Expected groups to be created");
    groupCodes.push(linkedGroup.group.code, emptyGroup.group.code);
    pulseRoundIds.push(round.roundId);
    const question = await PulseQuestion.findOne({ roundId: round.roundId }).lean();
    if (!question) throw new Error("Deletion test question was not published");
    pulseQuestionIds.push(question._id);

    await joinGroup(peerId, linkedGroup.group.code);
    await savePerson(peerId, {
      handle: "Keep me",
      avatar: { kind: "initials", initials: "KM", color: "#4d9de0" },
      schedule: { sections: [], importedAt: "2026-01-01T00:00:00.000Z" },
    });
    await saveProfile(userId, { preferred_name: "Delete me" });
    await saveSchedule(userId, { entries: [], activeTerm: "2026W1" });
    await savePlan(userId, {
      schemaVersion: 2,
      years: Array.from({ length: 3 }, (_, index) => ({
        id: `${userId}-${index}`,
        label: `Year ${index + 1}`,
        terms: [
          { season: "w1", kind: "study", blocks: [] },
          { season: "w2", kind: "study", blocks: [] },
        ],
      })),
      faculty: null,
      major: null,
      minor: null,
      coop: false,
      sidebarCollapsed: false,
      lookupQuery: "",
      ignoredBlocks: [],
      checkedRequirements: [],
    });
    await savePerson(userId, {
      handle: "Delete me",
      avatar: { kind: "initials", initials: "DM", color: "#4d9de0" },
      schedule: null,
    });
    await setBuildingFavorite(userId, "IKB", true);
    await OAuthAccount.create({
      userId,
      provider: "test-provider",
      providerSubject: `delete-${runId}`,
      isPrimary: true,
    });
    await appendExchange(userId, sessionId, "Delete this chat", "Done");
    await expect(castVote(userId, question._id, true)).resolves.toMatchObject({ agree: true });

    const tokenDigest = createHash("sha256").update(`delete-receipt-${userId}`).digest("hex");
    const otherTokenDigest = createHash("sha256").update(`other-delete-receipt-${userId}`).digest("hex");
    const tokenExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    deletionReceiptIds.push(tokenDigest);
    await expect(deleteAccount(userId, tokenDigest, tokenExpiresAt)).resolves.toBe("deleted");
    await expect(deleteAccount(userId, tokenDigest, tokenExpiresAt)).resolves.toBe("already-deleted");
    await expect(deleteAccount(userId, otherTokenDigest, tokenExpiresAt)).resolves.toBe("missing");
    await expect(hasAccountDeletionReceipt(userId, tokenDigest)).resolves.toBe(true);
    await expect(hasAccountDeletionReceipt(userId, otherTokenDigest)).resolves.toBe(false);
    await expect(AccountDeletionReceipt.findById(tokenDigest).lean()).resolves.toMatchObject({
      userId,
      expiresAt: tokenExpiresAt,
    });

    await expect(User.findById(userId).lean()).resolves.toBeNull();
    await expect(UserProfile.findById(userId).lean()).resolves.toBeNull();
    await expect(Schedule.findById(userId).lean()).resolves.toBeNull();
    await expect(DegreePlan.findById(userId).lean()).resolves.toBeNull();
    await expect(SharerPerson.findById(userId).lean()).resolves.toBeNull();
    await expect(BuildingFavorite.countDocuments({ userId })).resolves.toBe(0);
    await expect(OAuthAccount.countDocuments({ userId })).resolves.toBe(0);
    await expect(PulseVote.countDocuments({ userId })).resolves.toBe(0);
    await expect(Session.countDocuments({ userId })).resolves.toBe(0);
    await expect(Message.countDocuments({ sessionId })).resolves.toBe(0);
    await expect(SharerGroupMember.countDocuments({ userId })).resolves.toBe(0);
    await expect(SharerGroup.findById(linkedGroup.group.code).lean()).resolves.toMatchObject({ createdBy: peerId });
    await expect(SharerGroupMember.countDocuments({ groupCode: linkedGroup.group.code, userId: peerId })).resolves.toBe(
      1,
    );
    await expect(SharerPerson.findById(peerId).lean()).resolves.toMatchObject({
      person: { handle: "Keep me", schedule: { sections: [], importedAt: "2026-01-01T00:00:00.000Z" } },
    });
    await expect(SharerGroup.findById(emptyGroup.group.code).lean()).resolves.toBeNull();
  });

  it("rejects pending-account chat writes and resumes cleanup across message batches", async () => {
    const userId = randomUUID();
    importedUsers.push(userId);
    await User.create({ _id: userId, username: `pending-delete-${userId}` });
    const sessionId = await createSession(userId);
    sessionIds.push(sessionId);
    await Message.create(
      Array.from({ length: 101 }, (_, order) => ({
        sessionId,
        order,
        role: order % 2 === 0 ? "user" : "assistant",
        content: `Existing message ${order}`,
      })),
      { ordered: true },
    );
    await User.updateOne({ _id: userId }, { $set: { deletionPending: true } });

    await expect(createSession(userId)).rejects.toThrow("Account not found");
    await expect(appendExchange(userId, sessionId, "Late question", "Late answer")).rejects.toThrow(
      "User reference does not exist",
    );
    await expect(renameSession(userId, sessionId, "Late rename")).resolves.toBe(false);
    await expect(updateSessionTitle(userId, sessionId, "Late title")).resolves.toBeUndefined();
    await expect(Message.countDocuments({ sessionId })).resolves.toBe(101);

    const tokenDigest = createHash("sha256").update(`pending-delete-receipt-${userId}`).digest("hex");
    const tokenExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    deletionReceiptIds.push(tokenDigest);
    await expect(deleteAccount(userId, tokenDigest, tokenExpiresAt)).resolves.toBe("deleted");
    await expect(AccountDeletionReceipt.findById(tokenDigest).lean()).resolves.toMatchObject({ userId });
    await expect(User.findById(userId).lean()).resolves.toBeNull();
    await expect(Session.findById(sessionId).lean()).resolves.toBeNull();
    await expect(Message.countDocuments({ sessionId })).resolves.toBe(0);
  });

  it("serializes concurrent deletion retries for the same token", async () => {
    const userId = randomUUID();
    importedUsers.push(userId);
    await User.create({ _id: userId, username: `concurrent-delete-${userId}` });
    const tokenDigest = createHash("sha256").update(`concurrent-delete-${userId}`).digest("hex");
    const tokenExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    deletionReceiptIds.push(tokenDigest);

    const results = await Promise.all([
      deleteAccount(userId, tokenDigest, tokenExpiresAt),
      deleteAccount(userId, tokenDigest, tokenExpiresAt),
    ]);

    expect(results.sort()).toEqual(["already-deleted", "deleted"]);
    await expect(AccountDeletionReceipt.countDocuments({ _id: tokenDigest, userId })).resolves.toBe(1);
    await expect(User.findById(userId).lean()).resolves.toBeNull();
  });

  it("rolls back account deletion when the receipt write fails", async () => {
    const userId = randomUUID();
    importedUsers.push(userId);
    await User.create({ _id: userId, username: `receipt-failure-${userId}` });
    const tokenDigest = createHash("sha256").update(`receipt-failure-${userId}`).digest("hex");
    const tokenExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    deletionReceiptIds.push(tokenDigest);
    const database = mongoose.connection.db;
    if (!database) throw new Error("MongoDB test connection is unavailable");
    const receiptCollection = AccountDeletionReceipt.collection.name;

    try {
      await database.command({
        collMod: receiptCollection,
        validator: { $jsonSchema: { bsonType: "object", required: ["testOnlyRequiredField"] } },
        validationLevel: "strict",
        validationAction: "error",
      });
      await expect(deleteAccount(userId, tokenDigest, tokenExpiresAt)).rejects.toThrow();
      await expect(User.findById(userId).lean()).resolves.toMatchObject({ deletionPending: true });
      await expect(AccountDeletionReceipt.findById(tokenDigest).lean()).resolves.toBeNull();
    } finally {
      await database.command({ collMod: receiptCollection, validator: {}, validationLevel: "strict" });
    }

    await expect(deleteAccount(userId, tokenDigest, tokenExpiresAt)).resolves.toBe("deleted");
    await expect(User.findById(userId).lean()).resolves.toBeNull();
    await expect(AccountDeletionReceipt.findById(tokenDigest).lean()).resolves.toMatchObject({ userId });
  });

  it("connects direct session calls and reads existing ordered message documents", async () => {
    const userId = randomUUID();
    importedUsers.push(userId);
    await User.create({ _id: userId, username: `session-${userId}` });
    const sessionId = await createSession(userId);
    sessionIds.push(sessionId);
    const otherSessionIds = await Promise.all([createSession(userId), createSession(userId)]);
    sessionIds.push(...otherSessionIds);

    const firstPage = await listSessions(userId, { limit: 2 });
    expect(firstPage.sessions).toHaveLength(2);
    expect(firstPage.next_cursor).not.toBeNull();
    const secondPage = await listSessions(userId, { limit: 2, cursor: firstPage.next_cursor! });
    expect(secondPage.sessions).toHaveLength(1);
    expect(secondPage.next_cursor).toBeNull();
    const pagedSessions = [...firstPage.sessions, ...secondPage.sessions];
    expect(new Set(pagedSessions.map(({ session_id }) => session_id))).toEqual(new Set(sessionIds.slice(-3)));
    for (let index = 1; index < pagedSessions.length; index++) {
      const previous = pagedSessions[index - 1]!;
      const current = pagedSessions[index]!;
      expect(previous.updatedAt >= current.updatedAt).toBe(true);
      if (previous.updatedAt === current.updatedAt) {
        expect(previous.session_id > current.session_id).toBe(true);
      }
    }
    await appendExchange(userId, sessionId, "Question", "Answer");
    await updateSessionTitle(userId, sessionId, "Course planning");
    await expect(Session.findById(sessionId).lean()).resolves.toMatchObject({ title: "Course planning" });
    await expect(getSessionMessages(userId, sessionId)).resolves.toEqual([
      { role: "user", content: "Question", citations: null },
      { role: "assistant", content: "Answer", citations: null },
    ]);
    await expect(getSessionMessages(randomUUID(), sessionId)).resolves.toBeNull();
    const messages = await Message.find({ sessionId }).sort({ order: 1 }).lean();
    expect(messages).toHaveLength(2);
    await Message.create({ sessionId, order: 2, role: "user", content: "Legacy-shaped message" });
    await expect(getSessionMessages(userId, sessionId)).resolves.toHaveLength(3);
  });

  it("serializes concurrent first exchanges for one session ID", async () => {
    const userId = randomUUID();
    importedUsers.push(userId);
    await User.create({ _id: userId, username: `race-${userId}` });
    const sessionId = await createSession(userId);
    sessionIds.push(sessionId);

    await Promise.all([
      appendExchange(userId, sessionId, "Question one", "Answer one"),
      appendExchange(userId, sessionId, "Question two", "Answer two"),
    ]);
    const messages = await Message.find({ sessionId }).sort({ order: 1 }).lean();
    expect(messages.map(({ order }) => order)).toEqual([0, 1, 2, 3]);
  });

  it("keeps concurrent session deletion atomic against append", async () => {
    const userId = randomUUID();
    importedUsers.push(userId);
    await User.create({ _id: userId, username: `delete-race-${userId}` });
    const sessionIdsForRace = await Promise.all(Array.from({ length: 16 }, () => createSession(userId)));
    sessionIds.push(...sessionIdsForRace);

    await Promise.all(
      sessionIdsForRace.map(async (sessionId, index) => {
        const [append, deletion] = await Promise.allSettled([
          appendExchange(userId, sessionId, `Question ${index}`, `Answer ${index}`),
          deleteSession(userId, sessionId),
        ]);
        expect(deletion).toMatchObject({ status: "fulfilled", value: true });
        await expect(Session.findById(sessionId).lean()).resolves.toBeNull();
        await expect(Message.find({ sessionId }).lean()).resolves.toEqual([]);
        if (append.status === "rejected") expect(append.reason).toMatchObject({ message: "Session not found" });
        await expect(appendExchange(userId, sessionId, "After delete", "Answer")).rejects.toThrow("Session not found");
      }),
    );
  });

  it("deletes a completed append and rejects a delayed append after deletion", async () => {
    const userId = randomUUID();
    importedUsers.push(userId);
    await User.create({ _id: userId, username: `ordered-delete-${userId}` });
    const sessionId = await createSession(userId);
    sessionIds.push(sessionId);

    await appendExchange(userId, sessionId, "Before delete", "Saved answer");
    await expect(Message.countDocuments({ sessionId })).resolves.toBe(2);
    await expect(deleteSession(userId, sessionId)).resolves.toBe(true);

    await expect(appendExchange(userId, sessionId, "Delayed append", "Late answer")).rejects.toThrow(
      "Session not found",
    );
    await expect(Session.findById(sessionId).lean()).resolves.toBeNull();
    await expect(Message.find({ sessionId }).lean()).resolves.toEqual([]);
  });

  it("does not create records for an unissued session ID", async () => {
    const userId = randomUUID();
    const sessionId = randomUUID();
    importedUsers.push(userId);
    sessionIds.push(sessionId);
    await User.create({ _id: userId, username: `unknown-session-${userId}` });

    await expect(appendExchange(userId, sessionId, "Question", "Answer")).rejects.toThrow("Session not found");
    await expect(deleteSession(userId, sessionId)).resolves.toBe(false);
    await expect(Session.findById(sessionId).lean()).resolves.toBeNull();
  });

  it("caps each user's group memberships at 50 and allows slots after leaving", async () => {
    const userIds = Array.from({ length: 51 }, () => randomUUID());
    importedUsers.push(...userIds);
    await User.create(
      userIds.map((id, index) => ({ _id: id, username: `group-cap-${index}-${id}` })),
      {
        ordered: true,
      },
    );

    const createdCodes: string[] = [];
    for (let index = 0; index < 49; index++) {
      const created = await createGroup(userIds[0], `Group ${index}`);
      expect(created.reason).toBeNull();
      if (!created.group) throw new Error("Expected group creation to succeed");
      createdCodes.push(created.group.code);
    }
    const competing = await Promise.all([
      createGroup(userIds[0], "Concurrent A"),
      createGroup(userIds[0], "Concurrent B"),
    ]);
    const successes = competing.filter((result) => result.group !== null);
    const rejected = competing.filter((result) => result.reason === "group-limit");
    expect(successes).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    createdCodes.push(successes[0].group!.code);
    await expect(createGroup(userIds[0], "At cap")).resolves.toMatchObject({ reason: "group-limit", group: null });

    await expect(leaveGroup(userIds[0], createdCodes[0])).resolves.toBe(true);
    const afterLeave = await createGroup(userIds[0], "After leave");
    expect(afterLeave.group).not.toBeNull();
    if (afterLeave.group) createdCodes.push(afterLeave.group.code);
    groupCodes.push(...createdCodes);
  });

  it("caps groups at 20 people, including the creator, during concurrent joins", async () => {
    const userIds = Array.from({ length: 21 }, () => randomUUID());
    importedUsers.push(...userIds);
    await User.create(
      userIds.map((id, index) => ({ _id: id, username: `member-cap-${index}-${id}` })),
      {
        ordered: true,
      },
    );
    const created = await createGroup(userIds[0], "Member cap");
    if (!created.group) throw new Error("Expected group creation to succeed");
    const groupCode = created.group.code;
    groupCodes.push(groupCode);

    for (let index = 1; index < 19; index++) {
      await expect(joinGroup(userIds[index], groupCode)).resolves.toMatchObject({ reason: null });
    }
    const finalJoins = await Promise.all([joinGroup(userIds[19], groupCode), joinGroup(userIds[20], groupCode)]);
    expect(finalJoins.filter((result) => result.reason === null)).toHaveLength(1);
    expect(finalJoins.filter((result) => result.reason === "member-limit")).toHaveLength(1);
    const members = await SharerGroupMember.countDocuments({ groupCode });
    expect(members).toBe(20);

    const joinedUsers = await SharerGroupMember.find({ groupCode }).select({ userId: 1 }).lean();
    await Promise.all(joinedUsers.map(({ userId }) => leaveGroup(userId, groupCode)));
  });

  it("uses membership records for quota checks under concurrent requests", async () => {
    const userIds = Array.from({ length: 53 }, () => randomUUID());
    importedUsers.push(...userIds);
    await User.create(
      userIds.map((id, index) => ({ _id: id, username: `legacy-count-${index}-${id}` })),
      { ordered: true },
    );
    const groups = [];
    for (let index = 0; index < 51; index++) {
      groups.push(await createGroup(userIds[index], `Quota group ${index}`));
    }
    const groupCodesCreated = groups.map((result) => result.group?.code);
    if (groupCodesCreated.some((code) => !code)) throw new Error("Expected quota groups to be created");
    groupCodes.push(...(groupCodesCreated as string[]));
    const targetCode = groupCodesCreated[0] as string;

    await Promise.all([
      ...Array.from({ length: 18 }, (_, index) =>
        SharerGroupMember.create({ groupCode: targetCode, userId: userIds[index + 1] }),
      ),
      ...Array.from({ length: 49 }, (_, index) =>
        SharerGroupMember.create({ groupCode: groupCodesCreated[index + 1], userId: userIds[0] }),
      ),
    ]);

    const groupJoins = await Promise.all([joinGroup(userIds[50], targetCode), joinGroup(userIds[51], targetCode)]);
    expect(groupJoins.filter((result) => result.reason === null)).toHaveLength(1);
    expect(groupJoins.filter((result) => result.reason === "member-limit")).toHaveLength(1);
    const userJoin = await joinGroup(userIds[0], groupCodesCreated[50] as string);
    expect(userJoin.reason).toBe("group-limit");
    await expect(SharerGroupMember.countDocuments({ groupCode: targetCode })).resolves.toBe(20);
    await expect(SharerGroupMember.countDocuments({ userId: userIds[0] })).resolves.toBe(50);
  });

  it("creates one account for concurrent first OAuth sign-ins", async () => {
    const providerSubject = `integration-${runId}`;
    oauthSubjects.push(providerSubject);
    const [first, second] = await Promise.all([
      findOrCreateOAuthUser("google", providerSubject, { displayName: "Integration User" }),
      findOrCreateOAuthUser("google", providerSubject, { displayName: "Integration User" }),
    ]);
    importedUsers.push(first.id);
    expect(second).toEqual(first);
    await expect(OAuthAccount.countDocuments({ provider: "google", providerSubject })).resolves.toBe(1);
  });

  it("freezes Pulse history after locking and returns stored votes", async () => {
    const userIds = [randomUUID(), randomUUID()];
    importedUsers.push(...userIds);
    await User.create(
      userIds.map((id) => ({ _id: id, username: `pulse-${id}` })),
      { ordered: true },
    );
    const first = await publishRound({ title: `${pulseTitlePrefix}first`, questions: ["Statement"] });
    pulseRoundIds.push(first.roundId);
    const question = await PulseQuestion.findOne({ roundId: first.roundId }).lean();
    if (!question) throw new Error("Published Pulse question not found");
    pulseQuestionIds.push(question._id);
    await expect(castVote(userIds[0], question._id, true)).resolves.toMatchObject({ agree: true, agreeCount: 1 });

    await publishRound({ title: `${pulseTitlePrefix}next`, questions: [] });
    const before = await getRoundHistory(userIds[1]);
    expect(before.find(({ round }) => round.id === first.roundId)?.questions[0]?.agreeCount).toBe(1);
    await expect(castVote(userIds[1], question._id, false)).resolves.toBeNull();
    await expect(getRoundHistory(userIds[1])).resolves.toEqual(before);
    await expect(castVote(userIds[0], question._id, false)).resolves.toMatchObject({
      agree: true,
      agreeCount: 1,
      disagreeCount: 0,
    });
  });

  it("publishes shared drafts without locking rounds and preserves same-round votes through visibility changes", async () => {
    const userIds = [randomUUID(), randomUUID(), randomUUID()];
    importedUsers.push(...userIds);
    await User.create(
      userIds.map((id) => ({ _id: id, username: `pulse-admin-${id}` })),
      { ordered: true },
    );

    const existingDraft = await createPulseDraft({
      title: `${pulseTitlePrefix}existing-active`,
      questions: ["Existing"],
    });
    pulseDraftIds.push(existingDraft.id);
    const existing = await publishPulseDraft(existingDraft.id, existingDraft.revision);
    pulseRoundIds.push(existing.roundId);
    const disposableDraft = await createPulseDraft({ title: null, questions: [] });
    pulseDraftIds.push(disposableDraft.id);
    await expect(deletePulseDraft(disposableDraft.id, disposableDraft.revision)).resolves.toMatchObject({
      id: disposableDraft.id,
      status: "draft",
    });
    await expect(PulseRound.exists({ _id: existing.roundId })).resolves.toBeTruthy();
    const draftInput = validatePulseDraft({ title: "  Integration round  ", questions: ["", " First "] });
    const draft = await createPulseDraft(draftInput);
    pulseDraftIds.push(draft.id);
    await expect(listPulseDrafts()).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: draft.id })]),
    );
    const saved = await updatePulseDraft(draft.id, 0, { title: draftInput.title, questions: ["First statement"] });
    expect(saved.revision).toBe(1);
    await expect(updatePulseDraft(draft.id, 0, draftInput)).rejects.toMatchObject({ code: "conflict" });

    const publishRace = await Promise.allSettled([
      publishPulseDraft(draft.id, saved.revision),
      publishPulseDraft(draft.id, saved.revision),
    ]);
    const publishedResults = publishRace.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
    const rejectedResults = publishRace.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
    expect(publishedResults).toHaveLength(1);
    expect(rejectedResults).toHaveLength(1);
    expect(rejectedResults[0]).toMatchObject({ code: "conflict" });
    const published = publishedResults[0];
    if (!published) throw new Error("Concurrent Pulse publication did not produce a round");
    pulseRoundIds.push(published.roundId);
    expect(published.title).toBe("Integration round");
    await expect(PulseRound.countDocuments({ status: "active" })).resolves.toBeGreaterThanOrEqual(2);
    await expect(PulseDraft.findById(draft.id).lean()).resolves.toMatchObject({
      status: "published",
      revision: 2,
      publishedRoundId: published.roundId,
    });
    await expect(publishPulseDraft(draft.id, saved.revision)).rejects.toMatchObject({ code: "conflict" });
    await expect(listPulseRounds()).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: published.roundId, revision: 0 })]),
    );

    const question = await PulseQuestion.findOne({ roundId: published.roundId }).lean();
    if (!question) throw new Error("Published draft question was not created");
    pulseQuestionIds.push(question._id);
    const activeFeed = await getActiveFeed(userIds[2]);
    expect(activeFeed.rounds.map(({ id }) => id)).toContain(existing.roundId);
    expect(activeFeed.rounds.map(({ id }) => id)).toContain(published.roundId);
    expect(activeFeed.questions).toContainEqual(
      expect.objectContaining({ id: question._id, roundId: published.roundId, roundTitle: "Integration round" }),
    );
    await expect(castVote(userIds[0], question._id, true)).resolves.toMatchObject({ agree: true, agreeCount: 1 });

    const unpublished = await transitionPulseRound(published.roundId, 0, "unpublish");
    expect(unpublished).toMatchObject({ status: "unpublished", revision: 1 });
    await expect(castVote(userIds[1], question._id, false)).resolves.toBeNull();
    await expect(castVote(userIds[0], question._id, false)).resolves.toBeNull();
    await expect(PulseVote.countDocuments({ questionId: question._id })).resolves.toBe(1);
    const feedAfterUnpublish = await getActiveFeed(userIds[2]);
    expect(feedAfterUnpublish.rounds.map(({ id }) => id)).not.toContain(published.roundId);
    const historyAfterUnpublish = await getRoundHistory(userIds[2]);
    expect(historyAfterUnpublish.map(({ round }) => round.id)).not.toContain(published.roundId);

    const restored = await transitionPulseRound(published.roundId, 1, "republish");
    expect(restored).toMatchObject({ id: published.roundId, status: "active", revision: 2 });
    await expect(PulseQuestion.findOne({ roundId: restored.id }).select({ _id: 1 }).lean()).resolves.toMatchObject({
      _id: question._id,
    });
    await expect(getActiveFeed(userIds[2])).resolves.toMatchObject({
      questions: expect.arrayContaining([expect.objectContaining({ id: question._id, roundId: published.roundId })]),
    });
    await expect(getRoundHistory(userIds[2])).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ round: expect.objectContaining({ id: published.roundId }) })]),
    );
    await expect(castVote(userIds[1], question._id, false)).resolves.toMatchObject({
      agree: false,
      agreeCount: 1,
      disagreeCount: 1,
    });
    await expect(PulseVote.countDocuments({ questionId: question._id })).resolves.toBe(2);

    await transitionPulseRound(published.roundId, restored.revision, "unpublish");
    await expect(deletePulseRound(published.roundId, restored.revision)).rejects.toMatchObject({ code: "conflict" });
    const deleted = await deletePulseRound(published.roundId, restored.revision + 1);
    expect(deleted.id).toBe(published.roundId);
    await expect(PulseRound.exists({ _id: published.roundId })).resolves.toBeNull();
    await expect(PulseQuestion.exists({ _id: question._id })).resolves.toBeNull();
    await expect(PulseVote.countDocuments({ questionId: question._id })).resolves.toBe(0);
    await expect(PulseDraft.exists({ _id: draft.id })).resolves.toBeNull();
  });

  it("preserves round state and votes during concurrent publication and visibility changes", async () => {
    const userIds = [randomUUID(), randomUUID()];
    importedUsers.push(...userIds);
    await User.create(
      userIds.map((id) => ({ _id: id, username: `pulse-lifecycle-race-${id}` })),
      { ordered: true },
    );

    for (const action of ["unpublish", "republish"] as const) {
      const existingDraft = await createPulseDraft({ title: `Existing ${action}`, questions: [`Existing ${action}`] });
      pulseDraftIds.push(existingDraft.id);
      const existing = await publishPulseDraft(existingDraft.id, existingDraft.revision);
      pulseRoundIds.push(existing.roundId);
      const question = await PulseQuestion.findOne({ roundId: existing.roundId }).lean();
      if (!question) throw new Error("Existing Pulse question was not created");
      pulseQuestionIds.push(question._id);
      await expect(castVote(userIds[0], question._id, true)).resolves.toMatchObject({ agree: true });

      let transitionRevision = 0;
      if (action === "republish") {
        const unpublished = await transitionPulseRound(existing.roundId, transitionRevision, "unpublish");
        transitionRevision = unpublished.revision;
      }
      const nextDraft = await createPulseDraft({ title: `Concurrent ${action}`, questions: [`Concurrent ${action}`] });
      pulseDraftIds.push(nextDraft.id);
      const race = await Promise.allSettled([
        publishPulseDraft(nextDraft.id, nextDraft.revision),
        transitionPulseRound(existing.roundId, transitionRevision, action),
      ]);
      const [publishResult, transitionResult] = race;
      expect(publishResult?.status).toBe("fulfilled");
      if (publishResult?.status !== "fulfilled") {
        throw new Error("Concurrent draft publication did not produce a round");
      }
      pulseRoundIds.push(publishResult.value.roundId);

      const current = await PulseRound.findById(existing.roundId).lean();
      expect(current?.status).toBe(action === "unpublish" ? "unpublished" : "active");
      expect(current?.revision).toBe(transitionRevision + 1);
      if (transitionResult?.status === "rejected") {
        expect(transitionResult.reason).toMatchObject({ code: "conflict" });
      } else {
        expect(transitionResult?.value).toMatchObject({
          id: existing.roundId,
          status: action === "unpublish" ? "unpublished" : "active",
          revision: transitionRevision + 1,
        });
      }
      if (current?.status === "unpublished") {
        await expect(castVote(userIds[1], question._id, false)).resolves.toBeNull();
        await expect(PulseVote.countDocuments({ questionId: question._id })).resolves.toBe(1);
      } else {
        await expect(castVote(userIds[1], question._id, false)).resolves.toMatchObject({
          agree: false,
          agreeCount: 1,
          disagreeCount: 1,
        });
        await expect(PulseVote.countDocuments({ questionId: question._id })).resolves.toBe(2);
      }
    }
    await expect(PulseRound.countDocuments({ status: "active" })).resolves.toBeGreaterThanOrEqual(1);
  });

  it("rolls back the draft, round, and counters when a publication insert fails", async () => {
    const draft = await createPulseDraft({ title: "Rollback round", questions: ["Rollback statement"] });
    pulseDraftIds.push(draft.id);
    const questionCounter = await Counter.findById("pulse-question").lean();
    const nextQuestionId = (questionCounter?.value ?? 0) + 1;
    while (await PulseQuestion.exists({ _id: nextQuestionId })) {
      throw new Error("Pulse question counter does not point to an unused ID");
    }
    pulseQuestionIds.push(nextQuestionId);
    await PulseQuestion.create({ _id: nextQuestionId, roundId: 0, position: 0, text: "Conflicting question" });
    const roundCounterBefore = await Counter.findById("pulse-round").lean();
    const questionCounterBefore = await Counter.findById("pulse-question").lean();

    await expect(publishPulseDraft(draft.id, draft.revision)).rejects.toMatchObject({ code: 11000 });

    await expect(PulseDraft.findById(draft.id).lean()).resolves.toMatchObject({ status: "draft", revision: 0 });
    await expect(PulseRound.exists({ draftId: draft.id })).resolves.toBeNull();
    await expect(Counter.findById("pulse-round").lean()).resolves.toEqual(roundCounterBefore);
    await expect(Counter.findById("pulse-question").lean()).resolves.toEqual(questionCounterBefore);
  });
});
