import { consumeDailyChatMessage, DAILY_CHAT_LIMIT, recordTokenUsage } from "@/src/server/account";
import { streamAgent, type StreamEvent } from "@/src/server/agent/stream";
import { withStoredActivity } from "@/src/server/agent2/history";
import { streamAgent as streamAgentV2 } from "@/src/server/agent2/loop";
import { requireUser } from "@/src/server/auth";
import type { ActivityBlock, ChatMessage } from "@/src/server/core/types";
import { validateChatRequest } from "@/src/server/core/validate";
import { modules } from "@/src/server/modules";
import { getPlan } from "@/src/server/plans";
import { getProfile } from "@/src/server/profile";
import { rateLimitResponse } from "@/src/server/rate-limit";
import { createCapacityLimit, MAX_TIMER_MS, positiveIntegerEnv } from "@/src/server/resource-limits";
import { getSchedule } from "@/src/server/schedules";
import { getSearch } from "@/src/server/search";
import { appendExchange, canWriteSession, createSession } from "@/src/server/sessions/store";
import { generateSessionTitle } from "@/src/server/sessions/title";
import { fitExchange } from "@/src/shared/user-data-schemas";
import { json, readJson, requireJson, serverError } from "../http";

const MAX_BODY_BYTES = 256 * 1024; // 256 KB
const CHAT_LIMIT = { windowMs: 60_000, maxRequests: 20 };
const acquireChat = createCapacityLimit(positiveIntegerEnv("CHAT_MAX_CONCURRENT", 8));
const CHAT_TIMEOUT_MS = positiveIntegerEnv("CHAT_TIMEOUT_MS", 180_000, MAX_TIMER_MS);
/** Runs the four-tool harness in src/server/agent2 instead of the original one. */
const AGENT_V2 = process.env.AGENT_V2 === "true";
const FAILURE_MESSAGE = "Could not complete the response. Please try again.";

const USAGE_WRITE_ATTEMPTS = 3;
const USAGE_RETRY_MS = 100;

/** Adds a turn's tokens to the student's total, retrying a failed write with backoff. */
async function recordTurnUsage(userId: string, totalTokens: number): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await recordTokenUsage(userId, totalTokens);
      return;
    } catch (e) {
      if (attempt >= USAGE_WRITE_ATTEMPTS) {
        console.error("token usage write failed", e instanceof Error ? e.message : e);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, USAGE_RETRY_MS * 2 ** (attempt - 1)));
    }
  }
}

/** Settles with the promise, or rejects with the abort reason as soon as the signal fires. */
async function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason ?? new Error("Chat setup aborted"));
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const ctError = requireJson(request);
    if (ctError) return ctError;

    const user = await requireUser(request);
    if (user instanceof Response) return user;

    const limited = rateLimitResponse(`chat:${user.sub}`, CHAT_LIMIT);
    if (limited) return limited;

    const result = await readJson(request, MAX_BODY_BYTES);
    if (result instanceof Response) return result;
    const { body } = result;
    const parsed = validateChatRequest(body);
    if (!parsed.ok) return json({ error: parsed.error }, 400);

    if (parsed.value.session_id && !(await canWriteSession(user.sub, parsed.value.session_id))) {
      return json({ error: "Session not found" }, 404);
    }
    if (!(await consumeDailyChatMessage(user.sub))) {
      return json(
        {
          error: `You've used all ${DAILY_CHAT_LIMIT} messages for today. You can send more after midnight Pacific time.`,
        },
        429,
      );
    }

    const releaseCapacity = acquireChat();
    if (!releaseCapacity) {
      const response = json({ error: "The assistant is busy. Please try again." }, 503);
      response.headers.set("Retry-After", "1");
      return response;
    }

    let sessionId = parsed.value.session_id;
    if (!sessionId) {
      try {
        sessionId = await createSession(user.sub);
      } catch (error) {
        releaseCapacity();
        throw error;
      }
    }
    const lastUser = parsed.value.messages.findLast((m) => m.role === "user");
    const owner = new AbortController();
    const deadline = setTimeout(() => owner.abort(new Error("Chat deadline exceeded")), CHAT_TIMEOUT_MS);
    const abortOwner = () => owner.abort(request.signal.reason);
    request.signal.addEventListener("abort", abortOwner, { once: true });
    if (request.signal.aborted) abortOwner();
    // Setup reads race the deadline and the client, so a slow database can't hold a slot.
    // Profile failures only omit prompt defaults; they do not block chat.
    let profile: Awaited<ReturnType<typeof getProfile>>;
    let history: ChatMessage[] = parsed.value.messages;
    try {
      profile = await untilAborted(
        getProfile(user.sub).catch((error: unknown) => {
          console.warn("profile load failed", error instanceof Error ? error.message : error);
          return null;
        }),
        owner.signal,
      );
      if (AGENT_V2) {
        history = await untilAborted(
          withStoredActivity(user.sub, parsed.value.session_id, parsed.value.messages),
          owner.signal,
        );
      }
    } catch (error) {
      clearTimeout(deadline);
      request.signal.removeEventListener("abort", abortOwner);
      releaseCapacity();
      if (request.signal.aborted) return new Response(null, { status: 204 });
      if (owner.signal.aborted) return json({ error: FAILURE_MESSAGE }, 504);
      throw error;
    }
    const encoder = new TextEncoder();
    let iterator: AsyncIterator<StreamEvent>;
    try {
      iterator = (
        AGENT_V2
          ? streamAgentV2(history, {
              search: getSearch(),
              profile,
              records: { plan: () => getPlan(user.sub), schedule: () => getSchedule(user.sub) },
              signal: owner.signal,
            })
          : streamAgent(parsed.value.messages, {
              modules,
              search: getSearch(),
              profile,
              signal: owner.signal,
            })
      )[Symbol.asyncIterator]();
    } catch (error) {
      clearTimeout(deadline);
      request.signal.removeEventListener("abort", abortOwner);
      releaseCapacity();
      throw error;
    }
    const activity: ActivityBlock[] = [];
    const isFirstExchange = parsed.value.messages.filter((m) => m.role === "user").length === 1;
    let closed = false;
    let clientCancelled = false;
    let persistencePending = false;
    let cleanup: Promise<void> | undefined;
    let finalized = false;
    // Usage adds up over the turn and is written once when it ends, however it ends.
    let turnTokens = 0;
    let usageRecorded = false;
    const recordUsage = () => {
      if (usageRecorded) return;
      usageRecorded = true;
      if (turnTokens > 0) void recordTurnUsage(user.sub, turnTokens);
    };
    const finalize = () => {
      recordUsage();
      if (finalized || persistencePending) return;
      finalized = true;
      clearTimeout(deadline);
      request.signal.removeEventListener("abort", abortOwner);
      releaseCapacity();
    };
    const cleanupIterator = () => {
      cleanup ??= (async () => {
        try {
          await iterator.return?.(undefined);
        } catch {
          // Preserve the primary stream result if iterator cleanup fails.
        }
      })();
      return cleanup;
    };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`${JSON.stringify({ type: "session", session_id: sessionId })}\n`));
      },
      async pull(controller) {
        try {
          let event: Awaited<ReturnType<typeof iterator.next>>["value"];
          do {
            owner.signal.throwIfAborted();
            const next = await iterator.next();
            owner.signal.throwIfAborted();
            if (next.done) {
              recordUsage();
              await cleanupIterator();
              closed = true;
              controller.close();
              return;
            }
            event = next.value;
            if (event.type === "usage" && Number.isSafeInteger(event.totalTokens) && event.totalTokens > 0) {
              turnTokens += event.totalTokens;
            }
          } while (event.type === "usage");
          if (event.type === "thinking") {
            const last = activity[activity.length - 1];
            if (last?.type === "thinking") last.content += event.delta;
            else activity.push({ type: "thinking", content: event.delta });
          } else if (event.type === "tool_start") {
            activity.push({ type: "tool_call", content: event.name, input: event.input });
          } else if (event.type === "tool_end") {
            // Both harnesses announce every call of a step, then finish them in the same
            // order, so a result belongs to the oldest unfinished call with its name.
            const call = activity.find(
              (a) => a.type === "tool_call" && a.content === event.name && a.result === undefined,
            );
            if (call) call.result = event.result;
          }
          if (event.type === "done") {
            let saved = false;
            if (lastUser) {
              persistencePending = true;
              try {
                // A long turn can record more text, citations or activity than one stored
                // answer holds; they are shrunk rather than losing the whole exchange.
                const stored = fitExchange(event.message, activity, event.citations);
                await appendExchange(
                  user.sub,
                  sessionId,
                  lastUser.content,
                  stored.message,
                  stored.activity.length > 0 ? stored.activity : undefined,
                  stored.citations,
                );
                saved = true;
              } finally {
                persistencePending = false;
                if (clientCancelled || request.signal.aborted || owner.signal.aborted) finalize();
              }
            }
            // The deadline passing while the exchange was saved doesn't undo the save, so a
            // student still connected gets the answer instead of a Retry that stores it twice.
            if (clientCancelled || request.signal.aborted || (owner.signal.aborted && !saved)) {
              await cleanupIterator();
              return;
            }
            if (closed) return;
            controller.enqueue(encoder.encode(`${JSON.stringify({ ...event, session_id: sessionId })}\n`));
            if (lastUser) {
              if (isFirstExchange && !clientCancelled) {
                generateSessionTitle(user.sub, sessionId, lastUser.content, event.message);
              }
            }
            await cleanupIterator();
            finalize();
            if (!closed) {
              closed = true;
              controller.close();
            }
          } else if (event.type === "error") {
            controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
            await cleanupIterator();
            finalize();
            if (!closed) {
              closed = true;
              controller.close();
            }
          } else {
            controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
          }
        } catch (error) {
          if (!owner.signal.aborted) owner.abort(error);
          await cleanupIterator();
          finalize();
          if (!clientCancelled && !request.signal.aborted) {
            if (!closed)
              controller.enqueue(encoder.encode(`${JSON.stringify({ type: "error", message: FAILURE_MESSAGE })}\n`));
          }
          if (!closed) {
            closed = true;
            controller.close();
          }
        }
      },
      async cancel(reason) {
        clientCancelled = true;
        closed = true;
        owner.abort(reason);
        await cleanupIterator();
        finalize();
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
      },
    });
  } catch (e) {
    return serverError(e);
  }
}
