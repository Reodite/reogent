import { connectDatabase } from "../db";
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
} from "./models";

/** Connects to MongoDB and creates the indexes required by persistence operations. */
export async function migrate(): Promise<void> {
  await connectDatabase();
  await removeUniqueActivePulseRoundIndex();
  await Promise.all([
    AccountDeletionReceipt.createIndexes(),
    AnnouncementRecord.createIndexes(),
    BuildingFavorite.createIndexes(),
    Counter.createIndexes(),
    DegreePlan.createIndexes(),
    Message.createIndexes(),
    OAuthAccount.createIndexes(),
    PulseQuestion.createIndexes(),
    PulseVote.createIndexes(),
    Schedule.createIndexes(),
    Session.createIndexes(),
    SharerGroup.createIndexes(),
    SharerGroupMember.createIndexes(),
    SharerPerson.createIndexes(),
    User.createIndexes(),
    UserProfile.createIndexes(),
    PulseRound.createIndexes(),
    PulseDraft.createIndexes(),
  ]);
  if (process.env.AUTH_ENABLED === "false" && process.env.NODE_ENV !== "production") {
    await User.updateOne({ _id: "default" }, { $setOnInsert: { username: "local", role: 0 } }, { upsert: true });
  }
}

async function removeUniqueActivePulseRoundIndex(): Promise<void> {
  let indexes: Awaited<ReturnType<typeof PulseRound.collection.indexes>>;
  try {
    indexes = await PulseRound.collection.indexes();
  } catch (error) {
    if (typeof error !== "object" || error === null || !("code" in error) || error.code !== 26) throw error;
    indexes = [];
  }
  const legacy = indexes.find(
    (index) =>
      index.unique === true &&
      index.key.status === 1 &&
      Object.keys(index.key).length === 1 &&
      (index.partialFilterExpression as { status?: unknown } | undefined)?.status === "active",
  );
  if (!legacy?.name) return;
  try {
    await PulseRound.collection.dropIndex(legacy.name);
  } catch (error) {
    if (typeof error !== "object" || error === null || !("code" in error) || error.code !== 27) throw error;
  }
}
