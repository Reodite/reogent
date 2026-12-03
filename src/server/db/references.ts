import type { ClientSession } from "mongoose";
import { User } from "./models";

export function validateUserId(userId: string): void {
  if (typeof userId !== "string" || userId.length === 0) throw new Error("Invalid user reference");
}

export async function requireUserReference(userId: string): Promise<void> {
  validateUserId(userId);
  if (!(await User.exists({ _id: userId, deletionPending: { $ne: true } }))) {
    throw new Error("User reference does not exist");
  }
}

export async function lockUserForWrite(userId: string, session: ClientSession): Promise<void> {
  validateUserId(userId);
  const user = await User.findOneAndUpdate(
    { _id: userId, deletionPending: { $ne: true } },
    { $currentDate: { sharerGroupUpdatedAt: true } },
    { session, returnDocument: "after" },
  );
  if (!user) throw new Error("User reference does not exist");
}
