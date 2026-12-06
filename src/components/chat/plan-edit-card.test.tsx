// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usePlanner } from "../degree-planner/planner-store";
import { PlanEditCard } from "./plan-edit-card";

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
  usePlanner.setState({ ownerId: "u1" });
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
