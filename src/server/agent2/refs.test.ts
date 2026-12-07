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

it("streams a stray [ straight through once it can't be a marker", () => {
  const s = new CitationStream(map());
  expect(s.push("Array [")).toBe("Array ");
  expect(s.push("0 and more")).toBe("[0 and more");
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
