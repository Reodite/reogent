// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { usePlanner } from "../degree-planner/planner-store";
import {
  ChatAnswerContext,
  ChatPlanCardIdsContext,
  ChatPlanCardsContext,
  ChatReplyContext,
} from "./chat-reply-context";
import { ALLOWED_REPLY, DECLINED_REPLY, DISCARDED_NOTE, PlanEditCard } from "./plan-edit-card";

const api = vi.hoisted(() => ({ getPlan: vi.fn(), savePlan: vi.fn() }));
// Whether the planner holds the server plan of this sign-in, and who is signed in now.
const session = vi.hoisted(() => ({ hydrated: true, currentUser: "u1" as string | null, userId: "u1" }));
vi.mock("@/src/components/providers", () => ({ useApi: () => api }));
vi.mock("@/src/components/auth/app-auth", () => ({
  useAppAuth: () => ({
    user: { userId: session.userId, username: "max" },
    isGuest: false,
    getUserId: async () => session.currentUser,
  }),
}));
vi.mock("@/src/components/degree-planner/use-plan-sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../degree-planner/use-plan-sync")>()),
  isPlanHydrated: () => session.hydrated,
}));

function plannerCodes() {
  return usePlanner.getState().years.flatMap((y) => y.terms.flatMap((t) => t.blocks.map((b) => b.code)));
}

const saved = {
  schemaVersion: 2,
  years: [
    { id: "y1", label: "Year 1", terms: [{ season: "w1", kind: "study", blocks: [{ id: "a", code: "CPSC 110" }] }] },
  ],
  faculty: null,
  major: null,
  minor: null,
};
const call = {
  name: "edit_plan",
  input: {},
  result: {
    status: "waiting_for_allow",
    changes: [],
    edits: [{ action: "add", course: "CPSC 210", year: 2, term: "w1" }],
  },
};

const DECISIONS_KEY = "reodite.planEditDecisions";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  session.hydrated = true;
  session.currentUser = "u1";
  session.userId = "u1";
  localStorage.removeItem(DECISIONS_KEY);
});

it("saves the plan only after the student presses Allow", async () => {
  api.getPlan.mockResolvedValue({ plan: saved });
  api.savePlan.mockResolvedValue(undefined);
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  render(<PlanEditCard call={call} />);
  expect(screen.getByText("Add CPSC 210 to Year 2, Winter Term 1")).toBeTruthy();
  expect(api.savePlan).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: /Allow/ }));
  await waitFor(() => expect(screen.getByText("Plan updated")).toBeTruthy());
  const plan = api.savePlan.mock.calls[0][0];
  expect(plan.years[1].terms[0].blocks.map((b: { code: string }) => b.code)).toEqual(["CPSC 210"]);
  expect(plan.years[0].terms[0].blocks[0].code).toBe("CPSC 110");
  expect(usePlanner.getState().years[1].terms[0].blocks[0].code).toBe("CPSC 210");
});

it("changes nothing when the student declines", () => {
  usePlanner.setState({ ownerId: "u1", years: saved.years as never });
  render(<PlanEditCard call={call} />);
  fireEvent.click(screen.getByRole("button", { name: "Don't allow" }));
  expect(screen.getByText("Changes declined")).toBeTruthy();
  expect(api.getPlan).not.toHaveBeenCalled();
  expect(api.savePlan).not.toHaveBeenCalled();
});

it("doesn't save again when the saved plan already has the changes", async () => {
  const withChange = {
    ...saved,
    years: [
      ...saved.years,
      { id: "y2", label: "Year 2", terms: [{ season: "w1", kind: "study", blocks: [{ id: "b", code: "CPSC 210" }] }] },
    ],
  };
  api.getPlan.mockResolvedValue({ plan: withChange });
  usePlanner.setState({ ownerId: "u1", years: [] as never });
  render(<PlanEditCard call={call} />);
  expect(screen.getByText("Change your degree plan?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Allow/ }));
  await waitFor(() => expect(screen.getByText("Plan updated")).toBeTruthy());
  expect(api.savePlan).not.toHaveBeenCalled();
});

it("asks before removing a course even when a local planner not loaded from the server is empty", async () => {
  // The saved plan has CPSC 110; the planner's cached copy, not yet loaded for this sign-in, doesn't.
  session.hydrated = false;
  api.getPlan.mockResolvedValue({ plan: saved });
  usePlanner.setState({ ownerId: "u1", years: [] as never });
  render(
    <PlanEditCard call={{ ...call, result: { ...call.result, edits: [{ action: "remove", course: "CPSC 110" }] } }} />,
  );
  await waitFor(() => expect(api.getPlan).toHaveBeenCalled());
  await act(async () => {});
  expect(screen.getByText("Change your degree plan?")).toBeTruthy();
  expect(screen.getByRole("button", { name: /Allow/ })).toBeTruthy();
});

it("keeps a planner change that is still waiting for its save", async () => {
  // The server still has only CPSC 110; the student just added MATH 100 in the planner.
  api.getPlan.mockResolvedValue({ plan: saved });
  api.savePlan.mockResolvedValue(undefined);
  const local = structuredClone(saved.years);
  local[0].terms[0].blocks.push({ id: "m", code: "MATH 100" });
  usePlanner.setState({ ownerId: "u1", years: local as never });
  render(<PlanEditCard call={call} />);
  fireEvent.click(screen.getByRole("button", { name: /Allow/ }));
  await waitFor(() => expect(screen.getByText("Plan updated")).toBeTruthy());
  const plan = api.savePlan.mock.calls[0][0];
  expect(plan.years[0].terms[0].blocks.map((b: { code: string }) => b.code)).toEqual(["CPSC 110", "MATH 100"]);
  expect(plan.years[1].terms[0].blocks.map((b: { code: string }) => b.code)).toEqual(["CPSC 210"]);
  const codes = usePlanner.getState().years.flatMap((y) => y.terms.flatMap((t) => t.blocks.map((b) => b.code)));
  expect(codes).toEqual(["CPSC 110", "MATH 100", "CPSC 210"]);
});

it("edits the saved plan, not another account's planner", async () => {
  api.getPlan.mockResolvedValue({ plan: saved });
  api.savePlan.mockResolvedValue(undefined);
  const other = [
    { id: "o", label: "Year 1", terms: [{ season: "w1", kind: "study", blocks: [{ id: "x", code: "ENGL 110" }] }] },
  ];
  usePlanner.setState({ ownerId: "someone-else", years: other as never });
  render(<PlanEditCard call={call} />);
  fireEvent.click(screen.getByRole("button", { name: /Allow/ }));
  await waitFor(() => expect(screen.getByText("Plan updated")).toBeTruthy());
  const plan = api.savePlan.mock.calls[0][0];
  const codes = plan.years.flatMap((y: { terms: { blocks: { code: string }[] }[] }) =>
    y.terms.flatMap((t) => t.blocks.map((b) => b.code)),
  );
  expect(codes).toEqual(["CPSC 110", "CPSC 210"]);
  expect(usePlanner.getState().years).toBe(other);
});

it("starts from an empty plan when nothing is saved and the planner isn't the student's", async () => {
  api.getPlan.mockResolvedValue({ plan: null });
  api.savePlan.mockResolvedValue(undefined);
  usePlanner.setState({ ownerId: null, years: saved.years as never });
  render(<PlanEditCard call={call} />);
  fireEvent.click(screen.getByRole("button", { name: /Allow/ }));
  await waitFor(() => expect(screen.getByText("Plan updated")).toBeTruthy());
  const plan = api.savePlan.mock.calls[0][0];
  const codes = plan.years.flatMap((y: { terms: { blocks: { code: string }[] }[] }) =>
    y.terms.flatMap((t) => t.blocks.map((b) => b.code)),
  );
  expect(codes).toEqual(["CPSC 210"]);
});

it("tells the assistant what the student chose so it carries on", async () => {
  api.getPlan.mockResolvedValue({ plan: saved });
  api.savePlan.mockResolvedValue(undefined);
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  const reply = vi.fn();
  render(
    <ChatReplyContext.Provider value={reply}>
      <PlanEditCard call={call} />
      <PlanEditCard call={call} />
    </ChatReplyContext.Provider>,
  );
  fireEvent.click(screen.getAllByRole("button", { name: "Don't allow" })[1]);
  expect(reply).toHaveBeenLastCalledWith(DECLINED_REPLY);
  fireEvent.click(screen.getByRole("button", { name: /^Allow/ }));
  await waitFor(() => expect(reply).toHaveBeenLastCalledWith(ALLOWED_REPLY));
});

it("drops planner edits made while the allowed plan saves", async () => {
  api.getPlan.mockResolvedValue({ plan: saved });
  let finish!: () => void;
  api.savePlan.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  render(<PlanEditCard call={call} />);
  fireEvent.click(screen.getByRole("button", { name: /Allow/ }));
  await waitFor(() => expect(api.savePlan).toHaveBeenCalled());
  usePlanner.setState({ years: [] as never });
  finish();
  await waitFor(() => expect(screen.getByText("Plan updated")).toBeTruthy());
  const codes = usePlanner.getState().years.flatMap((y) => y.terms.flatMap((t) => t.blocks.map((b) => b.code)));
  expect(codes).toEqual(["CPSC 110", "CPSC 210"]);
  // The student is told their planner edit didn't survive.
  expect(screen.getByText(DISCARDED_NOTE)).toBeTruthy();
});

it("says nothing about discarded edits when the planner wasn't touched while saving", async () => {
  api.getPlan.mockResolvedValue({ plan: saved });
  api.savePlan.mockResolvedValue(undefined);
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  render(<PlanEditCard call={call} />);
  fireEvent.click(screen.getByRole("button", { name: /Allow/ }));
  await waitFor(() => expect(screen.getByText("Plan updated")).toBeTruthy());
  expect(screen.queryByText(DISCARDED_NOTE)).toBeNull();
});

it("builds each of two overlapping Allow presses on the plan the other saved", async () => {
  let server: unknown = saved;
  const finishes: (() => void)[] = [];
  api.getPlan.mockImplementation(async () => ({ plan: server }));
  api.savePlan.mockImplementation(
    (plan: unknown) =>
      new Promise<void>((resolve) =>
        finishes.push(() => {
          server = plan;
          resolve();
        }),
      ),
  );
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  const second = {
    ...call,
    result: { ...call.result, edits: [{ action: "add", course: "MATH 100", year: 1, term: "w1" }] },
  };
  render(
    <>
      <PlanEditCard call={call} />
      <PlanEditCard call={second} />
    </>,
  );
  const [first, other] = screen.getAllByRole("button", { name: /^Allow/ });
  fireEvent.click(first);
  fireEvent.click(other);
  await waitFor(() => expect(api.savePlan).toHaveBeenCalledTimes(1));
  finishes[0]();
  await waitFor(() => expect(api.savePlan).toHaveBeenCalledTimes(2));
  finishes[1]();
  await waitFor(() => expect(screen.getAllByText("Plan updated")).toHaveLength(2));
  expect(plannerCodes()).toEqual(["CPSC 110", "MATH 100", "CPSC 210"]);
  const last = api.savePlan.mock.calls[1][0];
  expect(
    last.years.flatMap((y: { terms: { blocks: { code: string }[] }[] }) =>
      y.terms.flatMap((t) => t.blocks.map((b) => b.code)),
    ),
  ).toEqual(["CPSC 110", "MATH 100", "CPSC 210"]);
});

it("builds on the saved plan, not a cached planner the server hasn't loaded into this sign-in", async () => {
  session.hydrated = false;
  api.getPlan.mockResolvedValue({ plan: saved });
  api.savePlan.mockResolvedValue(undefined);
  const stale = [
    { id: "s", label: "Year 1", terms: [{ season: "w1", kind: "study", blocks: [{ id: "x", code: "STALE 100" }] }] },
  ];
  usePlanner.setState({ ownerId: "u1", years: stale as never });
  render(<PlanEditCard call={call} />);
  fireEvent.click(screen.getByRole("button", { name: /Allow/ }));
  await waitFor(() => expect(screen.getByText("Plan updated")).toBeTruthy());
  expect(JSON.stringify(api.savePlan.mock.calls[0][0])).not.toContain("STALE");
  expect(plannerCodes()).toEqual(["CPSC 110", "CPSC 210"]);
});

it("puts a saved plan that already has the changes in a planner that lacks them", async () => {
  session.hydrated = false;
  const withChange = {
    ...saved,
    years: [
      ...saved.years,
      { id: "y2", label: "Year 2", terms: [{ season: "w1", kind: "study", blocks: [{ id: "b", code: "CPSC 210" }] }] },
    ],
  };
  api.getPlan.mockResolvedValue({ plan: withChange });
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  render(<PlanEditCard call={call} />);
  fireEvent.click(screen.getByRole("button", { name: /Allow/ }));
  await waitFor(() => expect(screen.getByText("Plan updated")).toBeTruthy());
  expect(api.savePlan).not.toHaveBeenCalled();
  expect(plannerCodes()).toEqual(["CPSC 110", "CPSC 210"]);
});

it("treats a plan with the end result of several edits to one course as already changed", async () => {
  const twice = {
    ...call,
    result: {
      ...call.result,
      edits: [
        { action: "add", course: "CPSC 210", year: 1, term: "w1" },
        { action: "move", course: "CPSC 210", year: 2, term: "w1" },
      ],
    },
  };
  let server: unknown = saved;
  api.getPlan.mockImplementation(async () => ({ plan: server }));
  api.savePlan.mockImplementation(async (plan: unknown) => {
    server = plan;
  });
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  render(
    <>
      <PlanEditCard call={twice} />
      <PlanEditCard call={twice} />
    </>,
  );
  fireEvent.click(screen.getAllByRole("button", { name: /^Allow/ })[0]);
  await waitFor(() => expect(screen.getByText("Plan updated")).toBeTruthy());
  // The other card's changes are now in the plan, so it can't be pressed and saves nothing.
  expect(screen.getByText("These changes are in your plan")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.savePlan).toHaveBeenCalledTimes(1);
  expect(plannerCodes()).toEqual(["CPSC 110", "CPSC 210"]);
});

it("saves nothing when another account signed in while the plan loaded", async () => {
  api.getPlan.mockImplementation(async () => {
    session.currentUser = "u2";
    return { plan: saved };
  });
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  const reply = vi.fn();
  render(
    <ChatReplyContext.Provider value={reply}>
      <PlanEditCard call={call} />
    </ChatReplyContext.Provider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /Allow/ }));
  await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  expect(api.savePlan).not.toHaveBeenCalled();
  expect(reply).not.toHaveBeenCalled();
  expect(plannerCodes()).toEqual(["CPSC 110"]);
});

it.each([ALLOWED_REPLY, DECLINED_REPLY, "What about MATH 100?", ""])(
  "settles a card answered with %j without claiming an outcome the plan doesn't show",
  (answer) => {
    usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
    render(
      <ChatAnswerContext.Provider value={answer}>
        <PlanEditCard call={call} />
      </ChatAnswerContext.Provider>,
    );
    expect(screen.getByText("Plan changes proposed")).toBeTruthy();
    expect(screen.queryByText("Plan updated")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(api.savePlan).not.toHaveBeenCalled();
  },
);

it("says an answered card's changes are in the plan when the student's plan has them", () => {
  const withChange = [
    ...structuredClone(saved.years),
    { id: "y2", label: "Year 2", terms: [{ season: "w1", kind: "study", blocks: [{ id: "b", code: "CPSC 210" }] }] },
  ];
  usePlanner.setState({ ownerId: "u1", years: withChange as never });
  render(
    <ChatAnswerContext.Provider value="Thanks">
      <PlanEditCard call={call} />
    </ChatAnswerContext.Provider>,
  );
  // Inferred from the plan, not from a press: it doesn't claim the card updated it.
  expect(screen.getByText("These changes are in your plan")).toBeTruthy();
  expect(screen.queryByText("Plan updated")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});

it("checks the saved plan when the planner doesn't hold it", async () => {
  session.hydrated = false;
  api.getPlan.mockResolvedValue({
    plan: {
      ...saved,
      years: [
        ...saved.years,
        {
          id: "y2",
          label: "Year 2",
          terms: [{ season: "w1", kind: "study", blocks: [{ id: "b", code: "CPSC 210" }] }],
        },
      ],
    },
  });
  usePlanner.setState({ ownerId: "u1", years: [] as never });
  render(
    <ChatAnswerContext.Provider value={ALLOWED_REPLY}>
      <PlanEditCard call={call} />
    </ChatAnswerContext.Provider>,
  );
  expect(await screen.findByText("These changes are in your plan")).toBeTruthy();
});

it("keeps each card's answer apart when one message holds two", async () => {
  api.getPlan.mockResolvedValue({ plan: saved });
  api.savePlan.mockResolvedValue(undefined);
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  const second = {
    ...call,
    result: { ...call.result, edits: [{ action: "add", course: "MATH 100", year: 1, term: "w1" }] },
  };
  const sent: string[] = [];
  // Like the chat: the reply becomes the message's answer, shared by both of its cards.
  function Message() {
    const [answer, setAnswer] = useState<string | null>(null);
    const reply = (text: string) => {
      sent.push(text);
      setAnswer(text);
    };
    return (
      <ChatReplyContext.Provider value={reply}>
        <ChatPlanCardsContext.Provider value={2}>
          <ChatAnswerContext.Provider value={answer}>
            <PlanEditCard call={call} callKey="two:tc-0" />
            <PlanEditCard call={second} callKey="two:tc-1" />
          </ChatAnswerContext.Provider>
        </ChatPlanCardsContext.Provider>
      </ChatReplyContext.Provider>
    );
  }
  render(<Message />);
  fireEvent.click(screen.getAllByRole("button", { name: /^Allow/ })[0]);
  await waitFor(() => expect(screen.getByText("Plan updated")).toBeTruthy());
  expect(sent).toEqual(["I allowed the plan changes: Add CPSC 210 to Year 2, Winter Term 1."]);
  // The second card never saved, so it doesn't claim to have.
  expect(screen.getAllByText("Plan updated")).toHaveLength(1);
  expect(screen.getByText("Plan changes proposed")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  expect(api.savePlan).toHaveBeenCalledTimes(1);
  expect(plannerCodes()).toEqual(["CPSC 110", "CPSC 210"]);
});

it("remembers what its own press did when the card mounts again", () => {
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  render(<PlanEditCard call={call} callKey="again:tc-0" />);
  fireEvent.click(screen.getByRole("button", { name: "Don't allow" }));
  cleanup();
  render(
    <ChatAnswerContext.Provider value={DECLINED_REPLY}>
      <PlanEditCard call={call} callKey="again:tc-0" />
    </ChatAnswerContext.Provider>,
  );
  expect(screen.getByText("Changes declined")).toBeTruthy();
});

it("shows and applies at most ten changes", async () => {
  api.getPlan.mockResolvedValue({ plan: { ...saved, years: [] } });
  api.savePlan.mockResolvedValue(undefined);
  usePlanner.setState({ ownerId: "u1", years: [] as never });
  const edits = Array.from({ length: 12 }, (_, i) => ({
    action: "add",
    course: `CPSC ${300 + i}`,
    year: 3,
    term: "w1",
  }));
  render(<PlanEditCard call={{ ...call, result: { ...call.result, edits } }} />);
  expect(screen.getAllByRole("listitem")).toHaveLength(10);
  fireEvent.click(screen.getByRole("button", { name: /Allow/ }));
  await waitFor(() => expect(screen.getByText("Plan updated")).toBeTruthy());
  expect(plannerCodes()).toHaveLength(10);
  expect(plannerCodes()).not.toContain("CPSC 310");
});

const withChangeYears = () => [
  ...structuredClone(saved.years),
  { id: "y2", label: "Year 2", terms: [{ season: "w1", kind: "study", blocks: [{ id: "b", code: "CPSC 210" }] }] },
];

/** A card the chat names across reloads, as ChatPanel does. */
function NamedCard({ id, answer = null }: { id: string; answer?: string | null }) {
  return (
    <ChatPlanCardIdsContext.Provider value={new Map([["m1:tc-0", id]])}>
      <ChatAnswerContext.Provider value={answer}>
        <PlanEditCard call={call} callKey="m1:tc-0" />
      </ChatAnswerContext.Provider>
    </ChatPlanCardIdsContext.Provider>
  );
}

/** Loads the card's modules again, as a page reload does: nothing kept in memory survives. */
async function reload() {
  cleanup();
  vi.resetModules();
  const card = await import("./plan-edit-card");
  const context = await import("./chat-reply-context");
  const planner = await import("../degree-planner/planner-store");
  function Card({ id, answer = null }: { id: string; answer?: string | null }) {
    return (
      <context.ChatPlanCardIdsContext.Provider value={new Map([["m9:tc-0", id]])}>
        <context.ChatAnswerContext.Provider value={answer}>
          <card.PlanEditCard call={call} callKey="m9:tc-0" />
        </context.ChatAnswerContext.Provider>
      </context.ChatPlanCardIdsContext.Provider>
    );
  }
  return { Card, usePlanner: planner.usePlanner };
}

function storedDecisions(): { account: string; card: string }[] {
  return JSON.parse(localStorage.getItem(DECISIONS_KEY) ?? "[]");
}

it("still shows a decline after a reload, whether or not a message follows the card", async () => {
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  render(<NamedCard id="s1:abc:0" />);
  fireEvent.click(screen.getByRole("button", { name: "Don't allow" }));

  const fresh = await reload();
  const view = render(<fresh.Card id="s1:abc:0" />);
  expect(screen.getByText("Changes declined")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  view.rerender(<fresh.Card id="s1:abc:0" answer={DECLINED_REPLY} />);
  expect(screen.getByText("Changes declined")).toBeTruthy();
  // Another card of the same conversation has no decision.
  view.unmount();
  render(<fresh.Card id="s1:abc:1" />);
  expect(screen.getByText("Change your degree plan?")).toBeTruthy();
});

it("still shows the discarded-edits note after a reload", async () => {
  api.getPlan.mockResolvedValue({ plan: saved });
  let finish!: () => void;
  api.savePlan.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  render(<NamedCard id="s1:discard:0" />);
  fireEvent.click(screen.getByRole("button", { name: /Allow/ }));
  await waitFor(() => expect(api.savePlan).toHaveBeenCalled());
  usePlanner.setState({ years: [] as never });
  finish();
  await waitFor(() => expect(screen.getByText(DISCARDED_NOTE)).toBeTruthy());

  const fresh = await reload();
  render(<fresh.Card id="s1:discard:0" answer={ALLOWED_REPLY} />);
  expect(screen.getByText("Plan updated")).toBeTruthy();
  expect(screen.getByText(DISCARDED_NOTE)).toBeTruthy();
});

it("doesn't let an unanswered card be pressed when the planner already has its changes", () => {
  usePlanner.setState({ ownerId: "u1", years: withChangeYears() as never });
  render(<NamedCard id="s1:applied:0" />);
  expect(screen.getByText("These changes are in your plan")).toBeTruthy();
  expect(screen.queryByText("Plan updated")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});

it("doesn't let an unanswered card be pressed when the saved plan already has its changes", async () => {
  session.hydrated = false;
  api.getPlan.mockResolvedValue({ plan: { ...saved, years: withChangeYears() } });
  usePlanner.setState({ ownerId: "u1", years: [] as never });
  render(<NamedCard id="s1:saved:0" />);
  expect(await screen.findByText("These changes are in your plan")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  expect(api.getPlan).toHaveBeenCalledTimes(1);
});

it("keeps a remembered decision over what the plan shows", async () => {
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  render(<NamedCard id="s1:kept:0" />);
  fireEvent.click(screen.getByRole("button", { name: "Don't allow" }));
  // The student later added the course by hand: the card still says what they chose.
  usePlanner.setState({ years: withChangeYears() as never });
  const fresh = await reload();
  render(<fresh.Card id="s1:kept:0" />);
  expect(screen.getByText("Changes declined")).toBeTruthy();
});

it("never shows one account's decisions to another", async () => {
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  render(<NamedCard id="s1:private:0" />);
  fireEvent.click(screen.getByRole("button", { name: "Don't allow" }));
  expect(storedDecisions()).toMatchObject([{ account: "u1", card: "s1:private:0" }]);
  cleanup();
  // Another account in this browser, before anything cleared the entry.
  session.userId = "u2";
  session.currentUser = "u2";
  render(<NamedCard id="s1:private:0" />);
  expect(screen.getByText("Change your degree plan?")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Don't allow" })).toBeTruthy();
});

it("forgets an account's decisions when the planner changes account or signs out", async () => {
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  render(<NamedCard id="s1:switch:0" />);
  fireEvent.click(screen.getByRole("button", { name: "Don't allow" }));
  expect(storedDecisions()).toHaveLength(1);
  // Switching accounts claims the planner for the new one, which drops the old one's entries.
  usePlanner.setState({ ownerId: "u2" });
  expect(localStorage.getItem(DECISIONS_KEY)).toBeNull();
  cleanup();

  session.userId = "u2";
  session.currentUser = "u2";
  render(<NamedCard id="s1:switch:1" />);
  fireEvent.click(screen.getByRole("button", { name: "Don't allow" }));
  expect(storedDecisions()).toMatchObject([{ account: "u2" }]);
  // Signing out clears the planner's owner, and every remembered decision with it.
  usePlanner.setState({ ownerId: null });
  expect(localStorage.getItem(DECISIONS_KEY)).toBeNull();
});

it("doesn't keep a decision that lands after the planner changed account", async () => {
  api.getPlan.mockResolvedValue({ plan: saved });
  let finish!: () => void;
  api.savePlan.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  render(<NamedCard id="s1:late:0" />);
  fireEvent.click(screen.getByRole("button", { name: /Allow/ }));
  await waitFor(() => expect(api.savePlan).toHaveBeenCalled());
  usePlanner.setState({ ownerId: "u2" });
  finish();
  await waitFor(() => expect(screen.getByText("Plan updated")).toBeTruthy());
  expect(localStorage.getItem(DECISIONS_KEY)).toBeNull();
});

it("keeps only the newest decisions", () => {
  const old = Array.from({ length: 200 }, (_, i) => ({
    account: "u1",
    card: `s0:old:${i}`,
    phase: "declined",
    discarded: false,
  }));
  localStorage.setItem(DECISIONS_KEY, JSON.stringify(old));
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  render(<NamedCard id="s1:newest:0" />);
  fireEvent.click(screen.getByRole("button", { name: "Don't allow" }));
  const stored = storedDecisions();
  expect(stored).toHaveLength(200);
  expect(stored[0].card).toBe("s0:old:1");
  expect(stored.at(-1)?.card).toBe("s1:newest:0");
});

it("ignores stored entries it can't read", () => {
  localStorage.setItem(DECISIONS_KEY, "not json");
  usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  render(<NamedCard id="s1:corrupt:0" />);
  fireEvent.click(screen.getByRole("button", { name: "Don't allow" }));
  expect(storedDecisions()).toMatchObject([{ account: "u1", card: "s1:corrupt:0", phase: "declined" }]);
});

it("remembers decisions for the tab when browser storage can't be used", async () => {
  const fresh = await reload();
  fresh.usePlanner.setState({ ownerId: "u1", years: structuredClone(saved.years) as never });
  const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("SecurityError");
  });
  const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });
  try {
    render(<fresh.Card id="s1:nostorage:0" />);
    fireEvent.click(screen.getByRole("button", { name: "Don't allow" }));
    expect(screen.getByText("Changes declined")).toBeTruthy();
    cleanup();
    render(<fresh.Card id="s1:nostorage:0" />);
    expect(screen.getByText("Changes declined")).toBeTruthy();
  } finally {
    getItem.mockRestore();
    setItem.mockRestore();
  }
});
