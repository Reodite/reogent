// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usePlanner } from "../degree-planner/planner-store";
import { ChatReplyContext } from "./chat-reply-context";
import { ALLOWED_REPLY, DECLINED_REPLY, PlanEditCard } from "./plan-edit-card";

const api = vi.hoisted(() => ({ getPlan: vi.fn(), savePlan: vi.fn() }));
vi.mock("@/src/components/providers", () => ({ useApi: () => api }));
vi.mock("@/src/components/auth/app-auth", () => ({
  useAppAuth: () => ({ user: { userId: "u1", username: "max" }, isGuest: false }),
}));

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
});
