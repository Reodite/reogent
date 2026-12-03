"use client";

// Shared state for the /app shell: the canvas view the Answer Canvas (AI Mode)
// or Full-Bleed Tool (Tools Mode) renders, the map highlight and focus contract,
// the AI/Tools mode toggle, the below-wide Answer Sheet, and the session list.
//
// `workspaceView` is the single source of truth for the right pane. `activeChannel`
// mirrors it as `{ id, state }` for consumers that key on `id`. `setActiveChannel`
// writes through to `workspaceView`. `activateCanvasView` and `setWorkspaceView`
// are the agent-driven and Tools-mode entry points.
import { useAppAuth } from "@/src/components/auth/app-auth";
import { useApi } from "@/src/components/providers";
import { PANE_BY_ID } from "@/src/components/shell/pane-registry";
import { useShellNavigation } from "@/src/components/shell/shell-navigation";
import { useShellMode } from "@/src/components/shell/use-shell-mode";
import type { SessionSummary, ToolCall } from "@/src/lib/api-types";
import { parseToolPath } from "@/src/lib/pane-route";
import { cachePaneState, getCachedPaneState } from "@/src/lib/pane-state-cache";
import { LAST_CHAT_PATH_KEY, type ShellMode } from "@/src/lib/shell-mode";
import { toolCallToCanvasView } from "@/src/lib/walking";
import type { MapHighlight } from "@/src/lib/walking";
import type { CanvasView, PaneId, PaneState } from "@/src/shared/panes";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export type { CanvasView, MapHighlight };
export type { ShellMode };

export type ActiveChannel = { id: PaneId; state: PaneState } | null;

export interface ChatShellState {
  workspaceView: CanvasView | null;
  setWorkspaceView: (view: CanvasView | null) => void;
  /** Loads the canvas for a mapped tool call and expands the inline pane; the
   *  full-screen phone canvas opens only through `setAnswerSheetOpen`. Unmapped
   *  calls are a no-op. When `callKey` identifies the chip that triggered it,
   *  only that chip highlights. */
  activateCanvasView: (call: ToolCall, callKey?: string) => void;

  /** Key of the tool-call chip that opened the current pane; only that chip shows
   *  the active highlight. Null when the pane was opened another way. */
  activeCallKey: string | null;

  /** True when the user intentionally dismissed the pane; auto-open skips. */
  userDismissedPane: boolean;
  setUserDismissedPane: (dismissed: boolean) => void;

  mode: ShellMode;
  setMode: (mode: ShellMode) => void;

  answerSheetOpen: boolean;
  setAnswerSheetOpen: (open: boolean) => void;

  rightPaneCollapsed: boolean;
  setRightPaneCollapsed: (c: boolean) => void;

  activeChannel: ActiveChannel;
  /** Opens an explicitly selected pane, or clears the canvas for null. */
  setActiveChannel: (id: PaneId | null, state?: PaneState) => void;

  highlight: MapHighlight | null;
  focusNonce: number;

  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  newChatNonce: number;
  startNewChat: () => void;

  sessions: SessionSummary[];
  sessionsLoading: boolean;
  sessionsError: string | null;
  sessionsHasMore: boolean;
  sessionsLoadingMore: boolean;
  sessionsLoadMoreError: string | null;
  refreshSessions: () => void;
  loadMoreSessions: () => void;
  addOptimisticSession: (sessionId: string, title: string) => void;
  renameSessionLocally: (sessionId: string, title: string) => void;
  removeSessionLocally: (sessionId: string) => void;

  /** Pending "ask the AI this" request (e.g. from a pane's context menu).
   *  ChatPanel consumes it by nonce and sends it as a user message. */
  askAiRequest: { text: string; attachment?: AskAiAttachment; nonce: number } | null;
  /** Switches to AI mode and queues `text` (plus an optional data attachment)
   *  to be sent as a chat message. */
  askAi: (text: string, attachment?: AskAiAttachment) => void;
  /** Clears the pending request once ChatPanel has sent it. Without this a
   *  remounted panel (mode switch, navigation) would re-consume the same
   *  request and send it again — the "infinite conversations" bug. */
  consumeAskAi: () => void;
}

/** Data a pane attaches to an Ask AI prompt: shown as a file bubble in the
 *  chat, appended as text after the prompt for the agent. */
export interface AskAiAttachment {
  title: string;
  content: string;
}

const ChatShellContext = createContext<ChatShellState | null>(null);

// Activation state resolution: explicit overrides win over the cached
// last-known state, which wins over the registry default. Callers pass only
// the fields they mean to force (a tool call's highlight, a course code from
// the URL) and everything else the user had comes back.
function resolveActivationState(id: PaneId, overrides: PaneState): PaneState {
  return {
    ...PANE_BY_ID[id]?.defaultState,
    ...getCachedPaneState(id),
    ...overrides,
  };
}

export function useChatShell(): ChatShellState {
  const value = useContext(ChatShellContext);
  if (!value) throw new Error("useChatShell must be used within <ChatShellProvider>");
  return value;
}

/** Null-safe variant for components that also render outside the shell (tests,
 *  embedded widgets) — shell-dependent affordances no-op when absent. */
export function useChatShellOptional(): ChatShellState | null {
  return useContext(ChatShellContext);
}

export function ChatShellProvider({ initialMode = "ai", children }: { initialMode?: ShellMode; children: ReactNode }) {
  const api = useApi();
  const auth = useAppAuth();
  const listSessionPageRef = useRef(api.listSessionPage);
  listSessionPageRef.current = api.listSessionPage;
  const { committedPathname, displayPathname, push: navigate } = useShellNavigation();

  const [workspaceViewState, setWorkspaceViewState] = useState<CanvasView | null>(null);
  const routedActivation = useMemo(() => parseToolPath(displayPathname), [displayPathname]);
  const committedActivation = useMemo(() => parseToolPath(committedPathname), [committedPathname]);
  const workspaceView = useMemo<CanvasView | null>(() => {
    if (!routedActivation) return workspaceViewState;
    const currentState =
      workspaceViewState?.paneId === routedActivation.paneId ? workspaceViewState.state : ({} as PaneState);
    return {
      paneId: routedActivation.paneId,
      state: resolveActivationState(routedActivation.paneId, { ...currentState, ...routedActivation.state }),
    };
  }, [routedActivation, workspaceViewState]);
  const [activeCallKey, setActiveCallKey] = useState<string | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [newChatNonce, setNewChatNonce] = useState(0);
  const [mode, setMode] = useShellMode(initialMode, { committedPathname, displayPathname });
  const [answerSheetOpen, setAnswerSheetOpen] = useState(false);
  // Collapses the wide AI-mode right pane: chat fills the row when true, and a
  // topbar button re-expands. Auto-expanded below when a tool activates. The
  // public setter also clears the chip highlight on collapse, so a closed pane
  // leaves no chip marked active.
  const [rightPaneCollapsed, setRightPaneCollapsedState] = useState(true);
  const setRightPaneCollapsed = useCallback((c: boolean) => {
    setRightPaneCollapsedState(c);
    if (c) setActiveCallKey(null);
  }, []);
  // Set when the user manually dismisses the pane. Auto-open at stream-end skips
  // while this is true; an explicit widget click-toggle and session start clear it.
  const [userDismissedPane, setUserDismissedPane] = useState(false);

  const canLoadSessions = auth.status === "signedIn" && !auth.isGuest;
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(canLoadSessions);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [sessionsHasMore, setSessionsHasMore] = useState(false);
  const [sessionsLoadingMore, setSessionsLoadingMore] = useState(false);
  const [sessionsLoadMoreError, setSessionsLoadMoreError] = useState<string | null>(null);
  const loadSeq = useRef(0);
  const sessionCursorRef = useRef<string | null>(null);
  const loadingMoreRef = useRef(false);
  const seenSessionCursors = useRef(new Set<string>());
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    };
  }, []);

  const doRefresh = useCallback(() => {
    const seq = ++loadSeq.current;
    setSessionsError(null);
    setSessionsLoadMoreError(null);
    if (!canLoadSessions) {
      setSessions([]);
      sessionCursorRef.current = null;
      setSessionsHasMore(false);
      setSessionsLoading(false);
      return;
    }

    setSessionsLoading(true);
    setSessionsLoadingMore(false);
    loadingMoreRef.current = false;
    listSessionPageRef
      .current()
      .then((page) => {
        if (loadSeq.current !== seq || !mountedRef.current) return;
        setSessions(page.sessions);
        sessionCursorRef.current = page.next_cursor;
        setSessionsHasMore(page.next_cursor !== null);
        seenSessionCursors.current.clear();
        setSessionsLoading(false);
      })
      .catch((error: unknown) => {
        if (loadSeq.current !== seq || !mountedRef.current) return;
        setSessionsLoading(false);
        setSessionsError(error instanceof Error ? error.message : "Couldn't load sessions");
      });
  }, [canLoadSessions]);

  const loadMoreSessions = useCallback(() => {
    const cursor = sessionCursorRef.current;
    if (!canLoadSessions || sessionsLoading || !cursor || loadingMoreRef.current) return;
    const seq = loadSeq.current;
    if (seenSessionCursors.current.has(cursor)) {
      setSessionsLoadMoreError("Session pagination did not advance");
      setSessionsHasMore(false);
      return;
    }
    loadingMoreRef.current = true;
    setSessionsLoadingMore(true);
    setSessionsLoadMoreError(null);
    listSessionPageRef
      .current(cursor)
      .then((page) => {
        if (loadSeq.current !== seq || !mountedRef.current) return;
        const nextCursor = page.next_cursor;
        if (nextCursor !== null && (nextCursor === cursor || seenSessionCursors.current.has(nextCursor))) {
          setSessionsLoadMoreError("Session pagination did not advance");
          setSessionsHasMore(false);
          return;
        }
        seenSessionCursors.current.add(cursor);
        setSessions((current) => {
          const byId = new Map(current.map((session) => [session.session_id, session]));
          for (const session of page.sessions) byId.set(session.session_id, session);
          return [...byId.values()].sort((left, right) => {
            const recency = Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
            if (recency !== 0) return recency;
            return left.session_id < right.session_id ? 1 : left.session_id > right.session_id ? -1 : 0;
          });
        });
        sessionCursorRef.current = nextCursor;
        setSessionsHasMore(nextCursor !== null);
      })
      .catch((error: unknown) => {
        if (loadSeq.current !== seq || !mountedRef.current) return;
        setSessionsLoadMoreError(error instanceof Error ? error.message : "Couldn't load more sessions");
      })
      .finally(() => {
        if (loadSeq.current === seq) {
          loadingMoreRef.current = false;
          if (mountedRef.current) setSessionsLoadingMore(false);
        }
      });
  }, [canLoadSessions, sessionsLoading]);

  const refreshSessions = useCallback(() => {
    if (!canLoadSessions) return;
    // Debounce: at most one refresh per 2s to avoid spamming during rapid exchanges
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(doRefresh, 2000);
  }, [canLoadSessions, doRefresh]);

  useEffect(() => {
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current);
      debounceTimer.current = null;
    }
    doRefresh();
  }, [doRefresh]);

  // A collapsed pane would silently swallow tool activations (workspaceView set),
  // so expand the right pane whenever a tool becomes active — unless the user
  // previously dismissed the pane.
  const userDismissedPaneRef = useRef(false);
  userDismissedPaneRef.current = userDismissedPane;
  useEffect(() => {
    if (workspaceView !== null && !userDismissedPaneRef.current) setRightPaneCollapsedState(false);
  }, [workspaceView]);

  const setWorkspaceView = useCallback((view: CanvasView | null) => {
    // Every pane-state write also lands in the browser cache, so what the user
    // typed/selected survives tab swaps and reloads (restored below).
    if (view) cachePaneState(view.paneId, view.state);
    setWorkspaceViewState(view);
    if (view === null) setActiveCallKey(null);
  }, []);

  useLayoutEffect(() => {
    if (!committedActivation) return;
    setWorkspaceViewState((current) => {
      const currentState = current?.paneId === committedActivation.paneId ? current.state : {};
      const state = resolveActivationState(committedActivation.paneId, {
        ...currentState,
        ...committedActivation.state,
      });
      cachePaneState(committedActivation.paneId, state);
      return { paneId: committedActivation.paneId, state };
    });
    setActiveCallKey(null);
  }, [committedActivation]);

  const activateCanvasView = useCallback(
    (call: ToolCall, callKey?: string) => {
      const view = toolCallToCanvasView(call);
      if (view) {
        setWorkspaceView({ paneId: view.paneId, state: resolveActivationState(view.paneId, view.state) });
        setActiveCallKey(callKey ?? null);
        setRightPaneCollapsed(false);
        // Bump the focus nonce so the map re-focuses on the new highlight.
        setFocusNonce((n) => n + 1);
      }
    },
    [setWorkspaceView, setRightPaneCollapsed],
  );

  const setActiveChannel = useCallback(
    (id: PaneId | null, state: PaneState = {}) => {
      if (!id) {
        setWorkspaceView(null);
        return;
      }
      setUserDismissedPane(false);
      setAnswerSheetOpen(true);
      setRightPaneCollapsed(false);
      setWorkspaceView({ paneId: id, state: resolveActivationState(id, state) });
      setActiveCallKey(null);
    },
    [setWorkspaceView, setRightPaneCollapsed],
  );

  const addOptimisticSession = useCallback((sessionId: string, title: string) => {
    setSessions((prev) => {
      if (prev.some((s) => s.session_id === sessionId)) return prev;
      return [{ session_id: sessionId, title, updatedAt: new Date().toISOString() }, ...prev];
    });
  }, []);

  const renameSessionLocally = useCallback((sessionId: string, title: string) => {
    setSessions((prev) => prev.map((s) => (s.session_id === sessionId ? { ...s, title } : s)));
  }, []);

  const removeSessionLocally = useCallback((sessionId: string) => {
    setSessions((prev) => prev.filter((s) => s.session_id !== sessionId));
  }, []);

  const startNewChat = useCallback(() => {
    setNewChatNonce((n) => n + 1);
  }, []);

  const [askAiRequest, setAskAiRequest] = useState<{
    text: string;
    attachment?: AskAiAttachment;
    nonce: number;
  } | null>(null);
  // Monotonic across consumes — a cleared request must not reset the counter,
  // or a second ask in the same panel lifetime would reuse a consumed nonce.
  const askAiNonceRef = useRef(0);
  const isGuestRef = useRef(auth.isGuest);
  isGuestRef.current = auth.isGuest;
  const consumeAskAi = useCallback(() => {
    setAskAiRequest(null);
  }, []);
  const askAi = useCallback(
    (text: string, attachment?: AskAiAttachment) => {
      // AI mode is guest-locked (same gate as the mode toggle).
      if (isGuestRef.current) return;
      setMode("ai");
      askAiNonceRef.current += 1;
      setAskAiRequest({ text, attachment, nonce: askAiNonceRef.current });
      // Mode derives from the URL, so switching to AI means navigating to the
      // chat route — restore the last-visited chat like the mode toggle does.
      let target = "/app";
      try {
        const last = sessionStorage.getItem(LAST_CHAT_PATH_KEY);
        if (last && (last === "/app" || last.startsWith("/app/chat/"))) target = last;
      } catch {
        /* sessionStorage unavailable */
      }
      navigate(target);
    },
    [navigate, setMode],
  );

  const activeChannel = useMemo<ActiveChannel>(
    () => (workspaceView ? { id: workspaceView.paneId, state: workspaceView.state } : null),
    [workspaceView],
  );
  const highlight: MapHighlight | null =
    activeChannel?.id === "map" ? ((activeChannel.state.highlight as MapHighlight | undefined) ?? null) : null;

  const value = useMemo<ChatShellState>(
    () => ({
      workspaceView,
      setWorkspaceView,
      activateCanvasView,
      activeCallKey,
      userDismissedPane,
      setUserDismissedPane,
      mode,
      setMode,
      answerSheetOpen,
      setAnswerSheetOpen,
      rightPaneCollapsed,
      setRightPaneCollapsed,
      activeChannel,
      setActiveChannel,
      highlight,
      focusNonce,
      sidebarOpen,
      setSidebarOpen,
      newChatNonce,
      startNewChat,
      sessions,
      sessionsLoading,
      sessionsError,
      sessionsHasMore,
      sessionsLoadingMore,
      sessionsLoadMoreError,
      refreshSessions,
      loadMoreSessions,
      addOptimisticSession,
      renameSessionLocally,
      removeSessionLocally,
      askAiRequest,
      askAi,
      consumeAskAi,
    }),
    [
      workspaceView,
      setWorkspaceView,
      activateCanvasView,
      activeCallKey,
      userDismissedPane,
      mode,
      setMode,
      answerSheetOpen,
      rightPaneCollapsed,
      setRightPaneCollapsed,
      activeChannel,
      setActiveChannel,
      highlight,
      focusNonce,
      sidebarOpen,
      newChatNonce,
      startNewChat,
      sessions,
      sessionsLoading,
      sessionsError,
      sessionsHasMore,
      sessionsLoadingMore,
      sessionsLoadMoreError,
      refreshSessions,
      loadMoreSessions,
      addOptimisticSession,
      renameSessionLocally,
      removeSessionLocally,
      askAiRequest,
      askAi,
      consumeAskAi,
    ],
  );

  return <ChatShellContext.Provider value={value}>{children}</ChatShellContext.Provider>;
}
