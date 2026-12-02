import { degreePlanSchema } from "@/src/shared/user-data-schemas";
import { connectDatabase } from "./db";
import { DegreePlan } from "./db/models";
import { requireUserReference, validateUserId } from "./db/references";

/** The caller's saved plan, or null when none exists. */
export async function getPlan(userId: string): Promise<unknown | null> {
  await connectDatabase();
  const saved = await DegreePlan.findById(userId).lean();
  return saved?.data ?? null;
}

/** Upserts the caller's plan. */
export async function savePlan(userId: string, data: unknown): Promise<void> {
  validateUserId(userId);
  const parsed = degreePlanSchema.parse(data);
  await connectDatabase();
  await requireUserReference(userId);
  await DegreePlan.findOneAndUpdate(
    { _id: userId },
    { $set: { data: parsed, updatedAt: new Date() } },
    { upsert: true, runValidators: true },
  );
}
