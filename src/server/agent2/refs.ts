// Refs name records across tools: "c:CPSC 110", "b:ICCS", "d:<id>".
// The model cites refs; the server swaps them for numbered citations.

import type { CitationSeed } from "@/src/server/citations/extractors";
import type { Citation } from "@/src/shared/citations/citation";
import { safeSourceUrl } from "@/src/shared/citations/url";

export const KINDS = {
  c: "course",
  g: "program",
  b: "building",
  p: "place",
  f: "food",
  z: "parking",
  s: "space",
  h: "person",
  e: "event",
  k: "date",
  t: "cost",
  d: "page",
  r: "route",
  u: "user",
} as const;

export type Prefix = keyof typeof KINDS;

export const ref = (prefix: Prefix, id: string | number) => `${prefix}:${id}`;

export function parseRef(value: string): { prefix: Prefix; id: string } | null {
  const m = /^([a-z]):(.+)$/.exec(value.trim());
  if (!m || !(m[1] in KINDS)) return null;
  return { prefix: m[1] as Prefix, id: m[2].trim() };
}

const CITATION_KIND: Partial<Record<Prefix, string>> = {
  c: "course",
  g: "program",
  e: "event",
  k: "calendar",
  d: "page",
};

/** Builds a citation seed from a compact record that carries ref, title and url. */
export function seedFor(record: Record<string, unknown>, tool: string): CitationSeed | null {
  const parsed = typeof record.ref === "string" ? parseRef(record.ref) : null;
  if (!parsed) return null;
  const label = String(record.title ?? record.name ?? parsed.id);
  return {
    label: parsed.prefix === "c" ? `${parsed.id} — ${label}` : label,
    kind: CITATION_KIND[parsed.prefix] ?? "generic",
    tool,
    source_url: safeSourceUrl(typeof record.url === "string" ? record.url : null),
  };
}

/** Finds compact records anywhere in a tool result. */
export function recordsIn(value: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(value)) for (const v of value) recordsIn(v, out);
  else if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (typeof rec.ref === "string") out.push(rec);
    for (const v of Object.values(rec)) if (v && typeof v === "object") recordsIn(v, out);
  }
  return out;
}

/**
 * Characters the rewriter has read, summed over every scan, slice and copy it makes, so a test can bound its
 * work by the input's length without timing it. Only counted; nothing reads it to decide anything.
 */
export const work = { chars: 0 };

/** The longest unclosed citation bracket a stream holds back before it rewrites what it has. Several cost or
 * hours refs together run to a few hundred characters; a closed bracket is rewritten at any length. */
const HOLD_MAX = 4000;

/** Whether text starts with one of the KINDS prefixes and ":", as a ref does. */
function startsWithPrefix(text: string): boolean {
  const m = /^([a-z]):/.exec(text);
  return !!m && m[1] in KINDS;
}

/** How far into a part a leading ref is looked for; refs run to a hundred characters or so. */
const LEAD_MAX = 512;

/** Where a ref may start in a bracket: a KINDS prefix and ":" at the start of a word, at or after `from`, or -1. */
function refStart(text: string, from: number): number {
  const re = /(?<![A-Za-z0-9_])([a-z]):/g;
  re.lastIndex = from;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[1] in KINDS) {
      work.chars += m.index + 2 - from;
      return m.index;
    }
  }
  work.chars += text.length - from;
  return -1;
}

/** How far an unknown id of a part's prefix can reach: course ids hold one space, cost, route and hours ids
 * take words, and the other ids end at the first space. */
function idReach(part: string): number {
  if (part[0] === "c") return 16;
  if ("trp".includes(part[0])) return LEAD_MAX;
  const space = part.slice(2).search(/\s/);
  return space === -1 ? LEAD_MAX : space + 2;
}

/** What a bracket's inside holds: the known refs it cites in order, its text parts, the words that follow a
 * cut-off bracket, and whether it holds any ref at all. */
interface Scan {
  keys: string[];
  text: string[];
  after: string;
  refs: boolean;
}

/** Where the next "[", "]" or newline is at or after `from`, or -1. */
function nextBracketChar(text: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    if (text[i] === "[" || text[i] === "]" || text[i] === "\n") {
      work.chars += i + 1 - from;
      return i;
    }
  }
  work.chars += text.length - from;
  return -1;
}

/** One spelling per ref: "c: cpsc110" and "c:CPSC_V 110" read as "c:CPSC 110". */
export function canonicalRef(value: string): string {
  const parsed = parseRef(value);
  if (!parsed) return value.trim();
  if (parsed.prefix !== "c") return ref(parsed.prefix, parsed.id);
  const m = /^([A-Za-z]{2,5})(?:_V)?\s*(\d{3}[A-Za-z]?)$/.exec(parsed.id);
  return ref("c", m ? `${m[1].toUpperCase()} ${m[2].toUpperCase()}` : parsed.id);
}

/** Generic dataset ids: one token of id characters with a digit or a separator, e.g. "s:lib-302", "k:term_1". */
const TOKEN_ID = (id: string) => /^[A-Za-z0-9_.#/|-]+$/.test(id) && /[0-9_#/|-]/.test(id);

/** The id shapes each prefix gives out. Prose that happens to follow a prefix, such as "[h:mm]",
 * "[s: 24 seats]" or "[c: 3 credits]", matches none of them. */
const ID_SHAPES: Record<Prefix, (id: string) => boolean> = {
  c: (id) => /^[A-Z]{2,5} \d{3}[A-Z]?$/.test(id),
  g: (id) => /^(?:\d+|[a-z0-9]+(?:-[a-z0-9]+)+)$/.test(id),
  b: (id) => /^[A-Z][A-Z0-9-]{1,11}$/.test(id),
  p: (id) => /^hours\/\S/.test(id) || TOKEN_ID(id),
  f: TOKEN_ID,
  z: TOKEN_ID,
  s: TOKEN_ID,
  h: TOKEN_ID,
  e: TOKEN_ID,
  k: TOKEN_ID,
  t: (id) => /^[a-z]+\|[^|]*(?:\|[^|]*){0,2}$/.test(id),
  d: (id) => /^(?:doc|page)\/\S+$/.test(id),
  r: (id) => /^[^>\s][^>]*>[^>]*[^>\s]$/.test(id),
  u: (id) => /^(?:plan|progress|schedule|profile)$/.test(id),
};

/** Whether an id could still grow into one of its prefix's shapes, as a ref the model stopped writing does
 * ("d:doc/", "c:CPSC 1"). Every well-formed id passes, and so does each start of one; prose such as "h:mm format",
 * "e:g later" or "b:note" does not. */
const TOKEN_START = (id: string) => /^[A-Za-z0-9_.#/|-]*$/.test(id);
const ID_STARTS: Record<Prefix, (id: string) => boolean> = {
  c: (id) => /^\s?(?:[A-Za-z]{0,5}|[A-Za-z]{2,5}(?:_V?)?\s?\d{0,3}[A-Za-z]?)$/.test(id),
  g: (id) => /^[a-z0-9-]*$/.test(id),
  b: (id) => /^(?:[A-Z][A-Z0-9-]{0,11})?$/.test(id),
  p: (id) => /^hours\/\S*$/.test(id) || TOKEN_START(id),
  f: TOKEN_START,
  z: TOKEN_START,
  s: TOKEN_START,
  h: TOKEN_START,
  e: TOKEN_START,
  k: TOKEN_START,
  t: (id) => /^[a-z]*(?:\|[^|]*){0,3}$/.test(id),
  d: (id) => ["doc/", "page/"].some((w) => w.startsWith(id) || (id.startsWith(w) && !/\s/.test(id))),
  r: (id) => /^(?:[^>\s][^>]*(?:>[^>]*)?)?$/.test(id),
  u: (id) => ["plan", "progress", "schedule", "profile"].some((w) => w.startsWith(id)),
};

/** What an unfinished id already shows of its prefix's shape, so a word such as "e:g" or "c:note" reads as prose:
 * a digit or separator in a dataset id, a capital or digit in a course, a "|" in a cost, a ">" in a route. */
const TOKEN_MARK = (id: string) => /[0-9_#/|-]/.test(id);
const ID_MARKS: Record<Prefix, (id: string) => boolean> = {
  c: (id) => /^\s?[A-Z]|\d/.test(id),
  g: (id) => /[0-9-]/.test(id),
  b: () => true,
  p: TOKEN_MARK,
  f: TOKEN_MARK,
  z: TOKEN_MARK,
  s: TOKEN_MARK,
  h: TOKEN_MARK,
  e: TOKEN_MARK,
  k: TOKEN_MARK,
  t: (id) => id.includes("|"),
  d: () => true,
  r: (id) => id.includes(">"),
  u: () => true,
};

/** Whether text is a ref, or the start of one, that the model stopped writing: its prefix tight against an id
 * (courses aside) that could still grow into a well-formed one and already looks like one. */
function unfinishedRef(text: string): boolean {
  if (!startsWithPrefix(text)) return false;
  if (text[0] !== "c" && /\s/.test(text[2] ?? "")) return false;
  const prefix = text[0] as Prefix;
  const id = text.slice(2).replace(/#[a-z]*$/, "");
  return id === "" || (ID_STARTS[prefix](id) && ID_MARKS[prefix](id));
}

/** Whether a ref is well formed for its prefix, so an unknown one is an invented citation rather than prose. */
export function looksLikeId(value: string): boolean {
  const parsed = parseRef(value);
  return !!parsed && ID_SHAPES[parsed.prefix](parsed.id);
}

/** Numbers cited refs in order of first use. Well-formed refs to sources never read are dropped
 * from the text; bracketed text that only resembles a ref is left alone. */
export class CitationMap {
  readonly seeds = new Map<string, CitationSeed>();
  readonly cited: Citation[] = [];
  private readonly index = new Map<string, number>();
  /** Known ids by prefix and first three characters (or the whole id when shorter), so a ref is found at a
   * position by its spelling rather than by trying every place it could end. */
  private readonly byStart = new Map<string, string[]>();

  learn(result: unknown, tool: string) {
    for (const rec of recordsIn(result)) {
      const seed = seedFor(rec, tool);
      const key = canonicalRef(String(rec.ref));
      if (seed && !this.seeds.has(key)) {
        this.seeds.set(key, seed);
        const start = key[0] + key.slice(2, 5);
        this.byStart.set(start, [...(this.byStart.get(start) ?? []), key.slice(2)]);
      }
    }
  }

  private number(r: string): number | null {
    const known = this.index.get(r);
    if (known) return known;
    const seed = this.seeds.get(r);
    if (!seed) return null;
    const n = this.cited.length + 1;
    this.index.set(r, n);
    this.cited.push({ ...seed, index: n, used: true });
    return n;
  }

  /** A ref that leadingRef found, as the bracket a rewrite makes of it alone: "[1]", or "" when never read. */
  citeLead(lead: { key: string; known: boolean }): string {
    const n = lead.known ? this.number(lead.key) : null;
    return n === null ? "" : `[${n}]`;
  }

  /** How many sources are numbered so far, to hand back to rollback. */
  mark(): number {
    return this.cited.length;
  }

  /** Forgets numbers given after a mark, for text that was shown and then withdrawn. */
  rollback(mark: number) {
    this.cited.splice(mark);
    for (const [r, n] of this.index) if (n > mark) this.index.delete(r);
  }

  /**
   * The longest known ref a part starts with ("c:CPSC 110 is required" starts with "c:CPSC 110"), or with
   * `ids` the longest well-formed one when no known ref leads it, and where in the part it ends. An unknown id
   * counts only written tight after its prefix (courses aside), so prose such as "s: 24 seats" isn't one.
   */
  leadingRef(part: string, ids = false): { key: string; known: boolean; end: number } | null {
    if (!startsWithPrefix(part)) return null;
    const known = this.knownAt(part);
    if (known) return { ...known, known: true };
    const tight = part[0] === "c" || !/\s/.test(part[2] ?? "");
    if (!ids || !tight) return null;
    work.chars += part.length;
    const starts = ID_STARTS[part[0] as Prefix];
    // An id never runs into the next ref: "r:a r:b" holds two, so the first ends before " r:".
    const next = refStart(part, 1);
    const max = Math.min(next === -1 ? part.length : next, LEAD_MAX, idReach(part));
    let found: { key: string; known: boolean; end: number } | null = null;
    for (let end = 3; end <= max; end++) {
      // A ref ends where its id characters do: "c:CPSC 110." ends before the ".".
      if (end < part.length && /[A-Za-z0-9]/.test(part[end])) continue;
      const raw = part.slice(0, end).replace(/#[a-z]+$/, "");
      work.chars += end;
      // Past the point where no id of this prefix could start this way, no longer end is one either.
      if (!starts(raw.slice(2))) break;
      const key = canonicalRef(raw);
      if (looksLikeId(key)) found = { key, known: false, end };
    }
    return found;
  }

  /** The longest known ref a part starts with, however it is spelled ("c: cpsc_v 110#grades"), and where it ends. */
  private knownAt(part: string): { key: string; end: number } | null {
    let found: { key: string; end: number } | null = null;
    work.chars += Math.min(part.length, 32);
    const take = (key: string, end: number) => {
      // A ref ends where its id characters do, past an anchor such as "#grades".
      if (end < part.length && /[A-Za-z0-9]/.test(part[end])) return;
      const anchor = /#[a-z]+(?![A-Za-z0-9])/y;
      anchor.lastIndex = end;
      const to = anchor.test(part) ? anchor.lastIndex : end;
      if (!found || to > found.end) found = { key, end: to };
    };
    if (part[0] === "c") {
      const m = /c:\s*([A-Za-z]{2,5})(?:_V)?\s*(\d{3}[A-Za-z]?)(?![A-Za-z0-9])/y.exec(part);
      const key = m && ref("c", `${m[1].toUpperCase()} ${m[2].toUpperCase()}`);
      if (m && key && this.seeds.has(key)) take(key, m[0].length);
    }
    const at = 2 + (/^\s*/.exec(part.slice(2))?.[0].length ?? 0);
    for (let n = 1; n <= 3; n++) {
      for (const id of this.byStart.get(part[0] + part.slice(at, at + n)) ?? []) {
        work.chars += id.length;
        if ((n < 3 ? id.length === n : id.length >= 3) && part.startsWith(id, at))
          take(ref(part[0] as Prefix, id), at + id.length);
      }
    }
    return found;
  }

  /**
   * The ref at `at` in a part, where a ref prefix starts (at 0, the whole part from there): its key when known,
   * else null for a ref to drop, and where in the part it ends; or null when the prefix starts prose. A ref the
   * model stopped writing, running to the end of the part, is dropped to the end.
   */
  private refAt(part: string, at: number): { key: string | null; end: number } | null {
    const seg = part.slice(at, at + LEAD_MAX + 1);
    work.chars += seg.length;
    // The rest of the part read as one ref, when it is short enough to be one.
    const rest = part.length - at <= LEAD_MAX ? canonicalRef(seg.replace(/#[a-z]+$/, "")) : null;
    if (rest !== null && this.seeds.has(rest)) return { key: rest, end: part.length };
    // A known ref leading the part wins over the whole part reading as an id: a cost ref's last field takes
    // any words, so "t:tuition|BSc|international|2026 per year" is well formed as a whole.
    const lead = this.leadingRef(seg, true);
    if (lead?.known) return { key: lead.key, end: at + lead.end };
    const tight = seg[0] === "c" || !/\s/.test(seg[2] ?? "");
    // Read as one ref only up to the next one: "r:A>B c:CPSC 110" holds two.
    const alone = rest !== null && refStart(seg, 1) === -1;
    if (alone && (at === 0 || tight) && looksLikeId(rest)) return { key: null, end: part.length };
    if (lead) return { key: null, end: at + lead.end };
    // A ref the model stopped writing ("c:CPSC 1", "d:doc/") is dropped, in a closed bracket or a cut-off one, up
    // to the end of the part or to the next ref.
    const next = refStart(seg, 1);
    const unfinished = next === -1 ? (alone ? seg : "") : seg.slice(0, next).trimEnd();
    if (unfinished && unfinishedRef(unfinished)) return { key: null, end: next === -1 ? part.length : at + next };
    return null;
  }

  /**
   * Reads a bracket's inside without numbering anything. Parts split at "," and ";", and a ref may stand
   * anywhere in a part ("see c:CPSC 110"): the words around it stay as the part's text. When the bracket never
   * closed (`cutOff`), the words after the last ref of its last part follow the bracket as plain text.
   */
  private scan(inner: string, cutOff: boolean): Scan {
    const out: Scan = { keys: [], text: [], after: "", refs: false };
    work.chars += inner.length;
    const parts = inner.split(/[,;]/);
    for (const [i, part] of parts.entries()) {
      const raw = part.trim();
      if (!raw) continue;
      const last = cutOff && i === parts.length - 1;
      const words: string[] = [];
      let pos = 0;
      for (let at = refStart(raw, 0); at !== -1;) {
        const found = this.refAt(raw, at);
        if (!found) {
          at = refStart(raw, at + 1);
          continue;
        }
        out.refs = true;
        if (found.key && !out.keys.includes(found.key)) out.keys.push(found.key);
        words.push(raw.slice(pos, at));
        pos = found.end;
        at = refStart(raw, pos);
      }
      const rest = raw.slice(pos);
      if (last && pos > 0) out.after = rest;
      else words.push(rest);
      const text = words
        .map((w) => w.trim())
        .filter(Boolean)
        .join(" ");
      if (text) out.text.push(text);
    }
    return out;
  }

  /** Whether a bracket's inside holds a ref, known or not, that a rewrite would number or drop. */
  hasRef(inner: string): boolean {
    return this.scan(inner, false).refs;
  }

  /**
   * Rewrites a bracket's inside, or returns null to leave it as written. The rule for a bracket that holds a ref,
   * whatever order its words and refs come in:
   * - known refs become numbers, in order of first use;
   * - well-formed refs to sources never read, and refs the model stopped writing ("c:CPSC 1", "d:doc/"), go;
   * - the other words are notes on the refs: they follow the numbers in parentheses, each part's words joined
   *   by a space and the parts by ", ": "see c:CPSC 110, the note" becomes "[1] (see, the note)";
   * - with no number left the notes point at nothing, so the whole bracket goes: "[see c:CPSC 999]",
   *   "[c:CPSC 1, see the note]" and "[see c:CPSC 1]" all become "".
   * When the bracket never closed (`cutOff`), the words after the last ref of its last part come after the cut
   * rather than inside the bracket, so they follow as plain text: "[see c:CPSC 110 first" becomes "[1] (see)
   * first", and "[see c:CPSC 1" becomes "". A bracket with no ref in it stays as written.
   */
  private rewriteParts(inner: string, cutOff: boolean): string | null {
    const { keys, text, after, refs } = this.scan(inner, cutOff);
    if (!refs) return null;
    const nums: number[] = [];
    for (const key of keys) {
      const n = this.number(key);
      if (n !== null && !nums.includes(n)) nums.push(n);
    }
    const note = text.join(", ");
    const group = nums.length ? `[${nums.join(", ")}]${note ? ` (${note})` : ""}` : "";
    return group + after;
  }

  /**
   * Rewrites one closed bracket's inside, or returns null to leave the bracket as written:
   * "c:CPSC 110, see the note" becomes "[1] (see the note)".
   */
  rewriteBracket(inner: string): string | null {
    return this.rewriteParts(inner, false);
  }

  /**
   * Rewrites the inside of a bracket that a newline, another "[" or the end of the text cut short, keeping the
   * whitespace before the cut: "c:CPSC 110" becomes "[1]", "c:CPSC 1" (a ref never finished) becomes "".
   */
  rewriteUnclosed(inner: string): string | null {
    const replaced = this.rewriteParts(inner, true);
    // The whitespace before the cut, found from the end: /\s*$/ would retry at every space of a long run.
    return replaced === null ? null : replaced + inner.slice(inner.trimEnd().length);
  }

  /**
   * Rewrites citation brackets of any length: "[c:CPSC 110, d:9]" becomes "[1, 2]" and "[see c:CPSC 110]"
   * becomes "[1] (see)". A bracket cut short by a newline, another "[" or the end of the text is rewritten up to
   * the cut, so a ref the model never closed doesn't reach the answer raw: "[c:CPSC 110\n" becomes "[1]\n".
   * A bracket with no ref in it, such as "[see note]" or "array[0]", stays as written.
   */
  rewrite(text: string): string {
    let out = "";
    let i = 0;
    for (let open = text.indexOf("[", i); open !== -1; open = text.indexOf("[", i)) {
      work.chars += open + 1 - i;
      const found = nextBracketChar(text, open + 1);
      const closed = found !== -1 && text[found] === "]";
      const end = found === -1 ? text.length : found;
      const inner = text.slice(open + 1, end);
      const replaced = closed ? this.rewriteBracket(inner) : this.rewriteUnclosed(inner);
      if (replaced === null) {
        // Not a citation: keep it, and look again from a "[" that cut it short.
        const to = closed || text[end] === "\n" ? end + 1 : end;
        out += text.slice(i, to);
        i = to;
        continue;
      }
      out += text.slice(i, open) + replaced;
      i = closed ? end + 1 : end;
    }
    work.chars += text.length - i;
    return out + text.slice(i);
  }
}

/** Streams text through a CitationMap, holding back an open "[..." until it closes, a newline or another "["
 * cuts it short, or it outgrows HOLD_MAX, so a ref anywhere in it is rewritten before it is shown. */
export class CitationStream {
  /** An unfinished "[..." bracket, or while `carry` is set, the unsent rest of a bracket that outgrew the hold. */
  private pending = "";
  /** Set once a bracket outgrew the hold and was partly sent; `opened` when its "[" went out as written. */
  private carry: { opened: boolean } | null = null;
  constructor(private readonly map: CitationMap) {}

  push(delta: string): string {
    if (this.carry) return this.continueCarry(delta);
    // More of a held bracket, still open: only the new text needs looking at.
    work.chars += delta.length;
    if (this.pending && this.pending.length + delta.length <= HOLD_MAX && !/[[\]\n]/.test(delta)) {
      this.pending += delta;
      return "";
    }
    const text = this.pending + delta;
    work.chars += text.length;
    const open = text.lastIndexOf("[");
    // Hold any bracket with no "]" or newline yet: a ref may still come anywhere in it, as in "[see c:CPSC 110]".
    const tail = open === -1 ? "" : text.slice(open);
    if (open === -1 || /[\]\n]/.test(tail)) {
      this.pending = "";
      return this.map.rewrite(text);
    }
    if (tail.length <= HOLD_MAX) {
      this.pending = tail;
      return this.map.rewrite(text.slice(0, open));
    }
    return this.map.rewrite(text.slice(0, open)) + this.overflow(tail.slice(1), false);
  }

  /** More of a bracket that outgrew the hold: held until it ends or outgrows the hold again. */
  private continueCarry(delta: string): string {
    // The carried text holds no "[", "]" or newline, so only the new text can end the bracket.
    const found = nextBracketChar(delta, 0);
    if (found === -1) {
      this.pending += delta;
      work.chars += delta.length;
      return this.pending.length <= HOLD_MAX ? "" : this.overflow(this.pending, !!this.carry?.opened);
    }
    const text = this.pending + delta;
    work.chars += text.length;
    const end = this.pending.length + found;
    const closed = text[end] === "]";
    return this.endCarry(text.slice(0, end), closed) + this.push(text.slice(closed ? end + 1 : end));
  }

  /** Ends a bracket that outgrew the hold, at its "]" (`closed`), or at a newline, a "[" or the end of the text. */
  private endCarry(inner: string, closed: boolean): string {
    const opened = !!this.carry?.opened;
    this.carry = null;
    this.pending = "";
    const rewrite = closed ? (s: string) => this.map.rewriteBracket(s) : (s: string) => this.map.rewriteUnclosed(s);
    const replaced = this.sendParts(inner, opened, rewrite);
    if (replaced !== null) return replaced;
    if (opened) return inner + (closed ? "]" : "");
    return inner.trim() ? `[${inner}${closed ? "]" : ""}` : "";
  }

  /**
   * Rewrites parts of a bracket that outgrew the hold, or returns null when they hold no ref. When its "[" went
   * out as written (`opened`), the text before the first ref finishes that bracket and the refs follow it:
   * "... see the note, c:CPSC 110" goes on as "... see the note][1]".
   */
  private sendParts(inner: string, opened: boolean, rewrite: (inner: string) => string | null): string | null {
    if (!opened) return rewrite(inner);
    let start = 0;
    work.chars += inner.length;
    for (const sep of inner.matchAll(/[,;]/g)) {
      if (this.map.hasRef(inner.slice(start, sep.index))) break;
      start = sep.index + 1;
    }
    const replaced = rewrite(inner.slice(start));
    return replaced === null ? null : `${inner.slice(0, Math.max(start - 1, 0))}]${replaced}`;
  }

  /**
   * The inside of an open bracket past HOLD_MAX (after its "[", which went out as written when `opened`). Its
   * finished parts, or a ref it starts with, are rewritten as a bracket of their own; text with no ref in it goes
   * out as written, up to its last space so a word isn't split. The rest is carried, so a ref later in the same
   * bracket never reaches the answer raw.
   */
  private overflow(content: string, opened: boolean): string {
    // One pass sends a part, a ref or some words; the rest is sent the same way until it fits the hold again.
    let out = this.overflowOnce(content, opened);
    while (this.carry && this.pending.length > HOLD_MAX) out += this.overflowOnce(this.pending, this.carry.opened);
    return out;
  }

  private overflowOnce(content: string, opened: boolean): string {
    const open = opened ? "" : "[";
    work.chars += content.length;
    const cut = Math.max(content.lastIndexOf(","), content.lastIndexOf(";"));
    if (cut > 0) {
      const replaced = this.sendParts(content.slice(0, cut), opened, (s) => this.map.rewriteBracket(s));
      if (replaced === null) {
        // The separator stays held, so a ref after it closes the text as "word][1]" rather than "word,][1]".
        this.carry = { opened: true };
        this.pending = content.slice(cut);
        return open + content.slice(0, cut);
      }
      this.carry = { opened: false };
      this.pending = content.slice(cut + 1).trimStart();
      return replaced;
    }
    const body = content.replace(/^[\s,;]+/, "");
    const window = (at: number) => body.slice(at, at + LEAD_MAX + 1);
    // A run of refs at the start goes out at once, all but those near the end, which may still be arriving. A ref
    // the model stopped writing goes too, once another ref follows it.
    let sent = opened ? "]" : "";
    let pos = 0;
    while (pos === 0 || pos < body.length - LEAD_MAX) {
      const ahead = window(pos);
      const lead = this.map.leadingRef(ahead, true);
      const next = lead ? -1 : refStart(ahead, 1);
      const end = lead ? lead.end : next !== -1 && unfinishedRef(ahead.slice(0, next).trimEnd()) ? next : 0;
      if (!end) break;
      if (lead) sent += this.map.citeLead(lead);
      pos += end;
      while (/\s/.test(body[pos] ?? "")) pos++;
    }
    if (pos > 0) {
      this.carry = { opened: false };
      this.pending = body.slice(pos);
      return sent;
    }
    // Words go out only up to a ref later in the text, or a prefix near its end that may still become one.
    const stop = this.refStop(content);
    const space = content.search(/\s\S*$/) + 1;
    const send = stop > 0 ? stop : space > 0 ? space : content.length;
    this.carry = { opened: true };
    this.pending = content.slice(send);
    return open + content.slice(0, send);
  }

  /** Where the first ref in a long bracket's text starts, or a prefix close enough to the end to still become
   * one; -1 when there is neither. */
  private refStop(content: string): number {
    for (let at = refStart(content, 1); at !== -1; at = refStart(content, at + 1)) {
      if (at >= content.length - LEAD_MAX || this.map.leadingRef(content.slice(at, at + LEAD_MAX + 1), true)) return at;
    }
    return -1;
  }

  flush(): string {
    const rest = this.carry ? this.endCarry(this.pending, false) : this.map.rewrite(this.pending);
    this.pending = "";
    return rest;
  }
}
