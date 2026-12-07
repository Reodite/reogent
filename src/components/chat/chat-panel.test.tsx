// @vitest-environment happy-dom
import { AudioProvider } from "@/src/components/audio/audio-provider";
import { ChatPanel } from "@/src/components/chat/chat-panel";
import { ChatShellProvider, useChatShell, type ChatShellState } from "@/src/components/chat/chat-shell-context";
import { usePlanner } from "@/src/components/degree-planner/planner-store";
import type { ChatMessage, ToolCall } from "@/src/lib/api-types";
import { siteAudio } from "@/src/lib/audio";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("motion/react", async (importOriginal) => {
  const original = await importOriginal<typeof import("motion/react")>();
  const React = await import("react");
  const motionProps = new Set([
    "animate",
    "custom",
    "exit",
    "initial",
    "layout",
    "layoutId",
    "onAnimationComplete",
    "transition",
    "variants",
    "whileDrag",
    "whileHover",
    "whileTap",
  ]);
  const staticElement = (tag: string) =>
    function StaticMotionElement({ children, ...props }: { children?: ReactNode } & Record<string, unknown>) {
      const domProps = Object.fromEntries(Object.entries(props).filter(([key]) => !motionProps.has(key)));
      return React.createElement(tag, domProps, children);
    };

  return {
    ...original,
    AnimatePresence: ({ children }: { children?: ReactNode }) => <>{children}</>,
    motion: {
      create: original.motion.create,
      button: staticElement("button"),
      div: staticElement("div"),
      li: staticElement("li"),
      span: staticElement("span"),
    },
    useReducedMotion: () => true,
  };
});

// Hoisted mutable API so each test can program `chat`/`getSession` independently.
const api = vi.hoisted(() => ({
  chat: vi.fn(),
  getSession: vi.fn(async () => [] as ChatMessage[]),
  listSessionPage: vi.fn(async () => ({ sessions: [], next_cursor: null })),
  renameSession: vi.fn(async () => {}),
  deleteSession: vi.fn(async () => {}),
  getPlan: vi.fn(async () => ({ plan: null as unknown })),
  savePlan: vi.fn(async (_plan: unknown) => {}),
}));
const signedIn = { status: "signedIn" } as const;
const auth = vi.hoisted(() => ({ current: { status: "signedIn" } as Record<string, unknown> }));

vi.mock("@/src/components/providers", () => ({ useApi: () => api }));
vi.mock("@/src/components/auth/app-auth", () => ({ useAppAuth: () => auth.current }));
vi.mock("@/src/components/prereq-tree/prereq-tree-pane", () => ({
  PrereqTreePane: function MockPrereqTreePane() {
    return null;
  },
}));
vi.mock("@/src/components/map/map-panel", () => ({
  MapArea: function MockMapArea() {
    return null;
  },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  usePathname: () => "/app",
  useParams: () => ({}),
}));

interface ChatResult {
  session_id: string;
  message: string;
  tool_calls: ToolCall[];
}
interface ChatCallbacks {
  onSession?: (sessionId: string) => void;
  onThinking?: (delta: string) => void;
  onDelta?: (delta: string) => void;
  onToolStart?: (name: string, input: Record<string, unknown>) => void;
  onToolEnd?: (name: string, result: unknown) => void;
}

/** An assistant history message with the given tool calls as activity blocks. */
function activityMsg(content: string, tools: ToolCall[]): ChatMessage {
  return {
    role: "assistant",
    content,
    activity: tools.map((t) => ({ type: "tool_call" as const, content: t.name, input: t.input, result: t.result })),
  };
}

const mem = new Map<string, string>();
const storage: Storage = {
  getItem: (k) => mem.get(k) ?? null,
  setItem: (k, v) => void mem.set(k, String(v)),
  removeItem: (k) => void mem.delete(k),
  clear: () => mem.clear(),
  key: (i: number) => Array.from(mem.keys())[i] ?? null,
  get length() {
    return mem.size;
  },
};

beforeAll(() => {
  for (const target of [globalThis, window])
    Object.defineProperty(target, "sessionStorage", { value: storage, configurable: true, writable: true });
  for (const target of [globalThis, window])
    Object.defineProperty(target, "localStorage", { value: storage, configurable: true, writable: true });
  Object.defineProperty(window, "matchMedia", {
    value: (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }),
    configurable: true,
    writable: true,
  });
});
afterEach(() => {
  mem.clear();
  api.chat.mockReset();
  api.getSession.mockReset();
  api.getSession.mockResolvedValue([]);
  api.getPlan.mockReset();
  api.getPlan.mockResolvedValue({ plan: null });
  cleanup();
  vi.restoreAllMocks();
  shellRef.current = null;
  auth.current = signedIn;
});
afterAll(() => {
  sessionStorage.clear();
  localStorage.clear();
});

const shellRef: { current: ChatShellState | null } = { current: null };
function Capture() {
  shellRef.current = useChatShell();
  return null;
}

function renderPanel(sessionId: string | null = null) {
  return render(
    <AudioProvider>
      <ChatShellProvider>
        <ChatPanel sessionId={sessionId} />
        <Capture />
      </ChatShellProvider>
    </AudioProvider>,
  );
}

function courseCall(code: string): ToolCall {
  return {
    name: "show_widget",
    input: { type: "course" },
    result: {
      type: "course",
      result: {
        code,
        subject: code.slice(0, 4),
        number: code.slice(4),
        title: `${code} title`,
        description: "",
        credits: 3,
        prerequisite: null,
        corequisite: null,
        sections: [],
        terms: [],
        total_sections: 0,
      },
    },
  };
}
const tuitionCall: ToolCall = {
  name: "get_tuition",
  input: { program: "BSc" },
  result: { program: "BSc", amount_cad: 5000, student_type: "domestic", cohort_year: 2026 },
};

/** Program `chat` to stream the given tool calls (tool_start+tool_end) then resolve. */
function streamResponse(tools: ToolCall[]) {
  let callCount = 0;
  api.chat.mockImplementation(async (_sid: string | null, _conv: ChatMessage[], cb: ChatCallbacks) => {
    callCount += 1;
    const id = `server-session-${callCount}`;
    act(() => cb?.onSession?.(id));
    for (const t of tools) {
      cb?.onToolStart?.(t.name, t.input);
      cb?.onToolEnd?.(t.name, t.result);
    }
    return { session_id: id, message: "ok", tool_calls: tools };
  });
}

/** Type into the composer and click send, then wait for the exchange to resolve. */
async function send(text: string) {
  const textarea = document.querySelector('textarea[aria-label="Message the assistant"]') as HTMLTextAreaElement;
  fireEvent.change(textarea, { target: { value: text } });
  const sendBtn = document.querySelector('button[aria-label="Send message"]') as HTMLButtonElement;
  fireEvent.click(sendBtn);
  // Wait for the request to fire, then flush the promise's .then (canvas drive).
  await waitFor(() => expect(api.chat).toHaveBeenCalled());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
}

describe("Agent stream canvas activation", () => {
  it("a mapped tool call loads its canvas view after the stream resolves", async () => {
    streamResponse([courseCall("CPSC 110")]);
    renderPanel(null);
    await send("what is CPSC 110");
    expect(shellRef.current?.workspaceView?.paneId).toBe("course-lookup");
    expect(shellRef.current?.workspaceView?.state.code).toBe("CPSC 110");
  });

  it("an unmapped-only turn leaves the existing canvas unchanged", async () => {
    // Existing session whose last assistant turn already drove the canvas.
    api.getSession.mockResolvedValue([
      { role: "user", content: "CPSC 110?" },
      activityMsg("ok", [courseCall("CPSC 110")]),
    ]);
    renderPanel("sess-1");
    await waitFor(() => expect(shellRef.current?.workspaceView?.paneId).toBe("course-lookup"));
    // A follow-up unmapped turn on the SAME session must not clear the canvas.
    streamResponse([tuitionCall]);
    await send("tuition?");
    expect(shellRef.current?.workspaceView?.paneId).toBe("course-lookup");
    expect(shellRef.current?.workspaceView?.state.code).toBe("CPSC 110");
  });
});

describe("Restoring the latest widget after reload", () => {
  it("re-activates the last mapped tool's view on session load", async () => {
    api.getSession.mockResolvedValue([
      { role: "user", content: "what is CPSC 110" },
      activityMsg("ok", [courseCall("CPSC 110")]),
    ]);
    renderPanel("sess-2");
    await waitFor(() => {
      expect(shellRef.current?.workspaceView?.paneId).toBe("course-lookup");
      expect(shellRef.current?.workspaceView?.state.code).toBe("CPSC 110");
    });
  });

  it("resets to the idle map when no assistant turn mapped to a view", async () => {
    api.getSession.mockResolvedValue([{ role: "user", content: "tuition?" }, activityMsg("ok", [tuitionCall])]);
    renderPanel("sess-3");
    await waitFor(() => expect(shellRef.current?.workspaceView).toBeNull());
  });
});

describe("Revisiting earlier widgets with keyboard activation", () => {
  it("uses explicit native controls to revisit earlier widgets", async () => {
    api.getSession.mockResolvedValue([
      { role: "user", content: "CPSC 110?" },
      activityMsg("ok", [courseCall("CPSC 110")]),
      { role: "user", content: "CPSC 320?" },
      activityMsg("ok", [courseCall("CPSC 320")]),
    ]);
    const { container } = renderPanel("sess-4");
    // Reload restores the last mapped tool (CPSC 320).
    await waitFor(() => expect(shellRef.current?.workspaceView?.state.code).toBe("CPSC 320"));

    const widgets = container.querySelectorAll('[data-widget="show_widget"]');
    expect(widgets.length).toBe(2);
    const earlier = within(widgets[0] as HTMLElement).getByRole("button", { name: "Course details" });
    const later = within(widgets[1] as HTMLElement).getByRole("button", { name: "Course details" });

    fireEvent.click(earlier);
    expect(shellRef.current?.workspaceView?.state.code).toBe("CPSC 110");

    later?.focus();
    fireEvent.click(later);
    expect(shellRef.current?.workspaceView?.state.code).toBe("CPSC 320");
    expect(document.activeElement).toBe(later);
  });
});

describe("ChatPanel focus ownership", () => {
  it("focuses a ready composer when the page has no focused control", async () => {
    const { getByRole } = renderPanel();
    const composer = getByRole("textbox", { name: "Message the assistant" });
    await waitFor(() => expect(document.activeElement).toBe(composer));
  });

  it("preserves restored sidebar focus when a new conversation mounts", async () => {
    const { getByRole } = render(<button type="button">New conversation</button>);
    const target = getByRole("button", { name: "New conversation" });
    target.focus();
    const panel = renderPanel();
    const composer = panel.getByRole("textbox", { name: "Message the assistant" }) as HTMLTextAreaElement;
    await waitFor(() => expect(composer.disabled).toBe(false));
    expect(document.activeElement).toBe(target);
  });

  it("preserves focus moved during history loading", async () => {
    const history = Promise.withResolvers<ChatMessage[]>();
    api.getSession.mockReturnValue(history.promise);
    const { getByRole } = render(<button type="button">Conversation actions</button>);
    const target = getByRole("button", { name: "Conversation actions" });
    const panel = renderPanel("held-history");
    target.focus();
    await act(async () => history.resolve([]));
    expect((panel.getByRole("textbox", { name: "Message the assistant" }) as HTMLTextAreaElement).disabled).toBe(false);
    expect(document.activeElement).toBe(target);
  });

  it.each(["sidebar", "page"])("finishes a response with focus owned by the %s", async (owner) => {
    const response = Promise.withResolvers<ChatResult>();
    api.chat.mockReturnValue(response.promise);
    const { getByRole } = render(<button type="button">Conversation actions</button>);
    const target = getByRole("button", { name: "Conversation actions" });
    const panel = renderPanel();
    await send("Hello");
    const composer = panel.getByRole("textbox", { name: "Message the assistant" }) as HTMLTextAreaElement;
    if (owner === "sidebar") target.focus();
    else composer.blur();
    await act(async () => response.resolve({ message: "Illustrative response", tool_calls: [] }));
    expect(composer.disabled).toBe(false);
    expect(document.activeElement).toBe(owner === "sidebar" ? target : composer);
  });

  it("focuses the composer for an explicit new-conversation action", async () => {
    const { getByRole } = render(<button type="button">New conversation</button>);
    const target = getByRole("button", { name: "New conversation" });
    const panel = renderPanel();
    target.focus();
    act(() => shellRef.current?.startNewChat());
    expect(document.activeElement).toBe(panel.getByRole("textbox", { name: "Message the assistant" }));
  });
});

describe("ChatPanel reset lifecycle", () => {
  it("loads saved history after a previous new-conversation request", async () => {
    const view = renderPanel();
    act(() => shellRef.current?.startNewChat());
    api.getSession.mockResolvedValue([
      { role: "user", content: "Saved question" },
      { role: "assistant", content: "Saved response" },
    ]);
    view.rerender(
      <AudioProvider>
        <ChatShellProvider>
          <ChatPanel key="restored" sessionId="saved-after-new" />
          <Capture />
        </ChatShellProvider>
      </AudioProvider>,
    );
    await waitFor(() => expect(api.getSession).toHaveBeenCalledWith("saved-after-new"));
    expect((await view.findByRole("log", { name: "Conversation" })).textContent).toContain("Saved question");
  });

  it("keeps the composer mounted and clears its submitted draft on first send", async () => {
    streamResponse([]);
    const view = renderPanel();
    const composer = view.getByRole("textbox", { name: "Message the assistant" });
    await send("Submitted draft");
    const current = view.getByRole("textbox", { name: "Message the assistant" }) as HTMLTextAreaElement;
    expect.soft(current).toBe(composer);
    expect.soft(current.value).toBe("");
    expect.soft(localStorage.getItem("reodite.chat-draft")).toBeNull();
  });

  it("handles repeated new-conversation requests in the mounted panel", async () => {
    streamResponse([]);
    const view = renderPanel();
    await send("First conversation");
    act(() => shellRef.current?.startNewChat());
    expect(view.queryByRole("log", { name: "Conversation" })).toBeNull();
    await send("Second conversation");
    act(() => shellRef.current?.startNewChat());
    expect(view.queryByRole("log", { name: "Conversation" })).toBeNull();
    expect(api.chat).toHaveBeenCalledTimes(2);
    expect(api.chat.mock.calls.map(([id]) => id)).toEqual([null, null]);
  });

  it("uses the ID returned by the server for a new chat", async () => {
    streamResponse([]);
    const replaceState = vi.spyOn(window.history, "replaceState");
    renderPanel();

    await send("First question");

    expect(api.chat.mock.calls[0][0]).toBeNull();
    expect(replaceState).toHaveBeenCalledWith(null, "", "/app/chat/server-session-1");
    await send("Follow-up question");
    expect(api.chat.mock.calls[1][0]).toBe("server-session-1");
  });
});

describe("ChatPanel sound lifecycle", () => {
  it.each(["button", "keyboard", "suggestion"])("plays only the send cue for an accepted %s submission", (method) => {
    const play = vi.spyOn(siteAudio, "play").mockImplementation(() => {});
    api.chat.mockReturnValue(new Promise(() => {}));
    const view = renderPanel();
    const composer = view.getByRole("textbox", { name: "Message the assistant" });
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(play).not.toHaveBeenCalled();
    fireEvent.change(composer, { target: { value: "Find a study space" } });
    if (method === "keyboard") fireEvent.keyDown(composer, { key: "Enter" });
    else if (method === "suggestion")
      fireEvent.click(view.getByRole("navigation", { name: "Suggested questions" }).querySelector("button")!);
    else fireEvent.click(view.getByRole("button", { name: "Send message" }));
    expect(api.chat).toHaveBeenCalledOnce();
    expect(play).toHaveBeenCalledExactlyOnceWith("send");
  });

  it("tracks live thinking and tools, quiets text streaming, and notifies once on completion", async () => {
    const play = vi.spyOn(siteAudio, "play").mockImplementation(() => {});
    const response = Promise.withResolvers<ChatResult>();
    api.chat.mockReturnValue(response.promise);
    renderPanel();
    expect(play).not.toHaveBeenCalled();
    await send("Look up a course");
    expect(play).toHaveBeenLastCalledWith("send");
    const callbacks = api.chat.mock.calls[0][2] as ChatCallbacks;
    act(() => callbacks.onToolStart?.("internal_query", {}));
    expect(play).toHaveBeenLastCalledWith("working");
    act(() => callbacks.onToolEnd?.("internal_query", {}));
    expect(play).toHaveBeenLastCalledWith("toolComplete");
    act(() => callbacks.onToolStart?.("internal_query", {}));
    act(() => callbacks.onToolEnd?.("internal_query", { status: "error", message: "No match" }));
    expect(play).toHaveBeenLastCalledWith("toolFailure");
    expect(play).not.toHaveBeenCalledWith("failure");
    act(() => callbacks.onDelta?.("An answer"));
    expect(play).toHaveBeenLastCalledWith("responding");
    await act(async () => response.resolve({ message: "An answer", tool_calls: [] }));
    expect(play.mock.calls.filter(([cue]) => cue === "complete")).toHaveLength(1);
    expect(play).not.toHaveBeenCalledWith("failure");
  });

  it("notifies on a failed request and on a successful retry", async () => {
    const play = vi.spyOn(siteAudio, "play").mockImplementation(() => {});
    api.chat.mockRejectedValueOnce(new Error("offline"));
    const view = renderPanel();
    await send("Look up a course");
    expect(play.mock.calls.filter(([cue]) => cue === "failure")).toHaveLength(1);
    api.chat.mockResolvedValueOnce({ message: "Retried answer", tool_calls: [] });
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(play).toHaveBeenCalledWith("complete"));
    expect(play.mock.calls.filter(([cue]) => cue === "complete")).toHaveLength(1);
    expect(play.mock.calls.filter(([cue]) => cue === "send")).toHaveLength(2);
    expect(play).not.toHaveBeenCalledWith("interaction");
  });

  it.each(["stop", "reset", "unmount"])("cancels audio without a terminal notification on %s", async (action) => {
    const play = vi.spyOn(siteAudio, "play").mockImplementation(() => {});
    let signal!: AbortSignal;
    api.chat.mockImplementation((_id, _messages, _callbacks, abortSignal: AbortSignal) => {
      signal = abortSignal;
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")), { once: true });
      });
    });
    const view = renderPanel();
    await send("Look up a course");
    await act(async () => {
      if (action === "stop") fireEvent.click(view.getByRole("button", { name: "Stop generating" }));
      if (action === "reset") shellRef.current?.startNewChat();
      if (action === "unmount") view.unmount();
    });
    expect(signal.aborted).toBe(true);
    expect(play).not.toHaveBeenCalledWith("complete");
    expect(play).not.toHaveBeenCalledWith("failure");
  });

  it("loads saved replies without replaying notifications", async () => {
    const play = vi.spyOn(siteAudio, "play").mockImplementation(() => {});
    api.getSession.mockResolvedValue([{ role: "assistant", content: "Saved reply" }]);
    const view = renderPanel("saved-audio");
    await view.findByText("Saved reply");
    expect(play).not.toHaveBeenCalled();
  });
});

describe("Plan change cards in the conversation", () => {
  const planCall: ToolCall = {
    name: "edit_plan",
    input: {},
    result: {
      status: "waiting_for_allow",
      changes: [],
      edits: [{ action: "add", course: "CPSC 210", year: 1, term: "w1" }],
    },
  };

  function signInStudent() {
    auth.current = {
      status: "signedIn",
      user: { userId: "student-1", username: "student" },
      isGuest: false,
      getUserId: async () => "student-1",
    };
    // The auth boundary claims the planner for the account that signs in.
    usePlanner.setState({ ownerId: "student-1" });
  }

  it("sends the student's choice in the conversation the card belongs to", async () => {
    signInStudent();
    streamResponse([planCall]);
    const view = renderPanel();
    await send("Add CPSC 210");
    fireEvent.click(await view.findByRole("button", { name: /^Allow/ }));
    await waitFor(() => expect(api.chat).toHaveBeenCalledTimes(2));
    const conversation = api.chat.mock.calls[1][1] as ChatMessage[];
    expect(api.chat.mock.calls[1][0]).toBe("server-session-1");
    expect(conversation.at(-1)).toEqual({ role: "user", content: "I allowed the plan changes." });
  });

  it("drops the reply when a new chat started while the plan saved", async () => {
    signInStudent();
    streamResponse([planCall]);
    let finish!: () => void;
    api.savePlan.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    const view = renderPanel();
    await send("Add CPSC 210");
    fireEvent.click(await view.findByRole("button", { name: /^Allow/ }));
    await waitFor(() => expect(api.savePlan).toHaveBeenCalled());
    act(() => shellRef.current?.startNewChat());
    await act(async () => finish());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(api.chat).toHaveBeenCalledTimes(1);
    expect(view.queryByRole("log", { name: "Conversation" })).toBeNull();
  });

  it("lets only the newest unanswered proposal be pressed after a reload", async () => {
    signInStudent();
    // The saved plan has CPSC 210 but not MATH 100 or ENGL 110.
    api.getPlan.mockImplementation(async () => ({
      plan: {
        years: [
          {
            id: "y1",
            label: "Year 1",
            terms: [{ season: "w1", kind: "study", blocks: [{ id: "a", code: "CPSC 210" }] }],
          },
        ],
      },
    }));
    const mathCall: ToolCall = {
      ...planCall,
      result: {
        status: "waiting_for_allow",
        changes: [],
        edits: [{ action: "add", course: "MATH 100", year: 1, term: "w1" }],
      },
    };
    const englCall: ToolCall = {
      ...planCall,
      result: {
        status: "waiting_for_allow",
        changes: [],
        edits: [{ action: "add", course: "ENGL 110", year: 1, term: "w1" }],
      },
    };
    api.getSession.mockResolvedValue([
      { role: "user", content: "Add CPSC 210" },
      activityMsg("", [planCall]),
      { role: "user", content: "I allowed the plan changes." },
      { role: "assistant", content: "Done." },
      { role: "user", content: "And MATH 100?" },
      // The student typed the allow reply without pressing anything: the plan decides.
      activityMsg("", [mathCall]),
      { role: "user", content: "I allowed the plan changes." },
      activityMsg("", [englCall]),
    ]);
    const view = renderPanel("saved-plan-session");
    await view.findByText("These changes are in your plan");
    expect(view.getAllByText("These changes are in your plan")).toHaveLength(1);
    expect(view.queryByText("Plan updated")).toBeNull();
    expect(view.getByText("Plan changes proposed")).toBeTruthy();
    expect(view.getAllByRole("button", { name: /^Allow/ })).toHaveLength(1);
    expect(view.getAllByRole("button", { name: "Don't allow" })).toHaveLength(1);
  });

  it("doesn't let the newest proposal be pressed after a reload when the plan already has it", async () => {
    signInStudent();
    // The changes were saved, but the reply never reached the conversation.
    api.getPlan.mockImplementation(async () => ({
      plan: {
        years: [
          {
            id: "y1",
            label: "Year 1",
            terms: [{ season: "w1", kind: "study", blocks: [{ id: "a", code: "CPSC 210" }] }],
          },
        ],
      },
    }));
    api.getSession.mockResolvedValue([{ role: "user", content: "Add CPSC 210" }, activityMsg("", [planCall])]);
    const view = renderPanel("unanswered-session");
    expect(await view.findByText("These changes are in your plan")).toBeTruthy();
    expect(view.queryByRole("button", { name: /^Allow/ })).toBeNull();
    expect(view.queryByRole("button", { name: "Don't allow" })).toBeNull();
  });

  it("remembers a decline when the conversation loads again", async () => {
    signInStudent();
    streamResponse([]);
    const history = [{ role: "user" as const, content: "Add CPSC 210" }, activityMsg("", [planCall])];
    api.getSession.mockResolvedValue(history);
    const first = renderPanel("declined-session");
    fireEvent.click(await first.findByRole("button", { name: "Don't allow" }));
    await waitFor(() => expect(api.chat).toHaveBeenCalledTimes(1));
    first.unmount();
    // Loaded again (message ids differ), and the decline never reached the saved history.
    const view = renderPanel("declined-session");
    expect(await view.findByText("Changes declined")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Don't allow" })).toBeNull();
    view.unmount();
    // The same proposal in another conversation is a card of its own.
    const other = renderPanel("other-session");
    expect(await other.findByRole("button", { name: "Don't allow" })).toBeTruthy();
  });

  it("tells apart repeated proposals of the same changes in one conversation", async () => {
    signInStudent();
    streamResponse([]);
    const history = [
      { role: "user" as const, content: "Add CPSC 210" },
      activityMsg("", [planCall]),
      { role: "user" as const, content: "Actually, ask me again" },
      activityMsg("", [planCall]),
    ];
    api.getSession.mockResolvedValue(history);
    const first = renderPanel("repeat-session");
    fireEvent.click(await first.findByRole("button", { name: "Don't allow" }));
    await waitFor(() => expect(api.chat).toHaveBeenCalledTimes(1));
    first.unmount();
    api.getSession.mockResolvedValue([...history, { role: "user", content: "I didn't allow the plan changes." }]);
    const view = renderPanel("repeat-session");
    expect(await view.findByText("Changes declined")).toBeTruthy();
    // The earlier card was never pressed and the plan doesn't have its changes.
    expect(view.getByText("Plan changes proposed")).toBeTruthy();
  });

  it("names the changes a card answers when its message holds several cards", async () => {
    signInStudent();
    const mathCall: ToolCall = {
      ...planCall,
      result: { status: "waiting_for_allow", changes: [], edits: [{ action: "remove", course: "MATH 100" }] },
    };
    streamResponse([planCall, mathCall]);
    const view = renderPanel();
    await send("Change my plan");
    streamResponse([]);
    fireEvent.click((await view.findAllByRole("button", { name: "Don't allow" }))[1]);
    await waitFor(() => expect(api.chat).toHaveBeenCalledTimes(2));
    const conversation = api.chat.mock.calls[1][1] as ChatMessage[];
    expect(conversation.at(-1)).toEqual({ role: "user", content: "I didn't allow the plan changes: Remove MATH 100." });
    // The other card is settled by the reply, without claiming an outcome it never had.
    expect(await view.findByText("Changes declined")).toBeTruthy();
    expect(view.getByText("Plan changes proposed")).toBeTruthy();
    expect(view.queryByRole("button", { name: /^Allow/ })).toBeNull();
  });
});
