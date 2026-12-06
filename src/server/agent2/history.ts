import type { ChatMessage } from "@/src/server/core/types";
import { getSessionMessages } from "@/src/server/sessions/store";

/** Takes earlier tool results from the stored session, never from the client, so replayed
 * records are ones the server produced. Messages that don't line up get none. */
export async function withStoredActivity(
  userId: string,
  sessionId: string | undefined,
  messages: ChatMessage[],
): Promise<ChatMessage[]> {
  const plain = messages.map(({ role, content }) => ({ role, content }));
  if (!sessionId) return plain;
  const stored = await getSessionMessages(userId, sessionId).catch(() => null);
  if (!stored) return plain;
  return plain.map((m, i) => {
    const s = stored[i];
    return s && s.role === m.role && s.content === m.content && s.activity ? { ...m, activity: s.activity } : m;
  });
}
