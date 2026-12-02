import { savedScheduleSchema } from "@/src/shared/user-data-schemas";
import { connectDatabase } from "./db";
import { Schedule } from "./db/models";
import { requireUserReference, validateUserId } from "./db/references";

/** The caller's saved schedule, or null when none exists. */
export async function getSchedule(userId: string): Promise<unknown | null> {
  await connectDatabase();
  const saved = await Schedule.findById(userId).lean();
  return saved?.data ?? null;
}

/** Upserts the caller's schedule. */
export async function saveSchedule(userId: string, data: unknown): Promise<void> {
  validateUserId(userId);
  const parsed = savedScheduleSchema.parse(data);
  await connectDatabase();
  await requireUserReference(userId);
  await Schedule.findOneAndUpdate(
    { _id: userId },
    { $set: { data: parsed, updatedAt: new Date() } },
    { upsert: true, runValidators: true },
  );
}
