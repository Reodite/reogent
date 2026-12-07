import type { ChatMessage } from "@/src/server/core/types";
import { getSessionMessages } from "@/src/server/sessions/store";

/** Takes earlier tool results from the stored session, never from the client, so replayed
 * records are ones the server produced. Stored and client messages are paired in order by
 * role and content: the client also keeps messages the server never saved (a stopped
 * partial answer, the question of a turn that failed), so positions don't line up.
 * Client messages without a stored match get no activity. */
export async function withStoredActivity(
  userId: string,
  sessionId: string | undefined,
  messages: ChatMessage[],
): Promise<ChatMessage[]> {
  const plain: ChatMessage[] = messages.map(({ role, content }) => ({ role, content }));
  if (!sessionId) return plain;
  const stored = await getSessionMessages(userId, sessionId).catch(() => null);
  if (!stored) return plain;
  let next = 0;
  for (const s of stored) {
    let i = next;
    while (i < plain.length && (plain[i].role !== s.role || plain[i].content !== s.content)) i++;
    if (i === plain.length) continue; // the client no longer has this stored message
    if (s.activity) plain[i] = { ...plain[i], activity: s.activity };
    next = i + 1;
  }
  return plain;
}
