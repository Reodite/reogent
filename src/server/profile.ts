import { parseProfile, type StudentProfile } from "@/src/shared/profile";
import { connectDatabase } from "./db";
import { UserProfile } from "./db/models";
import { requireUserReference, validateUserId } from "./db/references";

/** Returns the saved profile without unsupported appearance values, or null when none exists. */
export async function getProfile(userId: string): Promise<StudentProfile | null> {
  await connectDatabase();
  const saved = await UserProfile.findById(userId).lean();
  if (!saved) return null;
  const { theme, ...profile } = saved.data as StudentProfile;
  return theme === "light" || theme === "dark" ? { ...profile, theme } : profile;
}

/** Upserts the caller's profile. */
export async function saveProfile(userId: string, data: StudentProfile): Promise<void> {
  validateUserId(userId);
  const parsed = parseProfile(data);
  if (!parsed.ok) throw new Error(parsed.error);
  await connectDatabase();
  await requireUserReference(userId);
  await UserProfile.findOneAndUpdate(
    { _id: userId },
    { $set: { data: parsed.value, updatedAt: new Date() } },
    { upsert: true, runValidators: true },
  );
}
