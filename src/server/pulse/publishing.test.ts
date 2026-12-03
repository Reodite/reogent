import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_PULSE_QUESTIONS, publishPulseRound, validatePulseRound } from "./publishing";

const publishRound = vi.fn();
vi.mock("./store", () => ({ publishRound: (...args: unknown[]) => publishRound(...args) }));

beforeEach(() => publishRound.mockReset());

describe("validatePulseRound", () => {
  it("normalizes a valid title and preserves normalized question order", () => {
    const input = { title: "  Week 1  ", questions: [" First ", "Second"] };
    expect(validatePulseRound(input)).toEqual({
      ok: true,
      value: { title: "Week 1", questions: ["First", "Second"] },
    });
    expect(input).toEqual({ title: "  Week 1  ", questions: [" First ", "Second"] });
  });

  it.each([null, [], "text", 4])("rejects a non-object root: %s", (raw) => {
    expect(validatePulseRound(raw).ok).toBe(false);
  });

  it("rejects unknown keys and invalid title types", () => {
    expect(validatePulseRound({ title: 1, questions: ["Valid"], role: 1 })).toMatchObject({
      ok: false,
      errors: expect.arrayContaining(["role is not allowed", "title must be a string or null"]),
    });
  });

  it.each([undefined, null, "not an array", []])("rejects invalid question collections: %s", (questions) => {
    expect(validatePulseRound({ questions }).ok).toBe(false);
  });

  it("accepts exactly 64 questions and rejects 65 before traversing them", () => {
    const accepted = validatePulseRound({ questions: Array.from({ length: MAX_PULSE_QUESTIONS }, (_, i) => `Q${i}`) });
    expect(accepted.ok).toBe(true);

    const questions = new Array(MAX_PULSE_QUESTIONS + 1);
    Object.defineProperty(questions, "0", {
      get() {
        throw new Error("oversized input was traversed");
      },
    });
    expect(validatePulseRound({ questions })).toMatchObject({
      ok: false,
      errors: ["questions must contain no more than 64 items"],
    });
  });

  it("accepts a 280-character question and rejects a longer question", () => {
    expect(validatePulseRound({ questions: ["x".repeat(280)] }).ok).toBe(true);
    expect(validatePulseRound({ questions: ["x".repeat(281)] })).toMatchObject({
      ok: false,
      errors: ["questions[0] exceeds 280 characters"],
    });
  });

  it("rejects blank, non-string, and case-insensitive duplicate questions", () => {
    expect(validatePulseRound({ questions: ["  ", 1] })).toMatchObject({
      ok: false,
      errors: ["questions[0] must be a non-empty string", "questions[1] must be a non-empty string"],
    });
    expect(validatePulseRound({ questions: ["Café", "CAFÉ"] })).toMatchObject({
      ok: false,
      errors: ["questions[1] duplicates an earlier question"],
    });
  });

  it("normalizes absent, null, and whitespace-only titles to null", () => {
    for (const title of [undefined, null, "  "]) {
      expect(validatePulseRound({ ...(title === undefined ? {} : { title }), questions: ["Q"] })).toMatchObject({
        ok: true,
        value: { title: null },
      });
    }
  });
});

describe("publishPulseRound", () => {
  it("delegates normalized input to the transactional store", async () => {
    const result = { lockedRoundId: 2, roundId: 3, publishedAt: "2026-12-03T00:00:00.000Z" };
    publishRound.mockResolvedValue(result);
    const input = { title: "Week 3", questions: ["A"] };
    await expect(publishPulseRound(input)).resolves.toEqual(result);
    expect(publishRound).toHaveBeenCalledExactlyOnceWith(input);
  });
});
