// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { usePlanner } from "../degree-planner/planner-store";
import { ChatAnswerContext, ChatPlanCardsContext, ChatReplyContext } from "./chat-reply-context";
import { ALLOWED_REPLY, DECLINED_REPLY, DISCARDED_NOTE, PlanEditCard } from "./plan-edit-card";

const api = vi.hoisted(() => ({ getPlan: vi.fn(), savePlan: vi.fn() }));
// Whether the planner holds the server plan of this sign-in, and who is signed in now.
const session = vi.hoisted(() => ({ hydrated: true, currentUser: "u1" as string | null }));
vi.mock("@/src/components/providers", () => ({ useApi: () => api }));
vi.mock("@/src/components/auth/app-auth", () => ({
  useAppAuth: () => ({
    user: { userId: "u1", username: "max" },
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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  session.hydrated = true;
  session.currentUser = "u1";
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

it("asks before removing a course even when the local planner is empty", () => {
  usePlanner.setState({ ownerId: "u1", years: [] as never });
  render(
    <PlanEditCard call={{ ...call, result: { ...call.result, edits: [{ action: "remove", course: "CPSC 110" }] } }} />,
  );
  expect(screen.getByText("Change your degree plan?")).toBeTruthy();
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
  fireEvent.click(screen.getAllByRole("button", { name: /^Allow/ })[0]);
  await waitFor(() => expect(reply).toHaveBeenCalledWith(ALLOWED_REPLY));
  fireEvent.click(screen.getByRole("button", { name: "Don't allow" }));
  expect(reply).toHaveBeenLastCalledWith(DECLINED_REPLY);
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
  fireEvent.click(screen.getByRole("button", { name: /^Allow/ }));
  await waitFor(() => expect(screen.getAllByText("Plan updated")).toHaveLength(2));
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

it("shows an answered card as applied when the student's plan has its changes", () => {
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
  expect(screen.getByText("Plan updated")).toBeTruthy();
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
  expect(await screen.findByText("Plan updated")).toBeTruthy();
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
