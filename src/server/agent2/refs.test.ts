import { expect, it } from "vitest";
import { CitationMap, CitationStream, parseRef } from "./refs";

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
  expect(m.rewrite("Both [c:CPSC 110, h:mm].")).toBe("Both [1].");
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
