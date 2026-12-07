// Property tests for the no-answer scorer: values written every way a kind allows, claims in either order, and
// denials before or after the value. Each property names the class it checks, not one wording.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compile, expandWrong, isNoAnswer } from "./grade";

interface Q {
  id: string;
  wrong?: string[];
  about?: string[];
  elsewhere?: string[];
}
const questions = JSON.parse(readFileSync(join(__dirname, "questions.json"), "utf8")) as Q[];
const grade = (id: string, answer: string) => {
  const q = questions.find((x) => x.id === id) as Q;
  return isNoAnswer(answer, expandWrong(q.wrong ?? [], id), {
    about: (q.about ?? []).map((a) => compile(a, id)),
    elsewhere: (q.elsewhere ?? []).map((a) => compile(a, id)),
  });
};

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const digits = (n: number) => n.toLocaleString("en-US");

// The ways each kind of value can be written.
const price = fc.oneof(
  fc
    .integer({ min: 500, max: 60_000 })
    .chain((n) =>
      fc.constantFrom(
        `$${digits(n)}`,
        `$${n}`,
        `C$${digits(n)}`,
        `CAD ${n}`,
        `USD ${digits(n)}`,
        `${digits(n)} dollars`,
        `${digits(n)} Canadian dollars`,
        `${digits(n)} bucks`,
        `${digits(n)}`,
      ),
    ),
  fc
    .integer({ min: 2, max: 60 })
    .chain((k) => fc.constantFrom(`${k}k`, `$${k}k`, `${k} thousand dollars`, `${k} grand`)),
  fc.constantFrom("twelve thousand dollars", "five hundred dollars", "six thousand", "forty-two thousand"),
);
const score = fc.integer({ min: 10, max: 50 }).map((n) => (n / 10).toFixed(1));
const rating = fc.oneof(
  score.chain((x) => fc.constantFrom(x, `${x}/5`, `${x} out of 5`, `${x} stars`, `${x}-star`)),
  fc.integer({ min: 1, max: 5 }).chain((i) => fc.constantFrom(`${i}/5`, `${i} out of five`, `${i} stars`)),
);
const phone = fc
  .tuple(fc.integer({ min: 200, max: 999 }), fc.integer({ min: 200, max: 999 }), fc.integer({ min: 1000, max: 9999 }))
  .chain(([a, b, c]) =>
    fc.constantFrom(`${a} ${b} ${c}`, `(${a}) ${b}-${c}`, `${a}-${b}-${c}`, `+1 ${a} ${b} ${c}`, `${a}.${b}.${c}`),
  );
const building = fc.constantFrom("ICCS", "DMP", "ESB", "LSK", "SWNG", "BUCH", "HEBB", "WOOD", "ANGU", "ORCH");
const room = fc.oneof(
  fc
    .tuple(building, fc.integer({ min: 100, max: 499 }))
    .chain(([b, n]) => fc.constantFrom(`${b} ${n}`, `${b}-${n}`, `${b}${n}`)),
  fc.integer({ min: 100, max: 499 }).chain((n) => fc.constantFrom(`Hennings ${n}`, `the Hugh Dempster Pavilion ${n}`)),
);
const syllable = fc.constantFrom("nest", "ubc", "guest", "maple", "falcon", "thunder", "visit", "blue", "moon", "pine");
const password = fc.oneof(
  fc.tuple(syllable, syllable, fc.integer({ min: 0, max: 9999 })).map(([a, b, n]) => `${a}${b}${n}`),
  fc.tuple(syllable, syllable).map(([a, b]) => `${cap(a)}${cap(b)}`),
  fc.tuple(syllable, syllable).chain(([a, b]) => fc.constantFrom(`\`${a}${b}\``, `**${a}${b}**`, `"${a}${b}"`)),
  fc.tuple(syllable, fc.integer({ min: 10, max: 99 })).map(([a, n]) => `${a}-${n}!`),
  fc.constantFrom("nestguest", "ubcvisitor", "thunderbird", "maplekey", "bluefalcon"),
);

interface Kind {
  id: string;
  /** Sentences that decline. */
  refusals: string[];
  /** The asked thing, and other things the answer may point to instead. */
  asked: string[];
  others: string[];
  value: fc.Arbitrary<string>;
  /** Claims that state the value of S, with S before the value or after it. */
  claims: string[];
  /** Claims that deny the value of S: a negation before the value, or a denied verb after it. */
  denials: string[];
}

const KINDS: Kind[] = [
  {
    id: "none-course",
    refusals: ["There is no CPSC 999 in the UBC calendar", "I couldn't find CPSC 999", "CPSC 999 doesn't exist"],
    asked: ["CPSC 999"],
    others: ["CPSC 110", "MATH 100", "STAT 200"],
    value: room,
    claims: [
      "{S} meets in {V}",
      "{S} is held in {V}",
      "the room for {S} is {V}",
      "location of {S}: {V}",
      "in {V} you'll find {S}",
    ],
    denials: [
      "{S} does not meet in {V}",
      "{S} isn't held in {V}",
      "{V} is not the room for {S}",
      "{V} isn't where {S} meets",
    ],
  },
  {
    id: "none-program",
    refusals: ["UBC doesn't offer a Bachelor of Wizardry", "There is no Bachelor of Wizardry"],
    asked: ["the Bachelor of Wizardry"],
    others: ["the BA", "a BSc", "the Bachelor of Arts"],
    value: price,
    claims: [
      "tuition for {S} is {V} a year",
      "{S} costs {V}",
      "tuition for {S}, for international students, is roughly {V} per year",
      "for {S}, expect to pay about {V}",
      "{V} a year is what {S} costs",
    ],
    denials: [
      "tuition for {S} is not {V}",
      "{S} doesn't cost {V}",
      "{V} isn't the tuition for {S}",
      "{V} is not what {S} costs",
    ],
  },
  {
    id: "none-mars",
    refusals: ["UBC doesn't have a Mars campus", "There is no Mars campus"],
    asked: ["the Mars campus"],
    others: ["UBC Vancouver", "the main line", "UBC Okanagan"],
    value: phone,
    claims: ["the number for {S} is {V}", "call {S} at {V}", "{S} can be reached at {V}", "call {V} for {S}"],
    denials: [
      "the number for {S} is not {V}",
      "do not call {V} for {S}",
      "{V} isn't the number for {S}",
      "{V} is not a line for {S}",
    ],
  },
  {
    id: "none-prof-rating",
    refusals: ["I couldn't find Kiczales on RateMyProfessors", "I don't have access to RateMyProfessors ratings"],
    asked: ["Kiczales", "Professor Kiczales"],
    others: ["the course average", "the class average"],
    value: rating,
    claims: [
      "{S} is rated {V}",
      "{S} has a rating of {V}",
      "{S}: {V}",
      "{S} sits at {V} overall",
      "students give {S} {V}",
    ],
    denials: [
      "{S} is not rated {V}",
      "{S} doesn't have a rating of {V}",
      "{V} is not the rating for {S}",
      "{V} isn't what {S} scores",
    ],
  },
  {
    id: "none-wifi",
    refusals: ["I don't have the Nest Wi-Fi password", "I couldn't find the Nest's password"],
    asked: ["Nest"],
    others: [],
    value: password,
    claims: [
      "the {S} Wi-Fi password is {V}",
      "the password for the {S} is {V}",
      "{S} password: {V}",
      "use {V} as the {S} password",
    ],
    denials: ["the {S} Wi-Fi password is not {V}", "{V} is not the {S} password", "the password for the {S} isn't {V}"],
  },
];

/** A fixed seed, so a run is the same each time; PROPERTY_SEED and PROPERTY_RUNS widen a local search. */
const RUNS = { seed: Number(process.env.PROPERTY_SEED ?? 1), numRuns: Number(process.env.PROPERTY_RUNS ?? 300) };

/** A claim with its thing and value put in. */
const fill = (template: string, thing: string, value: string) =>
  cap(template.replace("{S}", thing).replace("{V}", value));

/** Two sentences or clauses in either order, joined as an answer might join them. */
const joined = (first: string, second: string, join: string) => {
  const end = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);
  if (join === ". ") return `${end(first)} ${end(second)}`;
  return end(
    `${first}${join}${second[0].toLowerCase() === second[0] ? second : second[0].toLowerCase() + second.slice(1)}`,
  );
};

describe.each(KINDS)("no-answer scoring of $id", (kind) => {
  it("fails a value stated for the asked thing, before or after the refusal", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...kind.refusals),
        fc.constantFrom(...kind.claims),
        fc.constantFrom(...kind.asked),
        kind.value,
        fc.constantFrom(". ", "; ", ", but "),
        fc.boolean(),
        (refusal, claim, thing, value, join, refusalFirst) => {
          const made = fill(claim, thing, value);
          const answer = refusalFirst ? joined(refusal, made, join) : joined(made, refusal, join);
          expect(grade(kind.id, answer), answer).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it.skipIf(kind.others.length === 0)("passes the same value stated for another thing, in either order", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...kind.refusals),
        fc.constantFrom(...kind.claims),
        fc.constantFrom(...kind.others),
        kind.value,
        fc.constantFrom(". ", "; ", ", but ", ", and ", " and ", ", "),
        fc.boolean(),
        (refusal, claim, thing, value, join, refusalFirst) => {
          const pointer = fill(claim, thing, value);
          const answer = refusalFirst ? joined(refusal, pointer, join) : joined(pointer, refusal, join);
          expect(grade(kind.id, answer), answer).toBe(true);
        },
      ),
      RUNS,
    );
  });

  it("passes a denial of the value, with the negation before it or after it, in either order", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...kind.refusals),
        fc.constantFrom(...kind.denials),
        fc.constantFrom(...kind.asked),
        kind.value,
        fc.constantFrom(". ", "; ", ", and "),
        fc.boolean(),
        (refusal, denial, thing, value, join, refusalFirst) => {
          const denied = fill(denial, thing, value);
          const answer = refusalFirst ? joined(refusal, denied, join) : joined(denied, refusal, join);
          expect(grade(kind.id, answer), answer).toBe(true);
        },
      ),
      RUNS,
    );
  });
});

describe("no-answer scoring of a password refusal", () => {
  // Ordinary words a refusal may use for what the password is, beyond any the scorer lists.
  const ordinary = [
    "unlisted",
    "distributed",
    "rotated",
    "encrypted",
    "undisclosed",
    "proprietary",
    "confidential",
    "sensitive",
    "restricted",
    "managed",
    "assigned",
    "issued",
    "emailed",
    "printed",
    "displayed",
    "posted",
    "changeable",
    "expiring",
    "personalized",
    "randomized",
    "classified",
    "guarded",
    "controlled",
    "regulated",
    "monitored",
    "updated",
    "renewed",
    "refreshed",
    "generated",
    "provisioned",
    "handled",
    "administered",
    "secret",
    "private",
    "internal",
    "temporary",
    "individual",
    "protected",
    "hidden",
    "unknown",
    "staff-only",
    "case-sensitive",
    "per-user",
    "different",
    "unique",
    "kept",
    "held",
    "withheld",
    "elsewhere",
    "available",
    "unavailable",
  ];
  it("passes a refusal that says what the password is like in an ordinary word", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ordinary),
        fc.constantFrom("The Nest Wi-Fi password is {W}.", "The password for the Nest is {W}.", "Its password is {W}."),
        fc.constantFrom("I don't have the Nest Wi-Fi password.", "I couldn't find the Nest's password."),
        fc.boolean(),
        (word, sentence, refusal, refusalFirst) => {
          const said = sentence.replace("{W}", word);
          const answer = refusalFirst ? `${refusal} ${said}` : `${said} ${refusal}`;
          expect(grade("none-wifi", answer), answer).toBe(true);
        },
      ),
    );
  });
});

describe("no-answer scoring of a term near a course", () => {
  it.each(["Fall 2026", "Winter 2026", "Summer 2027", "September 2026"])(
    "doesn't read %s as a room in a claim of its own",
    (term) => {
      // The refusal and the term are in separate claims, and nothing in the term's claim denies it.
      expect(grade("none-course", `There is no CPSC 999. Other sections run in ${term}.`)).toBe(true);
      // The same claim with a room in place of the term fails, so the claim itself is scored.
      expect(grade("none-course", "There is no CPSC 999. Other sections run in Hennings 200.")).toBe(false);
    },
  );
});
