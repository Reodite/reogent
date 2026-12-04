// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getPulseFeed: vi.fn(), votePulse: vi.fn() }));
const api = { getPulseFeed: mocks.getPulseFeed, votePulse: mocks.votePulse };

vi.mock("@/src/components/providers", () => ({ useApi: () => api }));
vi.mock("@/src/components/pulse/pulse-history", () => ({ PulseHistory: () => <div>History panel</div> }));
vi.mock("@/src/components/pulse/question-card", () => ({
  PulseCardsLoading: ({ label }: { label: string }) => <p role="status">{label}</p>,
  PulseQuestionCard: ({ card, onVote }: { card: { text: string }; onVote: (agree: boolean) => void }) => (
    <div>
      <span>{card.text}</span>
      <button type="button" onClick={() => onVote(true)}>
        Agree {card.text}
      </button>
    </div>
  ),
}));
vi.mock("@/src/components/ui/workspace", async () => {
  const { createElement } = await import("react");
  return {
    WorkspacePage: ({
      title,
      description,
      children,
    }: {
      title: string;
      description: string;
      children: React.ReactNode;
    }) =>
      createElement("main", null, createElement("h1", null, title), createElement("p", null, description), children),
    WorkspaceCanvas: ({ children }: { children: React.ReactNode }) => createElement("div", null, children),
  };
});

const { PulseFeed } = await import("./pulse-feed");

beforeEach(() => {
  mocks.getPulseFeed.mockReset().mockResolvedValue({
    rounds: [
      { id: 7, title: "Campus life", published_at: "2026-10-01T00:00:00.000Z", status: "active" },
      { id: 8, title: null, published_at: "2026-10-02T00:00:00.000Z", status: "active" },
    ],
    questions: [
      { id: 1, text: "Q1", round_id: 7, round_title: "Campus life" },
      { id: 2, text: "Q2", round_id: 8, round_title: null },
    ],
  });
  mocks.votePulse.mockReset().mockResolvedValue({ agree: true, agree_count: 1, disagree_count: 0 });
});

afterEach(() => cleanup());

describe("PulseFeed", () => {
  it("groups questions by round identity and sends votes for the selected question", async () => {
    render(<PulseFeed />);

    expect(await screen.findByRole("heading", { name: "Campus life · Round 7" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Round 8" })).toBeTruthy();
    expect(screen.getByText("Q1")).toBeTruthy();
    expect(screen.getByText("Q2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Agree Q2" }));
    expect(mocks.votePulse).toHaveBeenCalledWith(2, true);
  });

  it("explains when there are no active questions", async () => {
    mocks.getPulseFeed.mockResolvedValueOnce({ rounds: [], questions: [] });
    render(<PulseFeed />);
    expect(await screen.findByText("No active questions right now. Check back soon.")).toBeTruthy();
  });
});
