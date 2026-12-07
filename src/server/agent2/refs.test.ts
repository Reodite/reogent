import { expect, it } from "vitest";
import { CitationMap, CitationStream, looksLikeId, parseRef, work } from "./refs";

const map = () => {
  const m = new CitationMap();
  m.learn(
    {
      results: [
        { ref: "c:CPSC 110", title: "Computation, Programs, and Programming" },
        { ref: "d:doc/7", title: "Academic concession", url: "https://vancouver.calendar.ubc.ca/x" },
      ],
    },
    "search",
  );
  return m;
};

it("parses refs and rejects other bracketed text", () => {
  expect(parseRef("c:CPSC 110")).toEqual({ prefix: "c", id: "CPSC 110" });
  expect(parseRef("x:1")).toBeNull();
  expect(parseRef("note")).toBeNull();
});

it("numbers refs in order of first citation and drops unknown refs", () => {
  const m = map();
  expect(m.rewrite("A [d:doc/7]. B [c:CPSC 110, d:doc/7]. C [c:MATH 100]. D [see above].")).toBe(
    "A [1]. B [2, 1]. C . D [see above].",
  );
  expect(m.cited.map((c) => [c.index, c.label, c.source_url])).toEqual([
    [1, "Academic concession", "https://vancouver.calendar.ubc.ca/x"],
    [2, "CPSC 110 — Computation, Programs, and Programming", undefined],
  ]);
});

it("holds a marker split across stream chunks until it closes", () => {
  const s = new CitationStream(map());
  const out = ["Due Friday [d:d", "oc/7", "] and more [", "c:CPSC 110]."].map((d) => s.push(d)).join("") + s.flush();
  expect(out).toBe("Due Friday [1] and more [2].");
});

it("leaves bracketed text that only resembles a ref, but drops invented ids", () => {
  const m = map();
  expect(m.rewrite("Open [h:mm] daily, see [e:g] and [c:CPSC 999] or [d:doc/404] [u:plan].")).toBe(
    "Open [h:mm] daily, see [e:g] and  or  .",
  );
  expect(m.rewrite("Both [c:CPSC 110, h:mm].")).toBe("Both [1] (h:mm).");
  expect(m.cited).toHaveLength(1);
});

it("takes back numbers given after a mark", () => {
  const m = map();
  expect(m.rewrite("[d:doc/7]")).toBe("[1]");
  const mark = m.mark();
  expect(m.rewrite("[c:CPSC 110]")).toBe("[2]");
  m.rollback(mark);
  expect(m.cited.map((c) => c.index)).toEqual([1]);
  expect(m.rewrite("[c:CPSC 110] [d:doc/7]")).toBe("[2] [1]");
});

it("rewrites a bracket of several long refs instead of leaking them", () => {
  const m = new CitationMap();
  const refs = Array.from({ length: 4 }, (_, i) => `t:tuition|Bachelor of Science in Program ${i}|international|2026`);
  m.learn({ results: refs.map((ref, i) => ({ ref, title: `Tuition ${i}` })) }, "search");
  const marker = `[${refs.join(", ")}]`;
  expect(marker.length).toBeGreaterThan(160);
  expect(m.rewrite(`Fees ${marker}.`)).toBe("Fees [1, 2, 3, 4].");

  const streamed = new CitationMap();
  streamed.learn({ results: refs.map((ref, i) => ({ ref, title: `Tuition ${i}` })) }, "search");
  const s = new CitationStream(streamed);
  const chunks = [`Fees ${marker.slice(0, 100)}`, marker.slice(100, 200), marker.slice(200), "."];
  expect(chunks.map((c) => s.push(c)).join("") + s.flush()).toBe("Fees [1, 2, 3, 4].");
});

it("holds a stray [ only until a newline or the end, then sends it as written", () => {
  const s = new CitationStream(map());
  // A ref may still come anywhere in an open bracket, so it is held, but never past its line.
  expect(s.push("Array [")).toBe("Array ");
  expect(s.push("0 and more")).toBe("");
  expect(s.push("\nnext")).toBe("[0 and more\nnext");
  const t = new CitationStream(map());
  expect(t.push("Array [0 and more") + t.flush()).toBe("Array [0 and more");
});

it("reads course refs however the model spells them", () => {
  const m = map();
  expect(m.rewrite("A [c: CPSC 110]. B [c:cpsc 110]. C [c:CPSC110]. D [c:CPSC_V 110].")).toBe(
    "A [1]. B [1]. C [1]. D [1].",
  );
  expect(m.cited).toHaveLength(1);
});

/** Streams text through a fresh map in chunks of `size` characters. */
const streamed = (m: CitationMap, text: string, size: number) => {
  const s = new CitationStream(m);
  let out = "";
  for (let i = 0; i < text.length; i += size) out += s.push(text.slice(i, i + size));
  return out + s.flush();
};

it("keeps the words of a bracket that cites something and drops only invented refs", () => {
  const cases: [string, string][] = [
    ["See [c:CPSC 110, x:see the note].", "See [1] (x:see the note)."],
    ["See [c:CPSC 110, see the note; and page 3].", "See [1] (see the note, and page 3)."],
    ["See [c:CPSC 999, see the note].", "See ."],
    ["See [c:CPSC 999, d:doc/404].", "See ."],
    ["See [d:doc/7, c:CPSC 999, c:CPSC 110#grades].", "See [1, 2]."],
  ];
  for (const [text, want] of cases) {
    expect(map().rewrite(text)).toBe(want);
    for (const size of [1, 3, 7]) expect(streamed(map(), text, size)).toBe(want);
  }
});

it("reads only ids of each prefix's shape as refs", () => {
  for (const r of ["c:CPSC 110", "c:MATH 100A", "g:123", "g:sci-computer-science-major", "b:ICCS", "d:doc/7"])
    expect(looksLikeId(r)).toBe(true);
  for (const r of ["s:lib-302", "k:2026-09-08", "t:tuition|bsc|international|2026", "r:ICCS>DMP", "u:plan"])
    expect(looksLikeId(r)).toBe(true);
  for (const r of ["s: 24 seats", "c: 3 credits", "c:CPSC", "h:mm", "e:g", "b:note", "d:the page", "u:you", "t:fees"])
    expect(looksLikeId(r)).toBe(false);
  const m = map();
  const prose = "Room [s: 24 seats], worth [c: 3 credits], at [k: deadline] or [b:note].";
  expect(m.rewrite(prose)).toBe(prose);
  expect(streamed(m, prose, 4)).toBe(prose);
  expect(m.rewrite("[k:2026-09-08] [g:999] [s:lib-302]")).toBe("  ");
});

it("rewrites a bracket longer than any stream hold, whole or streamed, and never shows its refs", () => {
  const known = Array.from({ length: 300 }, (_, i) => `t:tuition|Program number ${i}|international|2026`);
  const learned = () => {
    const m = new CitationMap();
    m.learn({ results: known.map((ref, i) => ({ ref, title: `Tuition ${i}` })) }, "search");
    return m;
  };
  const marker = `[${known.join(", ")}]`;
  expect(marker.length).toBeGreaterThan(10_000);
  const all = `[${known.map((_, i) => i + 1).join(", ")}]`;
  expect(learned().rewrite(`Fees ${marker}.`)).toBe(`Fees ${all}.`);
  for (const size of [50, 997, 5000]) {
    const out = streamed(learned(), `Fees ${marker}.`, size);
    expect(out).not.toContain("t:");
    // A stream splits the bracket once it outgrows the hold, so the numbers may come in a few brackets.
    expect(out.replace(/\]\[/g, ", ")).toBe(`Fees ${all}.`);
  }
});

it("keeps text in a long streamed bracket and lets a long bracket without refs through", () => {
  const known = Array.from({ length: 200 }, (_, i) => `t:tuition|Program number ${i}|international|2026`);
  const m = new CitationMap();
  m.learn({ results: known.map((ref, i) => ({ ref, title: `Tuition ${i}` })) }, "search");
  const out = streamed(m, `Fees [${known.join(", ")}, see the note].`, 100);
  expect(out).not.toContain("t:");
  expect(out).toMatch(/\[see the note\]\.$|\(see the note\)\.$/);

  const prose = `Notes [k: ${"word ".repeat(1200)}] end.`;
  expect(streamed(map(), prose, 64)).toBe(prose);
});

/** A ref these tests cite, shown raw. */
const RAW_REF = /\b[cd]:|CPSC|doc\//;
/** Brackets that hold no ref, which every path keeps as written. */
const PROSE = "See [see note], array[0] and [1, 2].";

/** Checks a text's rewrite and its stream in chunks of 1, 3 and the whole text: `want` when given, raw-free always. */
const expectRawFree = (text: string, want?: string) => {
  const outs = [map().rewrite(text), ...[1, 3, text.length].map((size) => streamed(map(), text, size))];
  for (const out of outs) {
    expect(out).not.toMatch(RAW_REF);
    if (want !== undefined) expect(out).toBe(want);
  }
  return outs;
};

it("rewrites a bracket the answer ends without closing", () => {
  const cases: [string, string][] = [
    [`${PROSE} Take [c:CPSC 110`, `${PROSE} Take [1]`],
    [`${PROSE} Take [c:CPSC 110.`, `${PROSE} Take [1].`],
    [`${PROSE} Take [c:CPSC 110 first`, `${PROSE} Take [1] first`],
    [`${PROSE} Take [c:CPSC 110, d:doc/7, see the note`, `${PROSE} Take [1, 2] (see the note)`],
    // Refs the model stopped writing, or never read, are dropped.
    [`${PROSE} Take [c:CPSC 1`, `${PROSE} Take `],
    [`${PROSE} Take [d:doc/`, `${PROSE} Take `],
    [`${PROSE} Take [c:MATH 999 first`, `${PROSE} Take  first`],
    [`${PROSE} Take [c:`, `${PROSE} Take `],
  ];
  for (const [text, want] of cases) expectRawFree(text, want);
  // An unclosed bracket that doesn't open with a ref prefix is prose.
  expect(streamed(map(), "Note [x:later", 3)).toBe("Note [x:later");
  expect(map().rewrite("Note [see later")).toBe("Note [see later");
});

it("rewrites a bracket a newline cuts short", () => {
  expectRawFree(`Take [c:CPSC 110\n${PROSE}`, `Take [1]\n${PROSE}`);
  expectRawFree(`Take [c:CPSC 110, see the note\nNext [d:doc/7].`, `Take [1] (see the note)\nNext [2].`);
  expectRawFree(`Take [d:doc/\n${PROSE}`, `Take \n${PROSE}`);
  expect(map().rewrite("A [k: deadline]\n[x:later\nB")).toBe("A [k: deadline]\n[x:later\nB");
});

it("rewrites a bracket a second [ cuts short", () => {
  expectRawFree(`Take [c:CPSC 110 [d:doc/7] and ${PROSE}`, `Take [1] [2] and ${PROSE}`);
  expectRawFree(`Take [c:CPSC 1 [see note] then`, `Take  [see note] then`);
  expectRawFree(`Take [c:CPSC 110, [d:doc/7 array[0]`, `Take [1] [2] array[0]`);
});

it("rewrites a bracket past the stream hold with no separator to cut at", () => {
  const words = "word ".repeat(1000).trim();
  for (const end of ["]", "\n", ""]) {
    const [rewritten, ...streams] = expectRawFree(`${PROSE} Take [c:CPSC 110 ${words}${end} done.`);
    expect(rewritten).toBe(
      end === "]" ? `${PROSE} Take [1] (${words}) done.` : `${PROSE} Take [1] ${words}${end} done.`,
    );
    for (const out of streams) {
      expect(out.startsWith(`${PROSE} Take [1]`)).toBe(true);
      expect(out.match(/word/g)).toHaveLength(1000);
      // A chunked stream sends the words as a bracket of their own once they outgrow the hold.
      expect(out).toMatch(new RegExp(`word${end === "]" ? "[)\\]]" : end} done\\.$`));
    }
  }
});

it("rewrites a bracket past the stream hold whose text before the cut holds no ref", () => {
  const words = "word ".repeat(1000).trim();
  for (const end of ["]", "\n", ""]) {
    const text = `${PROSE} Notes [k: note, ${words}, d:doc/7, c:CPSC 999${end} done.`;
    const [rewritten, ...streams] = expectRawFree(text);
    expect(rewritten).toBe(`${PROSE} Notes [1] (k: note, ${words})${end === "]" ? "" : end} done.`);
    for (const out of streams) {
      expect(out).toContain("k: note,");
      expect(out.match(/word/g)).toHaveLength(1000);
      // Whole, the bracket reads as the rewrite does; in chunks the words go out as written and the refs after.
      expect(out).toMatch(new RegExp(`(?:word\\)|word\\]\\[1\\])${end === "]" ? "" : end} done\\.$`));
    }
  }
  // Long text in a bracket with no ref still goes out as written.
  const prose = `Notes [k: note, ${words}; more] end.`;
  expect(map().rewrite(prose)).toBe(prose);
  for (const size of [1, 3, prose.length]) expect(streamed(map(), prose, size)).toBe(prose);
});

it("rewrites refs that follow prose inside a bracket", () => {
  const cases: [string, string][] = [
    ["Take [note, c:CPSC 110] first.", "Take [1] (note) first."],
    ["Take [see c:CPSC 110] first.", "Take [1] (see) first."],
    ["Take [e.g. d:doc/abc; c:CPSC 110] first.", "Take [1] (e.g.) first."],
    ["Take [see c:CPSC 110 and d:doc/7 for both] first.", "Take [1, 2] (see and for both) first."],
    ["Take [see c:CPSC 999 here] first.", "Take  first."],
    ["Take [c:CPSC 999 first].", "Take ."],
  ];
  for (const [text, want] of cases) expectRawFree(text, want);
  // Brackets with no ref in them stay as written, whole and streamed.
  for (const prose of [PROSE, "Open [see h:mm, e:g] or [k: deadline] or [s: 24 seats]."]) expectRawFree(prose, prose);
});

it("rewrites refs that follow prose in a bracket cut short", () => {
  const cases: [string, string][] = [
    [`${PROSE} Take [note, c:CPSC 110`, `${PROSE} Take [1] (note)`],
    [`${PROSE} Take [see c:CPSC 110 first`, `${PROSE} Take [1] (see) first`],
    [`${PROSE} Take [e.g. d:doc/abc; c:CPSC 110\nNext`, `${PROSE} Take [1] (e.g.)\nNext`],
    [`${PROSE} Take [see c:CPSC 110 [d:doc/7] then`, `${PROSE} Take [1] (see) [2] then`],
    // A ref the model stopped writing after prose goes too, and with it the words that pointed at it.
    [`${PROSE} Take [see c:CPSC 1`, `${PROSE} Take `],
    [`${PROSE} Take [see d:doc/`, `${PROSE} Take `],
  ];
  for (const [text, want] of cases) expectRawFree(text, want);
  expect(map().rewrite("Note [see later")).toBe("Note [see later");
});

it("rewrites a ref after long prose in a bracket past the stream hold", () => {
  const words = "word ".repeat(1000).trim();
  for (const end of ["]", "\n", ""]) {
    const text = `${PROSE} Notes [see ${words} c:CPSC 110 and d:doc/abc${end} done.`;
    const [rewritten, ...streams] = expectRawFree(text);
    expect(rewritten).toContain("[1]");
    for (const out of streams) {
      expect(out).toContain("[1]");
      expect(out.match(/word/g)).toHaveLength(1000);
    }
  }
});

it("drops refs the model stopped writing in closed brackets too", () => {
  const cases: [string, string][] = [
    ["Take [c:CPSC 1].", "Take ."],
    ["Take [c:CPSC 110, c:CPSC 1].", "Take [1]."],
    ["Take [see c:CPSC 1].", "Take ."],
    ["Take [d:doc/].", "Take ."],
    ["Take [c:CPSC 1, see the note].", "Take ."],
  ];
  for (const [text, want] of cases) expectRawFree(text, want);
  // Past the stream hold, whole and streamed. (Unclosed, "c:CPSC 1 done." would read as prose, like "c:CPSC 1 echo".)
  const words = "word ".repeat(1000).trim();
  for (const end of ["]", "\n"]) expectRawFree(`Take [${words}, c:CPSC 1${end} done.`);
  for (const end of ["]", "\n"]) expectRawFree(`Take [c:CPSC 110, ${words} c:CPSC 1${end} done.`);
  // Prose that only opens like a ref stays, closed as well as cut short.
  for (const prose of ["Take [c:CPSC 1 echo].", "It's [c: 3 credits].", "Open [h:mm] or [e:g] or [b:note]."]) {
    expect(map().rewrite(prose)).toBe(prose);
    for (const size of [1, 3, prose.length]) expect(streamed(map(), prose, size)).toBe(prose);
  }
});

it("reads a bracket of words and refs by one rule, whatever their order", () => {
  // The rule (CitationMap.rewriteParts): known refs become numbers, other refs go, and the words are notes that
  // follow the numbers in parentheses; with no number left the whole bracket goes. A bracket cut short ends at
  // its last ref, and the words after that ref follow as plain text.
  const cases: [string, string][] = [
    // Words before, after and on both sides of a ref that goes, closed and cut short.
    ["Take [see c:CPSC 1] next.", "Take  next."],
    ["Take [c:CPSC 1, see] next.", "Take  next."],
    ["Take [see c:CPSC 999, also] next.", "Take  next."],
    ["Take [e.g. d:doc/; see p. 3] next.", "Take  next."],
    ["Take [see c:CPSC 1\nnext.", "Take \nnext."],
    ["Take [see c:CPSC 999 first\nnext.", "Take  first\nnext."],
    // The same words beside a ref that is cited.
    ["Take [see c:CPSC 110] next.", "Take [1] (see) next."],
    ["Take [c:CPSC 110, see] next.", "Take [1] (see) next."],
    ["Take [see c:CPSC 110, also] next.", "Take [1] (see, also) next."],
    ["Take [e.g. d:doc/7; see p. 3] next.", "Take [1] (e.g., see p. 3) next."],
    ["Take [see c:CPSC 110\nnext.", "Take [1] (see)\nnext."],
    ["Take [see c:CPSC 110 first\nnext.", "Take [1] (see) first\nnext."],
    // Several refs, some cited and some not, with words between them.
    ["Take [see c:CPSC 999 and d:doc/7, or c:CPSC 1] next.", "Take [1] (see and, or) next."],
    ["Take [c:CPSC 1, d:doc/7 (p. 3); c:CPSC 110 too!] next.", "Take [1, 2] ((p. 3), too!) next."],
  ];
  for (const [text, want] of cases) expectRawFree(text, want);
  // An id the model stopped writing counts as one only at the end of a part or before another ref: followed by a
  // word, it reads as prose ("c:CPSC 1 echo"), so the bracket holds no ref and stays as written.
  const prose = "Take [c:CPSC 1 see] next.";
  expect(map().rewrite(prose)).toBe(prose);
  for (const size of [1, 3, prose.length]) expect(streamed(map(), prose, size)).toBe(prose);
});

it("reads generated brackets of words and refs by that rule, whole and streamed", () => {
  // A small seeded generator, so a failure names a case that can be run again.
  let seed = 7;
  /** mulberry32: a whole number below n. */
  const rand = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * n);
  };
  const pick = <T>(xs: T[]) => xs[rand(xs.length)];
  const WORDS = ["see", "e.g.", "the note", "and", "for both", "(p. 3)", "also:", "pages 3-4", "too!", "i.e."];
  const CITED = ["c:CPSC 110", "d:doc/7"];
  const UNREAD = ["c:MATH 999", "d:doc/404", "g:123"];
  const UNFINISHED = ["c:CPSC 1", "d:doc/"];
  type Token = { text: string; cited?: string; ref?: boolean };
  for (let n = 0; n < 400; n++) {
    const parts: Token[][] = Array.from({ length: 1 + rand(3) }, () => {
      const tokens: Token[] = [];
      for (let k = 1 + rand(4); k > 0; k--) {
        const kind = rand(4);
        if (kind === 0) tokens.push({ text: pick(WORDS) });
        else if (kind === 1) {
          const r = pick(CITED);
          tokens.push({ text: r, cited: r, ref: true });
        } else if (kind === 2) tokens.push({ text: pick(UNREAD), ref: true });
        // A stopped ref only at a part's end or before another ref, where it can be told from prose.
        else if (k === 1 || rand(2)) tokens.push({ text: pick(UNFINISHED), ref: true });
        else tokens.push({ text: pick(WORDS) });
      }
      // A stopped ref followed by a word reads as prose, so keep that pair out of the generated cases.
      for (let i = 0; i + 1 < tokens.length; i++)
        if (UNFINISHED.includes(tokens[i].text) && !tokens[i + 1].ref) tokens[i] = { text: pick(UNREAD), ref: true };
      return tokens;
    });
    const inner = parts.map((p) => p.map((t) => t.text).join(" ")).reduce((a, p) => a + pick([", ", "; ", ","]) + p);
    const anyRef = parts.some((p) => p.some((t) => t.ref));
    for (const closed of [true, false]) {
      const text = closed ? `Take [${inner}] next.` : `Take [${inner}\nnext.`;
      let want: string;
      if (!anyRef) want = text;
      else {
        const last = parts.length - 1;
        const lastRef = parts[last].findLastIndex((t) => t.ref);
        // Cut short, the words after the last ref of the last part follow the bracket.
        const after = !closed && lastRef !== -1 ? parts[last].slice(lastRef + 1) : [];
        const noteParts = parts.map((p, i) => (!closed && i === last && lastRef !== -1 ? p.slice(0, lastRef) : p));
        const cited = [...new Set(parts.flat().flatMap((t) => (t.cited ? [t.cited] : [])))];
        const nums = cited.map((r) => (r === parts.flat().find((t) => t.cited)?.cited ? 1 : 2));
        const notes = noteParts
          .map((p) =>
            p
              .filter((t) => !t.ref)
              .map((t) => t.text)
              .join(" "),
          )
          .filter(Boolean)
          .join(", ");
        const group = nums.length ? `[${nums.join(", ")}]${notes ? ` (${notes})` : ""}` : "";
        const tail = after.length ? ` ${after.map((t) => t.text).join(" ")}` : "";
        want = `Take ${group}${tail}${closed ? " next." : "\nnext."}`;
      }
      const outs = [map().rewrite(text), ...[1, 3, 7].map((size) => streamed(map(), text, size))];
      for (const out of outs) expect(out, text).toBe(want);
      if (anyRef) for (const out of outs) expect(out, text).not.toMatch(/\b[cdg]:/);
    }
  }
});

it("keeps prose that opens like a ref in a bracket cut short", () => {
  // Only a well-formed ref, or one the model stopped writing ("c:CPSC 1"), is dropped from a cut-off bracket.
  // Words after a prefix that no id could start with stay, so "[c:CPSC 1 echo" also stays as written.
  for (const text of [
    "Times are [h:mm format\nNext",
    "A [k: deadline",
    "Answer [c: 3 credits\nok",
    "See [b:note",
    "[e:g later",
    "Use [s: 24 seats] or [s: 24 seats",
    "Take [c:CPSC 1 echo",
  ]) {
    expect(map().rewrite(text)).toBe(text);
    for (const size of [1, 3, text.length]) expect(streamed(map(), text, size)).toBe(text);
  }
});

it("reads each character of long brackets a bounded number of times, whole and streamed", () => {
  // Counted, not timed: `work` sums the characters the rewriter reads, so the bound holds on a busy machine and
  // fails only when the algorithm reads more. A ref is looked for at most once per character, over a window of
  // at most LEAD_MAX (512) characters, so a pass reads under 3 × 512 characters per character of input.
  const known = Array.from({ length: 300 }, (_, i) => `t:tuition|Program ${i}|international|2026`);
  const m = () => {
    const out = map();
    out.learn({ results: known.map((ref, i) => ({ ref, title: `Tuition ${i}` })) }, "search");
    return out;
  };
  const repeated = (word: string) => (n: number) => `[${word.repeat(Math.ceil(n / word.length))}`;
  const inputs: [string, (n: number) => string][] = [
    // Prefixes that start no id, ids that never finish, refs that run into each other, and plain words.
    ...["t:a ", "p:x ", "r:a ", "r:A>B ", "c:", "c:CPSC 1 ", "d:doc/ ", "c:CPSC 110 ", "word ", ", ", "["].map(
      (word): [string, (n: number) => string] => [word, repeated(word)],
    ),
    ["closed brackets", (n) => "[see c:CPSC 999, x] [c:CPSC 110] ".repeat(Math.ceil(n / 32))],
    ["a space run", (n) => `[c:CPSC 110${" ".repeat(n)}x`],
    [
      "cited text",
      (n) => Array.from({ length: n / 60 }, (_, i) => `Fees [${known[i % 300]}, c:CPSC 110] and [see note] `).join(""),
    ],
  ];
  const runs: [string, (text: string) => string][] = [
    ["whole", (text) => m().rewrite(text)],
    ...[1, 20, 4096].map((size): [string, (text: string) => string] => [
      `in ${size}s`,
      (text) => streamed(m(), text, size),
    ]),
  ];
  const read = (run: (text: string) => string, text: string) => {
    work.chars = 0;
    const out = run(text);
    return { perChar: work.chars / text.length, out };
  };
  for (const [name, input] of inputs) {
    for (const [how, run] of runs) {
      const small = read(run, input(12_000));
      const large = read(run, input(48_000));
      const where = `${JSON.stringify(name)} ${how}`;
      expect(large.perChar, where).toBeLessThan(3 * 512);
      // Four times the text reads about four times as much; reading that grew with the square would read sixteen.
      expect(large.perChar, where).toBeLessThan(1.3 * small.perChar);
      expect(large.out, where).not.toMatch(/c:CPSC|t:tuition|r:A>B|d:doc/);
    }
  }
  // A generous timeout: the check above counts work, so a slow machine can only make it slower, never fail it.
}, 60_000);
