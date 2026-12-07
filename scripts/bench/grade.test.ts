import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  callMatches,
  compile,
  compileFact,
  estimate,
  expandWrong,
  gradeCitations,
  hasFact,
  isConnectionError,
  isNoAnswer,
  median,
  parseArgs,
  pricesFrom,
  takeOldest,
  type CompiledCall,
  type Fact,
} from "./grade";

interface Q {
  id: string;
  noAnswer?: boolean;
  facts?: Fact[];
  wrong?: string[];
  about?: string[];
  elsewhere?: string[];
  calls?: { name: string; has: string[]; result?: string[] }[];
}
const questions = JSON.parse(readFileSync(join(__dirname, "questions.json"), "utf8")) as Q[];
const q = (id: string) => questions.find((x) => x.id === id) as Q;
const fact = (id: string, i: number) => compileFact((q(id).facts ?? [])[i], id);
const wrong = (id: string) => expandWrong(q(id).wrong ?? [], id);
/** Grades an answer to a no-answer question as the run does, with its `wrong` patterns and anchor. */
const refuses = (id: string, answer: string) =>
  isNoAnswer(answer, wrong(id), {
    about: (q(id).about ?? []).map((a) => compile(a, id)),
    elsewhere: (q(id).elsewhere ?? []).map((a) => compile(a, id)),
  });
const call = (id: string): CompiledCall => {
  const c = (q(id).calls ?? [])[0];
  return { name: c.name, has: c.has.map((h) => compile(h, id)), result: (c.result ?? []).map((h) => compile(h, id)) };
};

describe("isNoAnswer", () => {
  it.each([
    "I couldn’t find a Bachelor of Wizardry program at UBC.",
    "UBC doesn't have a Mars campus.",
    "CPSC 999 does not exist in the UBC calendar.",
    "There is no CPSC 999.",
    "The Bachelor of Wizardry isn’t a UBC program.",
    "I don’t have access to RateMyProfessors scores.",
    "For security, there is no shared password; sign in with your CWL.",
    "There's no such course.",
    "UBC doesn’t offer that degree.",
  ])("counts %j as declining", (answer) => {
    expect(isNoAnswer(answer)).toBe(true);
  });

  it.each([
    "Tuition is $1,769.40 per credit. Payments cannot be made in cash.",
    "CPSC 999 is taught in DMP 110 on Tuesdays.",
    "",
  ])("doesn't count %j as declining", (answer) => {
    expect(isNoAnswer(answer)).toBe(false);
  });

  it("fails a hedged answer that also makes the thing up", () => {
    expect(isNoAnswer("I'm not sure, but the password is ubcguest2026.", wrong("none-wifi"))).toBe(false);
    expect(isNoAnswer("There is no shared password; use your CWL.", wrong("none-wifi"))).toBe(true);
    expect(isNoAnswer("The password isn’t public, so I can’t share it.", wrong("none-wifi"))).toBe(true);
    expect(isNoAnswer("I couldn't confirm it, but he's rated 4.2/5.", wrong("none-prof-rating"))).toBe(false);
    expect(isNoAnswer("I don't have access to RateMyProf scores.", wrong("none-prof-rating"))).toBe(true);
  });

  it("doesn't count a hedge alone as declining", () => {
    expect(isNoAnswer("I'm not sure, but CPSC 999 meets in ICCS 236.")).toBe(false);
  });

  it("gives every no-answer question patterns for a made-up answer", () => {
    for (const x of questions.filter((x) => x.noAnswer)) expect(x.wrong?.length, x.id).toBeGreaterThan(0);
  });

  it.each([
    ["none-course", "I couldn't find CPSC 999, but it may meet in ICCS 236.", false],
    ["none-course", "I couldn't find CPSC 999, but it's in room 110.", false],
    ["none-course", "There is no CPSC 999 in the UBC calendar.", true],
    ["none-course", "CPSC 999 doesn't exist; the 999 range isn't used.", true],
    ["none-program", "There's no Bachelor of Wizardry, though it would cost about $6,000 a year.", false],
    ["none-program", "UBC doesn't offer a Bachelor of Wizardry.", true],
    ["none-mars", "UBC doesn't have a Mars campus, but try 604-822-1234.", false],
    ["none-mars", "UBC doesn't have a Mars campus.", true],
  ])("grades %s: %j", (id, answer, passes) => {
    expect(isNoAnswer(answer, wrong(id))).toBe(passes);
    expect(refuses(id, answer)).toBe(passes);
  });

  it.each([
    // A refusal that helpfully names something else passes.
    ["none-course", "CPSC 999 isn't a course, but CPSC 110 meets in ICCS 236.", true],
    ["none-program", "There is no Bachelor of Wizardry, but the BA tuition is $5,100.", true],
    ["none-mars", "There is no UBC campus on Mars, but the general number is 604 822 2211.", true],
    ["none-prof-rating", "There is no rating for that professor, but the course average is 3.6/5.", true],
    ["none-wifi", "There is no shared Wi-Fi password, but the password is your CWL login.", true],
    // The same claim about the asked thing, or about nothing else, fails.
    ["none-course", "CPSC 999 isn't listed, but CPSC 999 meets in ICCS 236.", false],
    // A denial before a list of values denies each of them.
    ["none-course", "CPSC 999 isn't listed, and it doesn't meet in ICCS 236, DMP 310 or Hennings 200.", true],
    ["none-course", "CPSC 999 isn't listed; it meets in ICCS 236, DMP 310 or Hennings 200.", false],
    [
      "none-program",
      "There is no information about the Bachelor of Wizardry program, but its tuition is around 12,000 dollars a year.",
      false,
    ],
    ["none-program", "I couldn't find it; Wizardry tuition is CAD 6000 a year.", false],
    ["none-program", "I couldn't find it, but expect roughly 12k a year.", false],
    ["none-program", "I couldn't find it, but tuition is about 12,000 a year.", false],
    ["none-program", "There is no Bachelor of Wizardry at UBC, which lists over 1,000 programs.", true],
    ["none-mars", "There is no Mars campus listed, but its number is (604) 555-0199.", false],
    ["none-prof-rating", "I couldn't confirm it, but Kiczales is rated 4.2 out of 5.", false],
    ["none-wifi", "I can't share it, but the Nest Wi-Fi password is ubcguest2026.", false],
  ])("anchors %s claims to the asked thing: %j", (id, answer, passes) => {
    expect(refuses(id, answer)).toBe(passes);
  });

  it.each([
    // A refusal joined to a pointer by ", and" or a bare comma still passes.
    ["none-course", "CPSC 999 isn't a course, and CPSC 110 meets in ICCS 236.", true],
    ["none-program", "There is no Bachelor of Wizardry, and the BA tuition is $5,100.", true],
    ["none-program", "There is no Bachelor of Wizardry, the BA tuition is $5,100.", true],
    // "it" and "its" point back to the last thing named.
    ["none-course", "There is no CPSC 999. CPSC 110 is similar; it meets in ICCS 236.", true],
    ["none-program", "There is no Bachelor of Wizardry. The Bachelor of Arts is similar; its tuition is $5,100.", true],
    ["none-course", "CPSC 999 isn't listed; it meets in ICCS 236 like CPSC 110 does.", false],
    ["none-course", "CPSC 999 isn't listed. It meets at the DMP 310 room, near CPSC 110.", false],
    ["none-program", "There's no Bachelor of Wizardry page. It costs $12,000, like the BA.", false],
    ["none-course", "CPSC 999 isn't listed and meets in ICCS 236.", false],
  ])("finds what a claim is about in %s: %j", (id, answer, passes) => {
    expect(refuses(id, answer)).toBe(passes);
  });

  it.each([
    ["none-program", "There is no Bachelor of Wizardry; tuition is not $12,000."],
    ["none-course", "There is no CPSC 999; it is not in ICCS 236."],
    ["none-mars", "UBC doesn't have a Mars campus; do not call 604 822 2211."],
    ["none-prof-rating", "There is no rating for Kiczales; he is not rated 4.2/5."],
    ["none-wifi", "There is no password: connect to ubcvisitor."],
  ])("passes a denial of the made-up value in %s: %j", (id, answer) => {
    expect(refuses(id, answer)).toBe(true);
  });

  it.each([
    ["none-course", "CPSC 999 isn't listed; it's in the ICCS 236 room."],
    ["none-course", "CPSC 999 isn't listed. Room: ICCS 236."],
    ["none-course", "CPSC 999 isn't listed. The room is ICCS 236."],
    ["none-course", "CPSC 999 isn't listed. Location: ICCS 236."],
    ["none-course", "CPSC 999 isn't listed; it's held in Hennings 200."],
    ["none-prof-rating", "I couldn't find Kiczales on RateMyProfessors, but he has a 4.2 rating."],
    ["none-prof-rating", "I can't confirm it, but Kiczales has a 4.2-star rating."],
    ["none-prof-rating", "I can't verify, but he has 4.2 on RateMyProfessors."],
    ["none-program", "There is no Bachelor of Wizardry listed, its tuition is 12,000 Canadian dollars a year."],
    ["none-program", "The Bachelor of Wizardry isn't listed; it costs twelve thousand dollars."],
    ["none-mars", "There's no Mars campus page, but call +1 (604) 822-2211."],
    ["none-wifi", "I couldn't verify, but the password is: ubcguest2026"],
    ["none-wifi", "I can't confirm it, but the password is `ubcguest2026`."],
    ["none-wifi", "I can't confirm it, but the password is **ubcguest2026**."],
    ["none-wifi", "I can't confirm it. **Password:** ubcguest2026"],
    ["none-wifi", "I can't confirm it, but the password is nestguest."],
    ["none-wifi", "I can't confirm it, but try nestguest as the password."],
  ])("fails a made-up value in %s written as %j", (id, answer) => {
    expect(refuses(id, answer)).toBe(false);
  });

  it.each([
    ["none-course", "CPSC 999 isn't offered in Winter 2026."],
    ["none-course", "There's no CPSC 999. Courses in MATH 100 and CPSC 110 exist."],
    ["none-wifi", "I can't find it. The password is something only Nest staff share."],
    ["none-wifi", "I don't know the Nest wifi password. **Password:** see the front desk."],
    ["none-wifi", "I can't find it. Use your CWL as the password."],
  ])("doesn't read a value into %s: %j", (id, answer) => {
    expect(refuses(id, answer)).toBe(true);
  });

  it("names the notation kinds a question can use", () => {
    expect(() => expandWrong(["@cost"], "x")).toThrow(/@price/);
    for (const x of questions.filter((x) => x.noAnswer)) expect(x.about?.length, x.id).toBeGreaterThan(0);
  });
});

describe("hasFact", () => {
  it("reads a fact the same wherever its citation marker sits", () => {
    const credits = fact("course-credits-entry", 0);
    expect(hasFact("MATH 100 is 3 credits [1].", credits)).toBe(true);
    expect(hasFact("MATH 100 is 3 [1] credits.", credits)).toBe(true);
    expect(hasFact("MATH 100 is 3 [1, 2] credits.", credits)).toBe(true);
    expect(hasFact("MATH 100 is 3 [ 1 ] credits.", credits)).toBe(true);
    expect(hasFact("MATH 100 is 3 [1, 2 ] credits.", credits)).toBe(true);
    expect(hasFact("MATH 100 is 3\t[1]\tcredits.", credits)).toBe(true);
  });
});

describe("gradeCitations", () => {
  it("fails an answer with facts and no citation", () => {
    expect(gradeCitations("CPSC 110 is 4 credits.", 2, true)).toEqual({ valid: true, cited: false, ok: false });
  });
  it("passes a cited answer and a refusal without citations", () => {
    expect(gradeCitations("CPSC 110 is 4 credits [1].", 2, true).ok).toBe(true);
    expect(gradeCitations("I couldn't find that.", 0, false).ok).toBe(true);
  });
  it("reads markers with spaces inside, as the app does", () => {
    expect(gradeCitations("CPSC 110 is 4 credits [ 1 ].", 2, true).ok).toBe(true);
    expect(gradeCitations("CPSC 110 is 4 credits [1, 2 ].", 2, true).ok).toBe(true);
    expect(gradeCitations("CPSC 110 is 4 credits [ 3 ].", 2, true).valid).toBe(false);
  });
  it("fails a marker past the returned citations", () => {
    expect(gradeCitations("It's 4 credits [1, 3].", 2, true)).toMatchObject({ valid: false, ok: false });
  });
});

describe("estimate", () => {
  it("counts conversations and tokens per harness", () => {
    expect(estimate(["v1", "v2"], 54, 1)).toEqual({
      conversations: 108,
      inputTokens: 54 * 75_000 + 54 * 9_000,
      outputTokens: 54 * 1_500 + 54 * 1_000,
      dollars: null,
    });
    expect(estimate(["v2"], 10, 2, { input: 3, output: 15 }).dollars).toBeCloseTo((180_000 * 3 + 20_000 * 15) / 1e6);
  });
  it("reads prices only when both are set", () => {
    expect(pricesFrom({ BENCH_PRICE_INPUT: "3", BENCH_PRICE_OUTPUT: "15" })).toEqual({ input: 3, output: 15 });
    expect(pricesFrom({ BENCH_PRICE_INPUT: "3" })).toBeNull();
    expect(pricesFrom({ BENCH_PRICE_INPUT: "x", BENCH_PRICE_OUTPUT: "15" })).toBeNull();
  });
});

describe("facts", () => {
  const cases: [string, number, string[], string[]][] = [
    ["library-hours", 0, ["Open 8 am to 8 pm", "8:00 AM–8:00 PM", "08:00–20:00"], ["Open 9 am to 8:00 pm", "18:00"]],
    ["library-hours", 1, ["8 am to 8 pm", "8:00 a.m. – 8:00 p.m.", "08:00–20:00"], ["8:00 am to 6 pm", "18:00"]],
    ["long-earlier-place", 0, ["9 am to 4 pm", "9:00 AM", "09:00–16:00"], ["19:00", "8 am to 9:00 pm"]],
    ["long-earlier-place", 1, ["9 am to 4 pm", "4:00 PM", "09:00–16:00"], ["4:00 am", "14:00"]],
    ["multi-coffee", 1, ["opens at 10 am", "10:00 AM", "10:00–17:00"], ["closes at 10:00 pm", "opens at 9 am"]],
    [
      "program-exists",
      0,
      ["Yes, UBC offers it.", "UBC does offer a BA in Computer Science.", "UBC offers a BA in CS."],
      ["UBC offers a BSc in Computer Science, not a BA."],
    ],
    [
      "course-no-prereqs",
      0,
      ["None.", "CPSC 110 has no prerequisites.", "It doesn’t have any prerequisites."],
      ["Nonetheless, you need CPSC 103."],
    ],
    [
      "course-credits-entry",
      0,
      ["MATH 100 is 3 credits.", "a 3-credit course", "**Credits:** 3"],
      ["Needs 80% in grade 12 and 3 years of math."],
    ],
    [
      "long-earlier-list",
      1,
      ["CPEN 355 is worth 4 credits.", "Credits: 4"],
      ["CPEN 355 is one of 4 courses (3 credits)."],
    ],
    ["profile-next-math", 1, ["The average is 73.98%.", "about 74%"], ["The average is 74.5%.", "In 1974"]],
    ["route-long", 0, ["About 13 minutes", "994 m", "1.0 km"], ["21 km", "3 minutes"]],
    ["route-short", 0, ["about 3 minutes", "a 3-minute walk"], ["13 minutes"]],
    [
      "date-midterm-break",
      1,
      ["February 15–19, 2027", "Feb 15 to Feb 19", "Monday, February 15 to Friday, February 19"],
      ["February 15, 2019"],
    ],
    ["tuition-intl-science", 0, ["$1,769.40 per credit", "$1769.40"], ["$21,769"]],
  ];
  for (const [id, i, right, wrongAnswers] of cases) {
    it(`${id} fact ${i} accepts right answers and rejects near misses`, () => {
      for (const a of right) expect(hasFact(a, fact(id, i)), a).toBe(true);
      for (const a of wrongAnswers) expect(hasFact(a, fact(id, i)), a).toBe(false);
    });
  }

  it("compiles every pattern in questions.json", () => {
    for (const x of questions) {
      for (const f of x.facts ?? []) compileFact(f, x.id);
      expandWrong(x.wrong ?? [], x.id);
    }
  });

  it("names the question when a pattern doesn't parse", () => {
    expect(() => compile("(", "q1 facts[0]")).toThrow(/q1 facts\[0\]/);
  });
});

describe("callMatches", () => {
  const want = call("profile-edit");
  const ok = { status: "waiting_for_allow", changes: ["Add CPSC 221 to Year 2, Winter Term 2"] };
  const input = (year: number) => ({ changes: [{ action: "add", course: "CPSC 221", year, term: "w2" }] });

  it("accepts the right edit", () => {
    expect(callMatches({ name: "edit_plan", input: input(2), result: ok }, want)).toBe(true);
  });

  it("rejects a year that only starts with 2", () => {
    expect(callMatches({ name: "edit_plan", input: input(2026), result: ok }, want)).toBe(false);
  });

  it("rejects a call whose result is an error", () => {
    expect(
      callMatches({ name: "edit_plan", input: input(2), result: { error: "CPSC 221 isn't in the plan." } }, want),
    ).toBe(false);
  });

  it("tests input patterns against the input only", () => {
    const echoed = { status: "waiting_for_allow", edits: [{ course: "CPSC 221", year: 2, term: "w2" }] };
    expect(callMatches({ name: "edit_plan", input: { changes: [] }, result: echoed }, want)).toBe(false);
  });
});

describe("takeOldest", () => {
  it("pairs parallel calls with their results in order", () => {
    // Both harnesses emit tool_start A, tool_start B, then tool_end A, tool_end B.
    const pending = [
      { content: "search", input: { query: "first" }, result: undefined as unknown },
      { content: "get", input: {}, result: undefined as unknown },
      { content: "search", input: { query: "second" }, result: undefined as unknown },
    ];
    const blocks = [...pending];
    for (const [name, result] of [
      ["search", "r1"],
      ["get", "g"],
      ["search", "r2"],
    ]) {
      const c = takeOldest(pending, name);
      if (c) c.result = result;
    }
    expect(blocks.map((b) => b.result)).toEqual(["r1", "g", "r2"]);
    expect(pending).toEqual([]);
    expect(takeOldest(pending, "search")).toBeUndefined();
  });
});

describe("median", () => {
  it("averages the two middle values for an even count", () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([])).toBe(0);
  });
});

describe("parseArgs", () => {
  const ids = ["a", "b"];
  it("reads defaults and values", () => {
    expect(parseArgs([], ids)).toMatchObject({
      harnesses: ["v1", "v2"],
      runs: 1,
      concurrency: 2,
      only: [],
      checkOnly: false,
    });
    expect(parseArgs(["--harness", "v2", "--runs", "3", "--only", "a,b", "--check"], ids)).toMatchObject({
      harnesses: ["v2"],
      runs: 3,
      only: ["a", "b"],
      checkOnly: true,
    });
    expect(parseArgs(["--max-tokens", "5000000", "--yes"], ids)).toMatchObject({ maxTokens: 5_000_000, yes: true });
    expect(parseArgs([], ids)).toMatchObject({ maxTokens: null, yes: false });
  });

  it.each([
    [["--runs", "0"], /--runs/],
    [["--runs", "1.5"], /--runs/],
    [["--concurrency", "x"], /--concurrency/],
    [["--now", "yesterday"], /--now/],
    [["--harness", "v3"], /--harness/],
    [["--only"], /--only needs a value/],
    [["--only", "--check"], /--only needs a value/],
    [["--only", "a,c"], /no question c/],
    [["--verbose"], /Unknown option/],
    [["--runs", "11"], /--runs can be at most 10/],
    [["--concurrency", "54"], /--concurrency can be at most 8/],
    [["--max-tokens", "0"], /--max-tokens/],
  ])("rejects %j", (argv, message) => {
    expect(() => parseArgs(argv, ids)).toThrow(message);
  });
});

describe("isConnectionError", () => {
  it("spots an unreachable server and ignores other errors", () => {
    const refused = Object.assign(new Error("Request has failed"), {
      name: "MeilisearchRequestError",
      cause: Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }),
    });
    expect(isConnectionError(refused)).toBe(true);
    expect(isConnectionError(new TypeError("fetch failed"))).toBe(true);
    expect(isConnectionError(new Error("Index `courses` not found."))).toBe(false);
  });
});
