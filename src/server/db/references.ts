import { User } from "./models";

export function validateUserId(userId: string): void {
  if (typeof userId !== "string" || userId.length === 0) throw new Error("Invalid user reference");
}

export async function requireUserReference(userId: string): Promise<void> {
  validateUserId(userId);
  if (!(await User.exists({ _id: userId }))) throw new Error("User reference does not exist");
}
