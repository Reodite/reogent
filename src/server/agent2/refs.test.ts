import { expect, it } from "vitest";
import { CitationMap, CitationStream, looksLikeId, parseRef } from "./refs";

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

it("keeps the words in a bracket and drops only invented refs", () => {
  const cases: [string, string][] = [
    ["See [c:CPSC 110, x:see the note].", "See [1] (x:see the note)."],
    ["See [c:CPSC 110, see the note; and page 3].", "See [1] (see the note, and page 3)."],
    ["See [c:CPSC 999, see the note].", "See [see the note]."],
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
    ["Take [see c:CPSC 999 here] first.", "Take [see here] first."],
    ["Take [c:CPSC 999 first].", "Take [first]."],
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
    // A ref the model stopped writing after prose is dropped too.
    [`${PROSE} Take [see c:CPSC 1`, `${PROSE} Take [see]`],
    [`${PROSE} Take [see d:doc/`, `${PROSE} Take [see]`],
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
    ["Take [see c:CPSC 1].", "Take [see]."],
    ["Take [d:doc/].", "Take ."],
    ["Take [c:CPSC 1, see the note].", "Take [see the note]."],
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

it("rewrites long brackets of short refs in time that grows with their length", () => {
  const known = Array.from({ length: 300 }, (_, i) => `t:tuition|Program ${i}|international|2026`);
  const m = () => {
    const out = map();
    out.learn({ results: known.map((ref, i) => ({ ref, title: `Tuition ${i}` })) }, "search");
    return out;
  };
  const inputs: ((n: number) => string)[] = [
    ...["t:a ", "p:x ", "r:a ", "r:A>B "].map((word) => (n: number) => `[${word.repeat(n)}`),
    (n) => Array.from({ length: n / 12 }, (_, i) => `Fees [${known[i % 300]}, c:CPSC 110] and [see note] `).join(""),
  ];
  /** The fastest of three runs, so a busy machine slows one run rather than the measure. */
  const fastest = (run: () => string) =>
    Math.min(
      ...[0, 1, 2].map(() => {
        const start = performance.now();
        run();
        return performance.now() - start;
      }),
    );
  for (const input of inputs) {
    const small = input(12_000);
    const large = input(48_000);
    expect(large.length).toBeGreaterThan(150_000);
    for (const run of [(text: string) => m().rewrite(text), (text: string) => streamed(m(), text, 20)]) {
      // Four times the text takes about four times as long; work that grew with the square would take sixteen.
      // The added margin keeps timer noise on a short run from failing the check.
      expect(fastest(() => run(large))).toBeLessThan(8 * fastest(() => run(small)) + 50);
      // "t:a", "p:x" and "r:a" are no ids, so they stay; "r:A>B" and the cited refs are rewritten.
      expect(run(large)).not.toMatch(/c:CPSC|t:tuition|r:A>B/);
    }
  }
});
