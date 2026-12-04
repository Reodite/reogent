import { describe, expect, it } from "vitest";
import { validatePulseFields } from "./pulse-types";

describe("validatePulseFields", () => {
  it("accepts optional titles and preserves valid ordered content", () => {
    const fields = { title: "", questions: ["First", "Second"] };
    expect(validatePulseFields(fields)).toEqual([]);
    expect(fields.questions).toEqual(["First", "Second"]);
  });

  it("identifies blank, overlong, duplicate, and out-of-range questions", () => {
    const fields = {
      title: "Week 1",
      questions: [
        "  ",
        "x".repeat(281),
        "Campus life?",
        " campus LIFE?",
        ...Array.from({ length: 62 }, (_, i) => `Q${i}`),
      ],
    };
    const errors = validatePulseFields(fields);
    expect(errors).toEqual(
      expect.arrayContaining([
        { field: "question", index: 0, message: "Question text is required." },
        { field: "question", index: 1, message: "Use 280 characters or fewer." },
        { field: "question", index: 3, message: "Questions must be unique." },
        { field: "question", message: "Use no more than 64 questions." },
      ]),
    );
    expect(fields.questions[0]).toBe("  ");
  });

  it("requires at least one question for publication", () => {
    expect(validatePulseFields({ title: "Optional", questions: [] })).toEqual([
      { field: "question", index: 0, message: "Add at least one question before publishing." },
    ]);
  });
});
