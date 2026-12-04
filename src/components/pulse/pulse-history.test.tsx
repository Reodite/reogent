// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PulseHistory } from "./pulse-history";

const getPulseHistory = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => ({ getPulseHistory }));

vi.mock("@/src/components/providers", () => ({
  useApi: () => api,
}));

vi.mock("motion/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("motion/react")>()),
  useReducedMotion: () => false,
}));

afterEach(() => {
  cleanup();
  getPulseHistory.mockReset();
});

describe("PulseHistory", () => {
  it("explains when no history is available", async () => {
    getPulseHistory.mockResolvedValue({ rounds: [] });
    render(<PulseHistory />);
    expect(await screen.findByText("No public rounds yet.")).toBeTruthy();
  });

  it("announces loading public rounds", () => {
    getPulseHistory.mockReturnValue(new Promise(() => {}));
    render(<PulseHistory />);

    expect(screen.getByRole("heading", { name: "Public round history" })).not.toBeNull();
    expect(screen.getByRole("status", { name: "Loading public rounds" })).not.toBeNull();
  });

  it("renders historical questions with their final tally", async () => {
    getPulseHistory.mockResolvedValue({
      rounds: [
        {
          id: 1,
          title: "Campus life",
          published_at: "2026-10-01T00:00:00.000Z",
          status: "active",
          questions: [{ id: 1, text: "More study spaces?", my_agree: true, agree_count: 3, disagree_count: 1 }],
        },
        {
          id: 2,
          title: "New active round",
          published_at: "2026-10-02T00:00:00.000Z",
          status: "active",
          questions: [{ id: 2, text: "More events?" }],
        },
        {
          id: 3,
          title: "Locked round",
          published_at: "2026-09-01T00:00:00.000Z",
          status: "locked",
          questions: [{ id: 3, text: "More cafes?", my_agree: false, agree_count: 2, disagree_count: 4 }],
        },
      ],
    });
    render(<PulseHistory />);

    expect(await screen.findByRole("heading", { name: "Active · Campus life" })).not.toBeNull();
    expect(screen.getByText("More study spaces?")).not.toBeNull();
    expect(screen.getByRole("img", { name: "25% disagree, 75% agree, 4 votes" })).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Active · New active round" })).not.toBeNull();
    expect(screen.getByText("More events?")).not.toBeNull();
    expect(screen.getByRole("img", { name: "Voting is open in the Pulse feed" })).not.toBeNull();
    expect(screen.getByText("Vote in the Pulse feed above.")).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Locked round" })).not.toBeNull();
    expect(screen.getByRole("img", { name: "67% disagree, 33% agree, 6 votes" })).not.toBeNull();
  });

  it("allows retry after a history request fails", async () => {
    getPulseHistory.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({
      rounds: [
        {
          id: 2,
          title: "Recovered round",
          published_at: "2026-10-02T00:00:00.000Z",
          status: "locked",
          questions: [],
        },
      ],
    });
    render(<PulseHistory />);

    expect(within(await screen.findByRole("alert")).getByText("offline")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("heading", { name: "Recovered round" })).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(getPulseHistory).toHaveBeenCalledTimes(2);
  });
});
