"use client";

// Chat panel (task 3.1): history load, optimistic send with in-flight lock,
// error banner with retry resending the same message, inline iteration warning,
// and highlight publication for the map via the walking_distance renderer.
import { ChatComposerFrame, ChatFrame } from "@/src/components/chat/chat-frame";
import { ChatInput, type ChatInputHandle } from "@/src/components/chat/chat-input";
import {
  ChatAnswerContext,
  ChatPlanCardIdsContext,
  ChatPlanCardsContext,
  ChatReplyContext,
} from "@/src/components/chat/chat-reply-context";
import { useChatShell } from "@/src/components/chat/chat-shell-context";
import {
  AssistantMessage,
  buildUserContent,
  condenseActivity,
  lastCanvasCall,
  splitUserContent,
  TypingIndicator,
  UserMessage,
  type ActivityBlock,
  type DisplayMessage,
} from "@/src/components/chat/message";
import { Icon } from "@/src/components/icons";
import { useApi } from "@/src/components/providers";
import { INLINE_CANVAS_QUERY } from "@/src/components/shell/answer-sheet";
import { ChatMessagesSkeleton } from "@/src/components/shell/shell-loading";
import { useShellNavigation } from "@/src/components/shell/shell-navigation";
import { Button, CloseButton } from "@/src/components/ui/button";
import { ErrorBoundary } from "@/src/components/ui/error-boundary";
import { RetryState } from "@/src/components/ui/feedback";
import { Heading } from "@/src/components/ui/heading";
import { SkeletonGroup } from "@/src/components/ui/skeleton";
import { ApiError, isToolError, type ChatMessage } from "@/src/lib/api-types";
import { siteAudio } from "@/src/lib/audio";
import { toolCallToCanvasView } from "@/src/lib/walking";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type HistoryState = "loading" | "ready" | "failed";

// Suggestions grouped by category. The picker selects one from each bucket,
// guaranteeing the first impression covers routes (map aha), courses, money, and other.
const SUGGESTION_BUCKETS = {
  routes: [
    "How long is the walk from IKB to ICCS?",
    "How do I get from the Nest to Buchanan?",
    "How far is the bus loop from the engineering buildings?",
    "Walk from the Student Union Building to Koerner Library",
    "How do I get from Totem Park to the chemistry building?",
    "Walk time from Allard Hall to the Law building?",
    "Distance from Place Vanier to the bookstore?",
  ],
  courses: [
    "Find 3-credit CPSC courses with no prerequisites",
    "What are the prereqs for CPSC 310?",
    "Show me MATH courses available in Term 1",
    "Find BIOL courses that count toward a Science breadth requirement",
    "What are the easiest 3-credit electives?",
    "What COMM courses can I take without prerequisites?",
    "Find 200-level ENGL courses offered in Term 2",
    "What PSYC courses are offered in the summer?",
    "Show me HIST courses with no prereqs",
    "What 400-level CPSC courses are offered next term?",
  ],
  money: [
    "What's tuition per credit for international Science students?",
    "How much does a full-time Arts degree cost per year?",
    "What are the student fees for 2025W?",
    "Estimated living cost for a year at UBC?",
    "Domestic vs international tuition for Engineering?",
    "How much is a full course load in Science?",
  ],
  other: [
    "Find study spaces with room for six people",
    "What's the grade distribution for CHEM 121?",
    "Any events on campus this week?",
    "Where can I park near the engineering buildings?",
    "What are the admission requirements for Computer Science?",
    "When is the last day to drop a course without a W?",
    "Find coffee shops near the Nest",
    "What's the average GPA for MATH 100?",
    "Find study spaces in Buchanan",
    "When does registration open for 2026W Term 1?",
    "Find food options near the engineering buildings",
    "Show me study spaces in IKB",
    "Where is the Aquatic Centre?",
    "What are the admission requirements for Sauder?",
  ],
};

const GREETINGS = [
  "What do you need to find?",
  "Go ahead, I'm listening.",
  "Your campus, decoded.",
  "Course planning? Wayfinding? Shoot.",
  "What are you trying to figure out?",
  "Pick a question or type your own.",
  "I've got the whole course catalog in here.",
  "Where on campus do you need to be?",
  "Tuition math, route math, or both?",
];

const TIPS = [
  "Walking route questions draw the path on the map.",
  "Grade distributions go back several years.",
  "Events, parking, study spaces — all searchable.",
  "Answers come from indexed UBC data, not guesses.",
  "Tuition estimates break down by program and residency.",
  "Building searches show the location on the map.",
  "Library hours include holiday and exam schedules.",
  "Admission requirements vary by program — ask about yours.",
  "Food and services near any building are one question away.",
  "Prerequisites chain together — I'll trace them.",
  "Key academic dates: add/drop deadlines, reading breaks, exams.",
  "Cost estimates cover tuition, fees, and living expenses.",
];

let messageSeq = 0;
function nextId(): string {
  messageSeq += 1;
  return `m${messageSeq}`;
}

// Minimal error boundary: if the composer crashes, show a recovery prompt
// instead of killing the entire chat panel.
function ComposerFallback() {
  return (
    <ChatComposerFrame>
      <p className="text-muted flex min-h-14 items-center justify-center text-center text-xs">
        Something went wrong. Reload to restore.
      </p>
    </ChatComposerFrame>
  );
}

// Renders LLM-generated follow-up suggestions after a response.
function FollowUpChips({ onSend, followUps }: { onSend: (text: string) => void; followUps?: string[] }) {
  const reduce = useReducedMotion();
  if (!followUps || followUps.length === 0) return null;
  return (
    <motion.div
      initial={reduce ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
      className="flex flex-wrap gap-2 pt-2"
    >
      {followUps.map((chip) => (
        <Button
          key={chip}
          variant="outline"
          size="pill"
          wrap
          onClick={() => onSend(chip)}
          className="max-w-full text-left"
        >
          {chip}
        </Button>
      ))}
    </motion.div>
  );
}

interface QueuedReply {
  text: string;
  /** The conversationKey and session id that showed when the card was pressed. */
  conversation: number;
  session: string;
}

/** How many plan-change cards an assistant message shows: its edit_plan calls that proposed edits. */
function planCardCount(activity: ActivityBlock[] | undefined): number {
  return (activity ?? []).filter((block) => {
    if (block.type !== "tool_call" || block.content !== "edit_plan" || isToolError(block.result)) return false;
    const edits = (block.result as { edits?: unknown } | undefined)?.edits;
    return Array.isArray(edits) && edits.length > 0;
  }).length;
}

/** A short, stable digest of a string (53-bit cyrb53), for naming a card by its changes. */
function digest(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

type PlanCardIds = Map<string, ReadonlyMap<string, string>>;

/**
 * Names each plan-change card by message id and call key (as message.tsx keys it), so a card
 * can remember its press across reloads, where message ids change. A name is the session, a
 * digest of the card's changes, and how many earlier cards in the conversation proposed the
 * same changes. Without a saved session there are no names. A message whose names didn't
 * change keeps the same map, so its cards don't re-render while another message streams.
 */
function planCardIds(messages: DisplayMessage[], sessionId: string, previous: PlanCardIds): PlanCardIds {
  const out: PlanCardIds = new Map();
  if (!sessionId) return out;
  const seen = new Map<string, number>();
  for (const message of messages) {
    if (message.role !== "assistant" || !message.activity?.length) continue;
    const ids = new Map<string, string>();
    condenseActivity(message.activity).forEach((block, idx) => {
      if (block.type !== "tool_call" || block.content !== "edit_plan" || isToolError(block.result)) return;
      const edits = (block.result as { edits?: unknown } | undefined)?.edits;
      if (!Array.isArray(edits) || !edits.length) return;
      const changes = digest(JSON.stringify(edits));
      const count = seen.get(changes) ?? 0;
      seen.set(changes, count + 1);
      ids.set(`${message.id}:tc-${idx}`, `${sessionId}:${changes}:${count}`);
    });
    if (!ids.size) continue;
    const before = previous.get(message.id);
    const same = before?.size === ids.size && [...ids].every(([key, id]) => before.get(key) === id);
    out.set(message.id, same && before ? before : ids);
  }
  return out;
}

function toConversation(messages: DisplayMessage[]): ChatMessage[] {
  return messages.map(({ role, content }) => ({ role, content }));
}

export function ChatPanel({ sessionId: initialSessionId }: { sessionId: string | null }) {
  const api = useApi();
  const navigation = useShellNavigation();
  const [sessionId, setSessionId] = useState<string>(() => initialSessionId ?? "");
  const sessionIdRef = useRef(initialSessionId ?? "");
  const serverSessionReceived = useRef(false);
  const prefersReducedMotion = useReducedMotion();
  const {
    setActiveChannel,
    activateCanvasView,
    setWorkspaceView,
    userDismissedPane,
    setUserDismissedPane,
    sessions,
    refreshSessions,
    addOptimisticSession,
    newChatNonce,
    askAiRequest,
    consumeAskAi,
  } = useChatShell();
  const lastNewChatNonce = useRef(newChatNonce);
  // Counts new-chat resets, so a card's reply can tell its conversation has gone.
  const [conversationKey, setConversationKey] = useState(0);
  const conversationKeyRef = useRef(0);
  const [queuedReplies, setQueuedReplies] = useState<QueuedReply[]>([]);

  const [historyState, setHistoryState] = useState<HistoryState>("loading");
  const [historyNonce, setHistoryNonce] = useState(0);
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [sending, setSending] = useState(false);
  const [slowResponse, setSlowResponse] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const announceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Announce then clear after 1s so repeated identical messages re-trigger
  const announce = useCallback((msg: string) => {
    if (announceTimer.current) clearTimeout(announceTimer.current);
    setAnnouncement(msg);
    announceTimer.current = setTimeout(() => setAnnouncement(""), 1000);
  }, []);

  // Stable greeting — pick once per mount, don't flicker on re-render.
  const greeting = useMemo(() => GREETINGS[Math.floor(Math.random() * GREETINGS.length)], []);
  const tip = useMemo(() => TIPS[Math.floor(Math.random() * TIPS.length)], []);

  // Pick one suggestion per category, route first to guarantee map aha moment.
  // The "other" pick is time-aware: study spaces in evening, events on weekdays.
  const randomSuggestions = useMemo(() => {
    const pick = (arr: string[]) => arr[Math.floor(Math.random() * arr.length)];
    const hour = new Date().getHours();
    const otherPool = SUGGESTION_BUCKETS.other;
    // Bias toward contextually relevant "other" suggestions
    let otherPick: string;
    if (hour >= 18 || hour < 6) {
      // Favor study-space suggestions in the evening.
      const evening = otherPool.filter((s) => /study|room/i.test(s));
      otherPick = evening.length > 0 ? pick(evening) : pick(otherPool);
    } else if (hour >= 6 && hour < 12) {
      // Morning: events and calendar
      const morning = otherPool.filter((s) => /event|registration|drop|date/i.test(s));
      otherPick = morning.length > 0 ? pick(morning) : pick(otherPool);
    } else {
      otherPick = pick(otherPool);
    }
    return [
      pick(SUGGESTION_BUCKETS.routes),
      pick(SUGGESTION_BUCKETS.courses),
      pick(SUGGESTION_BUCKETS.money),
      otherPick,
    ];
  }, []);

  const inputRef = useRef<ChatInputHandle>(null);
  const scrollRef = useRef<HTMLElement>(null);
  const pendingRetry = useRef<{ conversation: ChatMessage[] } | null>(null);

  // Cleanup: abort in-flight requests and cancel pending frames on unmount.
  const alive = useRef(true);
  const deltaFlushRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Set while a reset discards an in-flight exchange; its abort must not write
  // stopped messages into the fresh conversation.
  const discardingRef = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abortRef.current?.abort();
      if (deltaFlushRef.current) cancelAnimationFrame(deltaFlushRef.current);
    };
  }, []);

  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const sessionTitle = useMemo(() => {
    const summary = sessions.find((s) => s.session_id === sessionId);
    if (summary) return summary.title;
    const firstUser = messages.find((m) => m.role === "user");
    return firstUser ? splitUserContent(firstUser.content).text : "New conversation";
  }, [sessions, sessionId, messages]);

  // Apply reset requests made after this panel mounts.
  useEffect(() => {
    if (newChatNonce === lastNewChatNonce.current) return;
    lastNewChatNonce.current = newChatNonce;
    conversationKeyRef.current += 1;
    setConversationKey(conversationKeyRef.current);
    setQueuedReplies([]);
    serverSessionReceived.current = false;
    pendingRetry.current = null;
    setSendError(null);
    setSessionId("");
    sessionIdRef.current = "";
    window.history.replaceState(null, "", "/app/chat");
    if (abortRef.current) {
      discardingRef.current = true;
      abortRef.current.abort();
    }
    inputRef.current?.focus();
  }, [newChatNonce]);

  // Fresh session context: clear any route from a previous session, load history.
  // historyNonce re-runs the load for the failed-state "Try again" button.
  useEffect(() => {
    void historyNonce;
    setActiveChannel(null);
    pendingRetry.current = null;
    setSendError(null);
    // New chat (no session ID yet) — start empty, skip fetch
    if (!sessionId) {
      setMessages([]);
      setHistoryState("ready");
      return;
    }
    // Session ID arrived from the server during this panel's first exchange.
    if (serverSessionReceived.current) {
      setHistoryState("ready");
      return;
    }
    let cancelled = false;
    setHistoryState("loading");
    api
      .getSession(sessionId)
      .then((history) => {
        if (cancelled) return;
        setMessages(
          history.map((m) => ({
            id: nextId(),
            role: m.role,
            content: m.content,
            activity: m.activity,
            citations: m.citations ?? undefined,
          })),
        );
        // Restore this conversation's last mapped tool call, else reset to idle map.
        const toCall = (b: ActivityBlock) => ({ name: b.content, input: b.input ?? {}, result: b.result });
        const mapped = history
          .flatMap((m) => (m.activity ?? []).filter((b) => b.type === "tool_call").map(toCall))
          .reverse()
          .find((c) => toolCallToCanvasView(c));
        setUserDismissedPane(false);
        if (mapped) {
          const view = toolCallToCanvasView(mapped);
          if (view) setWorkspaceView(view);
        } else setWorkspaceView(null);
        setHistoryState("ready");
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 404) {
          // Not found = a brand-new session id; start empty.
          setMessages([]);
          setHistoryState("ready");
        } else {
          setHistoryState("failed");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, sessionId, setActiveChannel, setWorkspaceView, setUserDismissedPane, historyNonce]);

  // Stick-to-bottom: auto-scroll when new content arrives IF user is near the bottom.
  const isNearBottom = useRef(true);

  // Track scroll position to know if user scrolled away from bottom.
  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const onScroll = () => {
      const threshold = 80; // px from bottom
      isNearBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < threshold;
    };
    node.addEventListener("scroll", onScroll, { passive: true });
    return () => node.removeEventListener("scroll", onScroll);
  }, []);

  // When user sends a message, pin to bottom for the duration of the response.
  const wasSendingRef = useRef(false);
  useEffect(() => {
    if (sending && !wasSendingRef.current) {
      isNearBottom.current = true;
    }
    wasSendingRef.current = sending;
  }, [sending]);

  // Scroll to bottom when messages change (new message, streaming content, activity, sending state).
  const messageCount = messages.length;
  const lastMessageContent = messages.length > 0 ? messages[messages.length - 1].content : "";
  const lastActivityCount = messages.length > 0 ? (messages[messages.length - 1].activity?.length ?? 0) : 0;
  useEffect(() => {
    void messageCount;
    void sending;
    void lastMessageContent;
    void lastActivityCount;
    const node = scrollRef.current;
    if (!node || !isNearBottom.current) return;
    const behavior = sending || prefersReducedMotion ? "instant" : "smooth";
    node.scrollTo({ top: node.scrollHeight, behavior });
  }, [messageCount, sending, lastMessageContent, lastActivityCount, prefersReducedMotion]);

  // Preserve existing focus when history or a response finishes.
  useEffect(() => {
    if (historyState === "ready" && !sending && document.activeElement === document.body) {
      inputRef.current?.focus();
    }
  }, [historyState, sending]);

  // Honest expectations: flag responses that pass 5s.
  useEffect(() => {
    if (!sending) {
      setSlowResponse(false);
      return;
    }
    const timer = setTimeout(() => setSlowResponse(true), 5000);
    return () => clearTimeout(timer);
  }, [sending]);

  const runExchange = useCallback(
    (conversation: ChatMessage[], overrideSessionId?: string) => {
      const activeId = overrideSessionId || sessionId;
      setSending(true);
      setSendError(null);

      const controller = new AbortController();
      abortRef.current = controller;
      const agentAudio = siteAudio.startAgent(controller.signal);

      // Add a placeholder assistant message for streaming text
      const streamId = nextId();
      setMessages((current) => [...current, { id: streamId, role: "assistant", content: "", activity: [] }]);

      let streamedText = "";
      // Ordered thinking + tool-call blocks. Tool calls (widget and internal
      // alike) live here, so history and canvas driving read one source.
      const activity: ActivityBlock[] = [];

      const updateMessage = (updates: Partial<DisplayMessage>) => {
        setMessages((current) => current.map((m) => (m.id === streamId ? { ...m, ...updates } : m)));
      };

      api
        .chat(
          activeId || null,
          conversation,
          {
            onSession(id) {
              if (!alive.current) return;
              if (!sessionIdRef.current) {
                serverSessionReceived.current = true;
                sessionIdRef.current = id;
                setSessionId(id);
                const firstUserMessage = messagesRef.current.find((message) => message.role === "user");
                addOptimisticSession(id, firstUserMessage?.content.slice(0, 80) || "New chat");
                window.history.replaceState(null, "", `/app/chat/${id}`);
              }
            },
            onThinking(delta) {
              if (!alive.current) return;
              agentAudio("thinking");
              // Append to the last thinking block only if it's immediately preceding (no tool calls in between)
              const last = activity[activity.length - 1];
              if (last?.type === "thinking") {
                last.content += delta;
              } else {
                activity.push({ type: "thinking", content: delta });
              }
              updateMessage({ activity: [...activity] });
            },
            onToolStart(name, input) {
              if (!alive.current) return;
              agentAudio("working");
              activity.push({ type: "tool_call", content: name, input, result: undefined });
              updateMessage({ activity: [...activity] });
            },
            onToolEnd(name, result) {
              if (!alive.current) return;
              agentAudio(isToolError(result) ? "toolFailure" : "toolComplete");
              // Calls of a step start together and finish in the same order, so a result
              // belongs to the oldest unfinished call with its name.
              const i = activity.findIndex(
                (a) => a.type === "tool_call" && a.content === name && a.result === undefined,
              );
              if (i !== -1) activity[i] = { ...activity[i], result };
              updateMessage({ activity: [...activity] });
            },
            onTextClear() {
              if (!alive.current) return;
              agentAudio("thinking");
              streamedText = "";
              updateMessage({ content: "" });
            },
            onDelta(delta) {
              if (!alive.current) return;
              agentAudio("responding");
              streamedText += delta;
              // Batch text deltas: flush to state once per animation frame
              if (!deltaFlushRef.current) {
                deltaFlushRef.current = requestAnimationFrame(() => {
                  deltaFlushRef.current = null;
                  if (alive.current) updateMessage({ content: streamedText });
                });
              }
            },
            onCitations(citations) {
              if (!alive.current) return;
              updateMessage({ citations });
            },
          },
          controller.signal,
        )
        .then((response) => {
          if (!alive.current) return;
          pendingRetry.current = null;
          // Replace placeholder with final message including warning and follow-ups.
          updateMessage({
            content: response.message,
            warning: response.warning,
            followUps: response.follow_ups,
            citations: response.citations,
            activity: activity.length > 0 ? [...activity] : undefined,
          });
          // Drive the canvas to the last mapped tool call; leave the canvas
          // as-is when the answer has no mapped widget.
          // The inline pane opens with the chip key (`${streamId}:tc-${condensedIdx}`)
          // marking exactly that chip active. Phones and dismissed panes only
          // load the view; the message's artifact card opens it.
          const mapped = lastCanvasCall(condenseActivity(activity));
          if (mapped) {
            if (userDismissedPane || !window.matchMedia(INLINE_CANVAS_QUERY).matches) {
              const view = toolCallToCanvasView(mapped.call);
              if (view) setWorkspaceView(view);
            } else {
              activateCanvasView(mapped.call, `${streamId}:tc-${mapped.index}`);
            }
          }
          announce("New response from assistant");
          refreshSessions();
          agentAudio("complete");
        })
        .catch((error: unknown) => {
          if (discardingRef.current) {
            discardingRef.current = false;
            return;
          }
          if (!alive.current) return;
          // Abort is not an error — mark the partial message as stopped so the user
          // knows the response was intentionally cut short.
          if (error instanceof DOMException && error.name === "AbortError") {
            if (streamedText) {
              updateMessage({ content: streamedText, stopped: true });
            } else {
              // No content streamed — remove the empty placeholder
              setMessages((current) => current.filter((m) => m.id !== streamId));
            }
            return;
          }
          pendingRetry.current = { conversation };
          // Remove the empty placeholder on error — the error banner communicates the failure
          if (!streamedText && !activity.length) {
            setMessages((current) => current.filter((m) => m.id !== streamId));
          } else {
            // Partial content exists — mark it as failed
            updateMessage({ content: streamedText, stopped: true });
          }
          const message =
            error instanceof ApiError && error.status !== 500
              ? error.message
              : "Couldn't get a response. Please try again.";
          setSendError(message);
          announce(`Error: ${message}`);
          agentAudio("failure");
        })
        .finally(() => {
          agentAudio("idle");
          if (alive.current) {
            setSending(false);
            abortRef.current = null;
          }
        });
    },
    [
      api,
      sessionId,
      activateCanvasView,
      setWorkspaceView,
      userDismissedPane,
      refreshSessions,
      announce,
      addOptimisticSession,
    ],
  );

  const send = useCallback(
    (text: string, attachment?: { title: string; content: string }) => {
      if (sending) return;
      if (abortRef.current) return;
      // The agent sees one string: the prompt with the attachment's text
      // appended. The UI splits it back apart for display (see message.tsx).
      const userMessage: DisplayMessage = { id: nextId(), role: "user", content: buildUserContent(text, attachment) };
      const conversation = toConversation([...messagesRef.current, userMessage]);
      setMessages((current) => [...current, userMessage]);
      announce("Message sent");
      runExchange(conversation, sessionIdRef.current);
    },
    [sending, runExchange, announce],
  );

  // Consume a queued "Ask AI" request (e.g. a course card's context menu) —
  // once per nonce, deferred until history is loaded and no send is in flight.
  // The request is cleared in the provider after sending: this panel remounts
  // on mode switches, which resets the nonce ref — without the clear, every
  // remount would re-send the request into a fresh conversation.
  const consumedAskNonce = useRef(0);
  useEffect(() => {
    if (!askAiRequest || askAiRequest.nonce <= consumedAskNonce.current) return;
    if (historyState !== "ready" || sending) return;
    consumedAskNonce.current = askAiRequest.nonce;
    send(askAiRequest.text, askAiRequest.attachment);
    consumeAskAi();
  }, [askAiRequest, historyState, sending, send, consumeAskAi]);

  // Replies a card sends for the student (e.g. Allow on a plan change) wait for the answer
  // in progress to finish, then go out in order. Each belongs to the conversation that showed
  // when its card was pressed: a card may finish after a new chat started, and its reply
  // must not land there.
  const isCurrentReply = useCallback(
    (entry: QueuedReply) =>
      entry.conversation === conversationKeyRef.current && (!entry.session || entry.session === sessionIdRef.current),
    [],
  );
  const reply = useCallback(
    (text: string) => {
      const entry = { text, conversation: conversationKey, session: sessionId };
      if (isCurrentReply(entry)) setQueuedReplies((queue) => [...queue, entry]);
    },
    [conversationKey, sessionId, isCurrentReply],
  );
  useEffect(() => {
    if (!queuedReplies.length || historyState !== "ready" || sending || abortRef.current) return;
    const [next, ...rest] = queuedReplies;
    setQueuedReplies(rest);
    if (isCurrentReply(next)) send(next.text);
  }, [queuedReplies, historyState, sending, send, isCurrentReply]);

  // For each assistant message, what the student wrote next (see ChatAnswerContext), so a
  // card the conversation has moved past can't be pressed again.
  const answers = useMemo(() => {
    const out = new Map<string, string | null>();
    let after: string | null = null;
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (message.role === "user") after = message.content;
      else {
        out.set(message.id, after);
        after = "";
      }
    }
    return out;
  }, [messages]);

  const cardIdsRef = useRef<PlanCardIds>(new Map());
  const cardIds = useMemo(() => {
    cardIdsRef.current = planCardIds(messages, sessionId, cardIdsRef.current);
    return cardIdsRef.current;
  }, [messages, sessionId]);

  const retry = useCallback(() => {
    const pending = pendingRetry.current;
    if (!pending) return;
    // Remove any stopped/empty assistant message left from the failed attempt
    setMessages((current) => {
      const last = current[current.length - 1];
      if (last?.role === "assistant" && last.stopped) return current.slice(0, -1);
      return current;
    });
    runExchange(pending.conversation, sessionIdRef.current);
  }, [runExchange]);

  const stopGenerating = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  return (
    <ChatReplyContext.Provider value={reply}>
      <ChatFrame
        aria-label="Conversation"
        header={
          <Heading as="h1" className="min-w-0 truncate">
            {sessionTitle}
          </Heading>
        }
        scrollRef={scrollRef}
        messagesBusy={historyState === "loading" || sending}
        footer={
          <>
            <output className="sr-only" aria-live="polite">
              {announcement}
            </output>
            <ErrorBoundary key={newChatNonce} fallback={<ComposerFallback />}>
              <ChatInput
                ref={inputRef}
                disabled={sending || historyState !== "ready"}
                thinking={sending}
                showDisclaimer={messages.length > 0}
                tip={tip}
                onSend={send}
                onStop={sending ? stopGenerating : undefined}
              />
            </ErrorBoundary>
          </>
        }
      >
        {historyState === "loading" && (
          <SkeletonGroup label="Loading conversation" className="h-full">
            <ChatMessagesSkeleton />
          </SkeletonGroup>
        )}

        {historyState === "failed" ? (
          <RetryState
            title="Couldn't load this conversation"
            message="Try again, or start with a fresh chat."
            onRetry={() => setHistoryNonce((nonce) => nonce + 1)}
            secondaryAction={
              <Button variant="primary" data-sound="navigation" onClick={() => navigation.push("/app")}>
                Start new chat
              </Button>
            }
            className="h-full justify-center px-4"
          />
        ) : null}

        <AnimatePresence>
          {historyState === "ready" && messages.length === 0 && !sending && (
            <motion.div
              key="empty-state"
              initial={prefersReducedMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: prefersReducedMotion ? 0 : 0.15 }}
              className="flex min-h-full flex-col px-3 text-center sm:px-6"
            >
              <div className="m-auto flex w-full max-w-xl flex-col items-center">
                <span className="bg-surface text-primary flex size-12 items-center justify-center rounded-2xl">
                  <Icon name="school" size={24} />
                </span>
                <Heading size="title" className="mt-4">
                  {greeting}
                </Heading>
                <p className="text-on-surface-variant mt-2 max-w-80 text-sm leading-relaxed">
                  Courses, tuition, walking routes, study spaces, grades, events, parking — all from real UBC data.
                </p>
                <nav aria-label="Suggested questions" className="mt-5 flex w-full flex-wrap justify-center gap-2">
                  {randomSuggestions.map((suggestion, index) => (
                    <Button
                      key={suggestion}
                      variant="outline"
                      size="pill"
                      wrap
                      onClick={() => send(suggestion)}
                      data-sound="off"
                      disabled={sending}
                      style={{ animationDelay: `${index * 60}ms` }}
                      className="animate-message-in max-w-full min-w-0 text-center"
                    >
                      {suggestion}
                    </Button>
                  ))}
                </nav>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {historyState === "ready" && messages.length > 0 && (
          <div role="log" aria-label="Conversation" className="flex min-w-0 flex-col gap-6">
            {messages.map((message, idx) =>
              message.role === "user" ? (
                <UserMessage key={message.id} message={message} />
              ) : message.content || (message.activity && message.activity.length > 0) ? (
                <ChatAnswerContext.Provider key={message.id} value={answers.get(message.id) ?? null}>
                  <ChatPlanCardsContext.Provider value={planCardCount(message.activity)}>
                    <ChatPlanCardIdsContext.Provider value={cardIds.get(message.id) ?? null}>
                      <AssistantMessage
                        message={message}
                        showAvatar={idx === 0 || messages[idx - 1].role !== "assistant"}
                      />
                    </ChatPlanCardIdsContext.Provider>
                  </ChatPlanCardsContext.Provider>
                </ChatAnswerContext.Provider>
              ) : null,
            )}
            <AnimatePresence>
              {sending &&
                (!messages.length ||
                  messages[messages.length - 1]?.role !== "assistant" ||
                  (!messages[messages.length - 1]?.content && !messages[messages.length - 1]?.activity?.length)) && (
                  <motion.div
                    key="typing-indicator"
                    initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0, transition: { duration: prefersReducedMotion ? 0 : 0.15 } }}
                    exit={{
                      opacity: 0,
                      y: prefersReducedMotion ? 0 : -4,
                      transition: { duration: prefersReducedMotion ? 0 : 0.12 },
                    }}
                  >
                    <TypingIndicator slow={slowResponse} isFirstMessage={messages.length <= 1} />
                  </motion.div>
                )}
            </AnimatePresence>
            {!sending && !sendError && messages.length > 0 && messages[messages.length - 1].role === "assistant" && (
              <FollowUpChips onSend={send} followUps={messages[messages.length - 1].followUps} />
            )}
            {sendError && (
              <div
                role="alert"
                className="animate-message-in border-error/30 bg-error-container/40 flex flex-col items-start justify-between gap-3 rounded-xl border px-4 py-3 sm:flex-row sm:items-center"
              >
                <p id="send-error-msg" className="text-on-surface flex min-w-0 items-center gap-2 text-sm break-words">
                  <Icon name="alert" size={16} className="text-error shrink-0" />
                  {sendError}
                </p>
                <div className="flex shrink-0 gap-2">
                  <Button onClick={retry} data-sound="off" disabled={sending} aria-describedby="send-error-msg">
                    <Icon name="refresh2" size={14} />
                    Retry
                  </Button>
                  <CloseButton label="Dismiss error" onClick={() => setSendError(null)} />
                </div>
              </div>
            )}
          </div>
        )}
      </ChatFrame>
    </ChatReplyContext.Provider>
  );
}
