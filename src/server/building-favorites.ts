import { connectDatabase } from "./db";
import { BuildingFavorite, User } from "./db/models";
import { lockUserForWrite, validateUserId } from "./db/references";

export async function listBuildingFavorites(userId: string): Promise<string[]> {
  await connectDatabase();
  return readBuildingFavorites(userId);
}

async function readBuildingFavorites(userId: string): Promise<string[]> {
  const favorites = await BuildingFavorite.find({ userId }).sort({ createdAt: -1, buildingCode: 1 }).lean();
  return favorites.map(({ buildingCode }) => String(buildingCode));
}

/** Applies the requested saved state idempotently and returns the account's ordered codes. */
export async function setBuildingFavorite(userId: string, buildingCode: string, saved: boolean): Promise<string[]> {
  validateUserId(userId);
  if (typeof buildingCode !== "string" || !/^[A-Z0-9_-]{1,8}$/.test(buildingCode)) {
    throw new Error("Invalid building code");
  }
  if (typeof saved !== "boolean") throw new Error("Invalid favorite state");
  await connectDatabase();
  if (saved) {
    try {
      const session = await User.startSession();
      try {
        await session.withTransaction(async () => {
          await lockUserForWrite(userId, session);
          await BuildingFavorite.updateOne(
            { userId, buildingCode },
            { $setOnInsert: { createdAt: new Date() } },
            { upsert: true, session },
          );
        });
      } finally {
        await session.endSession();
      }
    } catch (error) {
      if (!isFavoriteDuplicate(error, userId, buildingCode)) throw error;
    }
  } else {
    const session = await User.startSession();
    try {
      await session.withTransaction(async () => {
        await lockUserForWrite(userId, session);
        await BuildingFavorite.deleteOne({ userId, buildingCode }, { session });
      });
    } finally {
      await session.endSession();
    }
  }
  return readBuildingFavorites(userId);
}

function isFavoriteDuplicate(error: unknown, userId: string, buildingCode: string): boolean {
  if (typeof error !== "object" || error === null || !("code" in error) || error.code !== 11000) return false;
  const duplicate = error as { keyValue?: Record<string, unknown>; keyPattern?: Record<string, unknown> };
  if (duplicate.keyValue?.userId === userId && duplicate.keyValue.buildingCode === buildingCode) return true;
  return (
    duplicate.keyPattern !== undefined &&
    Object.keys(duplicate.keyPattern).length === 2 &&
    duplicate.keyPattern.userId === 1 &&
    duplicate.keyPattern.buildingCode === 1
  );
}
