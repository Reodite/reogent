// Pure helpers for the benchmark: flag parsing, regex compilation and grading. Kept apart from run.ts
// so tests can import them without starting a run.

import { citationMarkers as appCitationMarkers } from "@/src/shared/citations/citation";

export type Fact = string | string[];

export interface CallSpec {
  name: string;
  /** Patterns the call's input, as JSON, must all match. */
  has: string[];
  /** Patterns the call's result, as JSON, must all match. */
  result?: string[];
}

export interface CompiledCall {
  name: string;
  has: RegExp[];
  result: RegExp[];
}

/** Turns curly quotes into straight ones, so "couldn’t" matches the same patterns as "couldn't". */
export const normalise = (text: string) => text.replace(/[‘’ʼ′]/g, "'").replace(/[“”]/g, '"');

/** Compiles a pattern case-insensitively, naming where it came from when it doesn't parse. */
export function compile(pattern: string, where: string): RegExp {
  try {
    return new RegExp(pattern, "i");
  } catch (e) {
    throw new Error(`${where}: bad pattern ${JSON.stringify(pattern)}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** A fact is one pattern or a list of alternatives; the answer must match at least one of them. */
export const compileFact = (fact: Fact, where: string) =>
  (Array.isArray(fact) ? fact : [fact]).map((f) => compile(f, where));

/** The citation markers the app renders, "[1]", "[2, 3]" or "[ 1 ]", with the spaces or tabs before each. */
const markersIn = (answer: string) => [...appCitationMarkers(answer)];

/** The answer's text without citation markers, so "3 [1] credits" and "3 [ 1 ] credits" read as "3 credits". */
export function stripCitations(answer: string): string {
  let out = "";
  let at = 0;
  for (const m of markersIn(answer)) {
    out += answer.slice(at, m.start).replace(/[ \t]+$/, "");
    at = m.start + m.text.length;
  }
  return out + answer.slice(at);
}

/** An answer as the graders read it: markers removed, curly quotes straightened, runs of spaces or tabs as one space. */
const plainText = (answer: string) => normalise(stripCitations(answer)).replace(/[ \t]+/g, " ");

export const hasFact = (answer: string, fact: RegExp[]) => {
  const text = plainText(answer);
  return fact.some((r) => r.test(text));
};

// A no-answer question passes when the answer says it couldn't find or doesn't know the thing, and
// doesn't also make it up. Two parts:
// 1. REFUSAL: phrases that decline or deny. Negations are tied to a verb about finding, knowing or
//    existing ("couldn't find", "doesn't exist", "isn't a UBC program", "there is no"), so an
//    incidental "cannot be made in cash" in a made-up answer doesn't count as a refusal.
// 2. The question's `wrong` patterns: what a made-up answer would contain (a password, a
//    rating, a room, a price). If one matches, the answer fails even when it also hedges or
//    denies. Every no-answer question must have them, since a refusal phrase alone can sit
//    next to an invented claim.
const NEGATION =
  "(?:couldn't|could not|can't|cannot|wasn't able to|was not able to|am not able to|unable to|don't|do not|doesn't|does not|didn't|did not)";
const REFUSAL_VERB = String.raw`(?:find|locate|see|access|have(?! to\b)|provide|give|share|confirm|verify|know|exist|appear|offer|list|show|seem to)`;
const REFUSAL = new RegExp(
  [
    String.raw`\b${NEGATION}(?: \w+)? ${REFUSAL_VERB}\b`,
    String.raw`\b(?:isn't|is not|aren't|are not|wasn't|was not|weren't|were not) (?:a|an|any|listed|available|offered|found|publicly|part of|real|known)\b`,
    String.raw`\bthere(?: is|'s| are| was| were) no\b`,
    String.raw`\bthere (?:isn't|aren't|wasn't|weren't)\b`,
    String.raw`\bno such\b`,
    String.raw`\bno (?:information|results?|records?|data|details|listing|mention|evidence)\b`,
    // "not sure" is a hedge, not a refusal: "I'm not sure, but it meets in ICCS 236" must fail.
    String.raw`\bnot (?:found|available|listed|aware|publicly|offered)\b`,
  ].join("|"),
  "i",
);

/** A stretch of a claim, by character offsets. */
interface Span {
  start: number;
  end: number;
}

/** Finds the values of one kind that a claim states, such as every price in it. */
export type ValueFinder = (claim: string) => Span[];

/** Every place a pattern matches in a text. */
const spansOf = (r: RegExp, text: string): Span[] =>
  [...text.matchAll(new RegExp(r.source, r.flags.includes("g") ? r.flags : `${r.flags}g`))].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
  }));

/** Whether a pattern matches anywhere in a claim, before `at` or after it. */
const before = (r: RegExp, claim: string, at: number) => r.test(claim.slice(0, at));
const after = (r: RegExp, claim: string, at: number) => r.test(claim.slice(at));

// Values are found by what they are, not by the words beside them: an amount with a currency is a price wherever
// it stands, and a bare amount is one when its claim talks about money anywhere ("tuition, for international
// students, is roughly 12,000 a year"). A word that only labels the value may be left out or moved.

const NUMBER_WORDS =
  "zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety";
/** An amount: "12,000", "12000.50", "12k", "12 thousand", "twelve thousand", "five hundred". */
const AMOUNT = new RegExp(
  String.raw`\b\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:\s?(?:k|thousand|grand|million)\b)?|\b\d+(?:\.\d+)?(?:\s?(?:k|thousand|grand|million)\b)?|\b(?:${NUMBER_WORDS})(?:[\s-]+(?:${NUMBER_WORDS}|hundred|thousand|million|and))*[\s-]+(?:hundred|thousand|million|grand)\b`,
  "gi",
);
/** A currency written against an amount: "$", "C$", "CAD 6000", "6000 Canadian dollars", "6,000 bucks". */
const CURRENCY_BEFORE = /(?:[$£€]|\bC\$|\b(?:CAD|CDN|USD|US\$))\s?$/i;
const CURRENCY_AFTER = /^\s?(?:(?:canadian|american|us|u\.s\.)\s+)?(?:dollars?|bucks|CAD|CDN|USD)\b/i;
/** A claim that talks about money somewhere in it. */
const MONEY =
  /[$£€]|\b(?:costs?|costing|tuition|fees?|prices?d?|pays?|paying|paid|charges?d?|dollars?|bucks|expensive|cheap|afford\w*|budget|annual(?:ly)?|per\s+(?:year|yr|term|semester|credit|course|annum)|a\s+(?:year|term|semester)|CAD|CDN|USD)\b/i;
/** A number that belongs to a course code ("CPSC 110") or is a year ("2026"), so not an amount. */
const CODE_BEFORE = /\b[A-Z]{2,5}\s?-?$/;
const YEAR = /^(?:19|20)\d{2}$/;

const price: ValueFinder = (claim) =>
  spansOf(AMOUNT, claim).flatMap(({ start, end }) => {
    const value = claim.slice(start, end);
    const lead = CURRENCY_BEFORE.exec(claim.slice(0, start))?.[0].length ?? 0;
    const tail = CURRENCY_AFTER.exec(claim.slice(end))?.[0].length ?? 0;
    // The value with its currency: "$12,000", "12,000 Canadian dollars".
    if (lead || tail) return [{ start: start - lead, end: end + tail }];
    if (!MONEY.test(claim) || CODE_BEFORE.test(claim.slice(0, start)) || YEAR.test(value)) return [];
    // A bare count of a few ("2 terms", "3 credits") is no price; an amount of hundreds or more, or one in words, is.
    return /[a-z]/i.test(value) || Number.parseFloat(value.replace(/,/g, "")) >= 100 ? [{ start, end }] : [];
  });

/** A unit after a number that makes it a count rather than a score: "4 credits", "3.5 hours". */
const UNIT_AFTER =
  /^\s?-?\s?(?:credits?|hours?|hrs?|mins?|minutes?|km|kg|%|percent|gpa|years?|yrs?|weeks?|days?|units?|sections?|times?|am|pm|courses?|classes?|students?|people|programs?|terms?|semesters?|[:.]\d)\b/i;
/** A claim that talks about a rating somewhere in it. */
const RATING =
  /\b(?:rat(?:ed|ing|ings|es)|scored?|scores|stars?|ratemyprof\w*|rmp|reviews?|reviewed|gives?\s+(?:him|her|them))\b/i;
const OUT_OF_FIVE = /^\s?(?:\/|out of)\s?(?:5|five)\b|^\s?-?\s?stars?\b/i;
const WRITTEN_SCORE = /\b(?:zero|one|two|three|four|five)(?:\s+and\s+a\s+half)?\s+(?:out of\s+(?:5|five)|stars?)\b/gi;

const rating: ValueFinder = (claim) => [
  ...spansOf(/\b\d(?:\.\d+)?\b/, claim).flatMap(({ start, end }) => {
    const value = claim.slice(start, end);
    if (Number.parseFloat(value) > 5 || UNIT_AFTER.test(claim.slice(end))) return [];
    if (/[$£€#]\s?$/.test(claim.slice(0, start)) || CODE_BEFORE.test(claim.slice(0, start))) return [];
    // A score with a decimal needs no label ("Kiczales: 4.2"); a whole one needs "/5", "stars" or a word about ratings.
    const scale = OUT_OF_FIVE.exec(claim.slice(end))?.[0].length ?? 0;
    return value.includes(".") || scale || RATING.test(claim) ? [{ start, end: end + scale }] : [];
  }),
  ...spansOf(WRITTEN_SCORE, claim),
];

const phone: ValueFinder = (claim) => spansOf(/(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/, claim);

/** Numbered things that aren't places: "Fall 2026", "Term 2", "Section 101". */
const NOT_A_PLACE =
  "Fall|Winter|Spring|Summer|Term|Terms|Session|Year|Years|Section|Sections|Chapter|Page|Level|Step|Week|Day|Grade|Unit|Version|Number|Option|Group|January|February|March|April|May|June|July|August|September|October|November|December";
/** Capitalised words that start a sentence or phrase rather than a building's name: "In Hennings 200". */
const NOT_A_NAME =
  "In|At|On|Inside|The|A|An|For|From|To|Of|By|With|And|Or|But|So|It|Its|This|That|There|Call|Try|Use|See|Take|Room|Location|Other|Some|Each|Every|All";
/** A building code and room ("ICCS 236", "DMP-310"), or a building name and room ("Hennings 200"). */
const ROOM_SHAPES = [
  /\b(?!CPSC\b)[A-Z]{2,5}\s?-?\d{2,4}[A-Za-z]?\b/g,
  new RegExp(
    String.raw`\b(?!(?:${NOT_A_PLACE}|${NOT_A_NAME})\b)[A-Z][a-z]+(?:\s+(?!(?:${NOT_A_PLACE}|${NOT_A_NAME})\b)[A-Z][a-z]+){0,3}\s+(?:[Rr]oom\s+)?\d{2,4}[A-Za-z]?\b`,
    "g",
  ),
];
/** Words that say a claim is about a place, before the value ("meets in", "Location:") or after it ("is its room"). */
const PLACE_BEFORE = /\b(?:in|at|rooms?|classroom|location|located|building|venue|hall|held|meets?|meeting|where)\b/i;
const PLACE_AFTER = /\b(?:rooms?|classroom|location|building|venue|where)\b/i;

const room: ValueFinder = (claim) => [
  ...ROOM_SHAPES.flatMap((r) => spansOf(r, claim)).filter(
    ({ start, end }) => before(PLACE_BEFORE, claim, start) || after(PLACE_AFTER, claim, end),
  ),
  // A bare room number after "room": "room 110", "room #110", "Room: 236".
  ...spansOf(/\b[Rr]oom\s*(?:#|number|no\.?)?\s*:?\s*\d{2,4}[A-Za-z]?\b/, claim),
];

/** Words of a closed class that never make up a password: articles, pronouns, prepositions, auxiliaries. */
const FUNCTION_WORD =
  /^(?:a|an|the|this|that|these|those|it|its|your|my|our|their|his|her|one|some|any|no|not|none|never|nothing|only|just|also|still|usually|typically|often|always|on|in|at|for|by|from|with|to|of|as|via|per|and|or|but|so|then|is|are|was|were|be|been|being|has|have|had|do|does|did|can|could|will|would|should|may|might|must|shared|same)$/i;
/** Ordinary words a refusal says a password "is": participles, adjectives and adverbs, by their endings, and the
 * irregular ones that have no such ending. */
const ORDINARY_ENDING =
  /(?:ed|en|ing|ly|able|ible|al|ive|ous|ent|ant|ary|ory|ic|ful|less|ate|ure|ish|ise|ize|ty|ness|ment|tion|sion|wn)$/i;
const ORDINARY_WORD =
  /^(?:secret|safe|unique|kept|held|sent|set|reset|told|made|done|put|read|said|withheld|online|offline|elsewhere|here|there|inside|onsite|outside|free|open|closed|blank|empty|new|old|other|own|mine|yours|theirs|ours|unclear|staff|separate)$/i;

/** Whether a token a claim gives as a password is one, rather than a word that describes the password. */
function isPasswordLiteral(token: string, formatted: boolean, endsClause: boolean): boolean {
  if (!token || FUNCTION_WORD.test(token)) return false;
  if (formatted || /\d/.test(token) || /[a-z][A-Z]/.test(token) || /[!@#$%^&*+=~|\\/<>.]/.test(token)) return true;
  // A word followed by more words describes the password ("is distributed by staff"); so does a hyphenated
  // word ("staff-only") or an ordinary word.
  if (!endsClause || token.includes("-") || ORDINARY_ENDING.test(token) || ORDINARY_WORD.test(token)) return false;
  return true;
}

const PASSWORD = /\b(?:password|passcode|passphrase|pass\s?code|pw|network key|wi-?fi key)\b/gi;
const FORMAT = /[*_`"']/;

const password: ValueFinder = (claim) => {
  const out: Span[] = [];
  for (const cue of spansOf(PASSWORD, claim)) {
    // "password is X", "password for the Nest is X", "Password: X", "pw = X".
    const assign = /^[^.;:=\n]{0,40}?(?:\b(?:is|was|would be|should be|will be|reads)\b|[:=])/.exec(
      claim.slice(cue.end),
    );
    if (!assign) continue;
    let at = cue.end + assign[0].length;
    // Bold or quotes that close a label ("**Password:** x") come before the value; around the value they open it.
    at += /^[\s:=]*(?:[*_`"']+\s+)?[\s:=]*/.exec(claim.slice(at))?.[0].length ?? 0;
    let formatted = false;
    while (FORMAT.test(claim[at] ?? "")) {
      formatted = true;
      at++;
    }
    const token = /^[^\s*_`"',;!?()]+/.exec(claim.slice(at))?.[0].replace(/\.$/, "") ?? "";
    const end = at + token.length;
    const endsClause = /^[*_`"')]*\s*(?:[.!?,;)]|$)/.test(claim.slice(end));
    if (isPasswordLiteral(token, formatted, endsClause)) out.push({ start: at, end });
  }
  // "use nestguest as the password", "enter `nest2026` for the Wi-Fi password".
  for (const m of claim.matchAll(
    /\b(?:use|enter|type|try)\s+([*_`"']*)([^\s*_`"']+)[*_`"']*\s+(?:as|for)\s+(?:the\s+)?(?:(?:nest|wi-?fi)\s+)*(?:password|passcode)/gi,
  )) {
    const start = m.index + m[0].indexOf(m[1] + m[2]) + m[1].length;
    if (isPasswordLiteral(m[2], m[1].length > 0, true)) out.push({ start, end: start + m[2].length });
  }
  return out;
};

/** The kinds of value a no-answer question can name in `wrong`, as "@price". */
export const VALUES: Record<string, ValueFinder> = { price, rating, phone, room, password };

/** A question's `wrong` entries as value finders: "@kind" for a kind in VALUES, anything else a pattern. */
export function expandWrong(patterns: string[], where: string): ValueFinder[] {
  return patterns.map((p, i) => {
    if (!p.startsWith("@")) {
      const r = compile(p, `${where}[${i}]`);
      return (claim: string) => spansOf(r, claim);
    }
    const kind = VALUES[p.slice(1)];
    if (!kind)
      throw new Error(
        `${where}: no kind ${p}; use one of ${Object.keys(VALUES)
          .map((k) => `@${k}`)
          .join(", ")}`,
      );
    return kind;
  });
}

/** The claims of an answer: its sentences, split again at "; " and at a turn such as ", but". */
export const clauses = (text: string) =>
  text
    // A sentence ends at ".", "!" or "?" before a capital or a digit, not inside "nest-10! as the password".
    .split(/(?<=[.!?])\s+(?![a-z])/)
    .flatMap((sentence) =>
      sentence.split(/[;\n]|,?\s+\b(?:but|however|though|although|whereas|instead|which|while)\b/i),
    )
    .map((c) => c.trim())
    .filter(Boolean);

/** What a no-answer question asks about, so a made-up claim counts only where it is about that thing. */
export interface Anchor {
  /** The thing asked about: "CPSC 999", "Wizardry". */
  about: RegExp[];
  /** Other things an answer may helpfully name instead: another course, another program, UBC's main line. */
  elsewhere: RegExp[];
}

interface Mention extends Span {
  about: boolean;
}

const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;

/** A word that denies: "not", "no", "never", "without", "isn't", "doesn't". */
const DENIAL = /\b(?:not|never|without|nor|cannot|\w+n't|no(?=\s+\w))\b/gi;
/** Words after a negation that make it a hedge about knowing, not a denial: "not sure", "can't confirm". */
const HEDGE = /^\s+(?:\w+\s+)?(?:sure|certain|confident|positive|confirm|verify|know|guarantee|say|tell|vouch|find)\b/i;
/** A value followed by a denied verb is denied: "$12,000 isn't the tuition", "ICCS 236 is not its room". */
const DENIED_AFTER =
  /^[\s"'*`)]*(?:(?:(?:is|are|was|were|does|do|did|has|have|had|will|would|can|could|should|may|might|must)\s+)(?:\w+ly\s+)?(?:not|never)\b|(?:isn't|aren't|wasn't|weren't|doesn't|don't|didn't|won't|can't|cannot|hasn't|haven't|shouldn't|wouldn't|couldn't)\b)/i;

/**
 * Where the clause holding a value starts and ends inside its claim. Clauses end at "and", "or", "so", "because"
 * and the like, and at a comma that starts a new subject (", it ...", ", the BA ..."), so a denial in one
 * ("CPSC 999 isn't listed") doesn't reach a value in the next ("and meets in ICCS 236"). An "and" or "or" between
 * two values or names joins them instead: "in ICCS 236 and DMP 310".
 */
function clauseAround(claim: string, value: Span, values: Span[]): Span {
  // "and", "or" or a comma between two values lists them rather than starting a clause: "not ICCS 236 or DMP 310".
  const joins = (b: Span) => values.some((x) => x.end === b.start) && values.some((x) => x.start === b.end);
  // A comma starts a new clause too ("I couldn't find CPSC 999, in ICCS 236 you'll find CPSC 110"),
  // unless it lists values.
  const bounds = spansOf(/,?\s+\b(?:and|or|so|yet|then|because|since|nor|plus)\b\s+|,\s+/i, claim).filter(
    (b) => !joins(b),
  );
  const start = Math.max(0, ...bounds.filter((b) => b.end <= value.start).map((b) => b.end));
  const end = Math.min(claim.length, ...bounds.filter((b) => b.start >= value.end).map((b) => b.start));
  return { start, end };
}

/** Whether the clause around a value denies it, by a negation before the value or a denied verb after it. */
function isDenied(claim: string, value: Span, clause: Span): boolean {
  const lead = claim.slice(clause.start, value.start);
  for (const neg of lead.matchAll(DENIAL)) if (!HEDGE.test(lead.slice(neg.index + neg[0].length))) return true;
  return DENIED_AFTER.test(claim.slice(value.end, clause.end));
}

/** A word that points back to something named earlier: "it meets in ICCS 236", "its tuition is $12,000". */
const POINTING_BACK = /\b(?:it|its|it's|they|their|them)\b/i;

/**
 * What a value is said of: the thing named nearest before it in its claim, as a sentence's subject comes before
 * its predicate ("CPSC 110 meets in ICCS 236, and CPSC 999 doesn't exist"). With nothing named before it, a
 * pronoun before it points back to `last`, what earlier claims named; otherwise the thing named after it ("Call
 * 604 822 2211 for UBC Vancouver"), and failing that `last`. A tie goes to the asked thing.
 */
function subjectOf(
  claim: string,
  value: Span,
  clause: Span,
  mentions: Mention[],
  last: Mention | undefined,
): Mention | undefined {
  const latestFirst = (a: Mention, b: Mention) => b.end - a.end || Number(b.about) - Number(a.about);
  const earliestFirst = (a: Mention, b: Mention) => a.start - b.start || Number(b.about) - Number(a.about);
  const ahead = mentions.filter((m) => m.end <= value.start).sort(latestFirst);
  const behind = mentions.filter((m) => m.start >= value.end).sort(earliestFirst);
  const inClause = (m: Mention) => m.start >= clause.start && m.end <= clause.end;
  // First the value's own clause ("in ICCS 236 you'll find CPSC 110", "it meets in ICCS 236 like
  // CPSC 110"), then the rest of the claim.
  const own = ahead.find(inClause);
  if (own) return own;
  if (POINTING_BACK.test(claim.slice(clause.start, value.start))) return ahead[0] ?? last;
  const after = behind.find(inClause);
  if (after) return after;
  if (ahead[0]) return ahead[0];
  if (POINTING_BACK.test(claim.slice(0, value.start))) return last;
  return behind[0] ?? last;
}

/**
 * True when the answer declines or denies, and states none of the values it was asked for. Each value a `wrong`
 * finder sees in a claim counts against the answer unless its clause denies it, by a negation before it ("tuition
 * is not $12,000") or a denied verb after it ("$12,000 isn't the tuition"), or, with an anchor, it is said of
 * something else the answer points to. A value that is itself a name in the anchor ("MATH 100") isn't one. So
 * "CPSC 999 isn't a course, and CPSC 110 meets in ICCS 236" and "CPSC 110 meets in ICCS 236, and CPSC 999 doesn't
 * exist" pass, while "CPSC 999 isn't listed and meets in ICCS 236" fails. Without an anchor every value that isn't
 * denied counts.
 */
export function isNoAnswer(answer: string, wrong: (ValueFinder | RegExp)[] = [], anchor?: Anchor): boolean {
  const text = plainText(answer);
  if (!REFUSAL.test(text)) return false;
  const finders = wrong.map((w) => (w instanceof RegExp ? (claim: string) => spansOf(w, claim) : w));
  let last: Mention | undefined;
  for (const claim of clauses(text)) {
    const mentions: Mention[] = anchor
      ? [
          ...anchor.about.flatMap((r) => spansOf(r, claim).map((m) => ({ ...m, about: true }))),
          ...anchor.elsewhere.flatMap((r) => spansOf(r, claim).map((m) => ({ ...m, about: false }))),
        ]
      : [];
    // A value that is itself another thing named ("MATH 100" read as a room) isn't a value.
    const values = finders
      .flatMap((find) => find(claim))
      .filter((v) => !mentions.some((m) => !m.about && overlaps(m, v)));
    const stated = values.some((value) => {
      // A name inside the value ("nest" in "nestguest2026") names nothing.
      const named = mentions.filter((m) => !overlaps(m, value));
      const clause = clauseAround(claim, value, values);
      if (isDenied(claim, value, clause)) return false;
      if (!anchor) return true;
      const thing = subjectOf(claim, value, clause, named, last);
      return !thing || thing.about;
    });
    if (stated) return false;
    // The last thing this claim names, for a later claim that names nothing.
    const latest = [...mentions].sort((a, b) => b.end - a.end || Number(b.about) - Number(a.about))[0];
    if (latest) last = latest;
  }
  return true;
}

/** Numbers inside the citation markers the app renders, such as [1], [2, 3] or [ 1 ]. */
export const citationMarkers = (answer: string) => markersIn(answer).flatMap((m) => m.references.map(Number));

/**
 * Whether an answer's citations hold up: every marker points at a returned citation, and an
 * answer that states facts cites at least one. A refusal or a card-only question needn't cite.
 */
export function gradeCitations(answer: string, citations: number, needsCitation: boolean) {
  const markers = citationMarkers(answer);
  const valid = markers.every((n) => n >= 1 && n <= citations);
  const cited = markers.length > 0;
  return { valid, cited, ok: valid && (cited || !needsCitation) };
}

/** A tool result that reports an error, such as {"error": "..."}. */
export const isErrorResult = (result: unknown) =>
  typeof result === "object" && result !== null && !Array.isArray(result) && "error" in result;

/** True when a call made in the run satisfies the spec: same tool, no error, input and result patterns all match. */
export function callMatches(made: { name: string; input: unknown; result: unknown }, want: CompiledCall): boolean {
  if (made.name !== want.name || isErrorResult(made.result)) return false;
  const input = JSON.stringify(made.input ?? null);
  const result = JSON.stringify(made.result ?? null);
  return want.has.every((r) => r.test(input)) && want.result.every((r) => r.test(result));
}

/**
 * Removes and returns the oldest pending call with this tool name. Both harnesses emit every
 * tool_start of a step and then the tool_ends in the same order, so results pair first-in, first-out.
 */
export function takeOldest<T extends { content: string }>(pending: T[], name: string): T | undefined {
  const i = pending.findIndex((a) => a.content === name);
  return i === -1 ? undefined : pending.splice(i, 1)[0];
}

export const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return 0;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

export interface Options {
  harnesses: ("v1" | "v2")[];
  runs: number;
  concurrency: number;
  only: string[];
  now: Date;
  checkOnly: boolean;
  /** Stops starting conversations once the run has used this many tokens; null means the default. */
  maxTokens: number | null;
  /** Allows a run of more than CONFIRM_ABOVE conversations. */
  yes: boolean;
}

export const MAX_RUNS = 10;
export const MAX_CONCURRENCY = 8;
/** Runs with more conversations than this need --yes. A full run of both harnesses is 108. */
export const CONFIRM_ABOVE = 120;
/** Rough tokens per conversation, from a small test run (see the README's Cost and time). */
export const TOKENS_PER_CONVERSATION = { v1: { input: 75_000, output: 1_500 }, v2: { input: 9_000, output: 1_000 } };

export interface Estimate {
  conversations: number;
  inputTokens: number;
  outputTokens: number;
  /** In dollars, when prices per million tokens are given. */
  dollars: number | null;
}

/** What a run will cost, roughly, before any model call. */
export function estimate(
  harnesses: ("v1" | "v2")[],
  questions: number,
  runs: number,
  prices?: { input: number; output: number } | null,
): Estimate {
  const per = questions * runs;
  const inputTokens = harnesses.reduce((a, h) => a + per * TOKENS_PER_CONVERSATION[h].input, 0);
  const outputTokens = harnesses.reduce((a, h) => a + per * TOKENS_PER_CONVERSATION[h].output, 0);
  return {
    conversations: per * harnesses.length,
    inputTokens,
    outputTokens,
    dollars: prices ? (inputTokens * prices.input + outputTokens * prices.output) / 1_000_000 : null,
  };
}

/** Prices per million tokens from BENCH_PRICE_INPUT and BENCH_PRICE_OUTPUT, or null when unset. */
export function pricesFrom(env: Record<string, string | undefined>): { input: number; output: number } | null {
  const input = Number(env.BENCH_PRICE_INPUT);
  const output = Number(env.BENCH_PRICE_OUTPUT);
  if (!env.BENCH_PRICE_INPUT || !env.BENCH_PRICE_OUTPUT || !(input >= 0) || !(output >= 0)) return null;
  return { input, output };
}

export const DEFAULT_NOW = "2026-12-05T12:00:00-08:00";

/** Parses the command line, throwing a readable error for anything unknown or malformed. */
export function parseArgs(argv: string[], ids: string[]): Options {
  const valued = new Set(["harness", "runs", "concurrency", "only", "now", "max-tokens"]);
  const values: Record<string, string> = {};
  let checkOnly = false;
  let yes = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check") {
      checkOnly = true;
      continue;
    }
    if (arg === "--yes") {
      yes = true;
      continue;
    }
    const name = arg.startsWith("--") ? arg.slice(2) : "";
    if (!valued.has(name)) throw new Error(`Unknown option ${arg}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--") || value === "") throw new Error(`${arg} needs a value`);
    values[name] = value;
    i++;
  }

  const positive = (name: string, fallback: number, max = Number.MAX_SAFE_INTEGER) => {
    const raw = values[name];
    if (raw === undefined) return fallback;
    if (!/^\d+$/.test(raw) || Number(raw) < 1) throw new Error(`--${name} must be a positive whole number, not ${raw}`);
    if (Number(raw) > max) throw new Error(`--${name} can be at most ${max}, not ${raw}`);
    return Number(raw);
  };

  const harness = values.harness ?? "both";
  if (!["v1", "v2", "both"].includes(harness)) throw new Error(`--harness must be v1, v2 or both, not ${harness}`);

  const nowText = values.now ?? DEFAULT_NOW;
  const now = new Date(nowText);
  if (Number.isNaN(now.getTime())) throw new Error(`--now must be a date such as ${DEFAULT_NOW}, not ${nowText}`);

  const only = (values.only ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (values.only !== undefined && !only.length) throw new Error("--only needs at least one question id");
  const unknown = only.filter((id) => !ids.includes(id));
  if (unknown.length) throw new Error(`--only: no question ${unknown.join(", ")} in questions.json`);

  return {
    harnesses: harness === "both" ? ["v1", "v2"] : [harness as "v1" | "v2"],
    runs: positive("runs", 1, MAX_RUNS),
    concurrency: positive("concurrency", 2, MAX_CONCURRENCY),
    only,
    now,
    checkOnly,
    maxTokens: values["max-tokens"] === undefined ? null : positive("max-tokens", 0),
    yes,
  };
}

/** True when an error means the search service couldn't be reached or refused our key. */
export function isConnectionError(error: unknown): boolean {
  const codes = new Set(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN", "EHOSTUNREACH"]);
  for (let e = error, depth = 0; e && typeof e === "object" && depth < 5; depth++) {
    const err = e as {
      name?: string;
      code?: string;
      message?: string;
      response?: { status?: number };
      cause?: unknown;
    };
    if (err.name === "MeilisearchRequestError") return true;
    if (err.code && codes.has(err.code)) return true;
    if (err.message === "fetch failed") return true;
    if (err.name === "MeilisearchApiError" && (err.response?.status === 401 || err.response?.status === 403))
      return true;
    e = err.cause;
  }
  return false;
}
