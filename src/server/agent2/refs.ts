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

/** The longest unclosed citation bracket a stream holds back before it rewrites what it has. Several cost or
 * hours refs together run to a few hundred characters; a closed bracket is rewritten at any length. */
const HOLD_MAX = 4000;

/** A citation bracket opens with "[" straight followed by a ref prefix and ":". */
const OPENS_CITATION = /^\[[a-z]:/;

/** Where the next "[", "]" or newline is at or after `from`, or -1. */
function nextBracketChar(text: string, from: number): number {
  for (let i = from; i < text.length; i++) if (text[i] === "[" || text[i] === "]" || text[i] === "\n") return i;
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

  learn(result: unknown, tool: string) {
    for (const rec of recordsIn(result)) {
      const seed = seedFor(rec, tool);
      const key = canonicalRef(String(rec.ref));
      if (seed && !this.seeds.has(key)) this.seeds.set(key, seed);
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
   * Rewrites one bracket's inside, or returns null to leave the bracket as written. Known refs become numbers,
   * well-formed refs to sources never read are dropped, and any other part stays as text:
   * "c:CPSC 110, see the note" becomes "[1] (see the note)".
   */
  rewriteBracket(inner: string): string | null {
    const nums: number[] = [];
    const text: string[] = [];
    let refs = false;
    for (const part of inner.split(/[,;]/)) {
      const raw = part.trim();
      if (!raw) continue;
      // "c:CPSC 110#grades" cites the course, as show names its parts.
      const key = canonicalRef(raw.replace(/#[a-z]+$/, ""));
      const n = this.seeds.has(key) ? this.number(key) : null;
      if (n !== null) {
        refs = true;
        if (!nums.includes(n)) nums.push(n);
      } else if (looksLikeId(key)) refs = true;
      else text.push(raw);
    }
    if (!refs) return null;
    const note = text.join(", ");
    if (!nums.length) return note ? `[${note}]` : "";
    return `[${nums.join(", ")}]${note ? ` (${note})` : ""}`;
  }

  /** Rewrites closed citation brackets of any length: "[c:CPSC 110, d:9]" becomes "[1, 2]". */
  rewrite(text: string): string {
    let out = "";
    let i = 0;
    for (let open = text.indexOf("[", i); open !== -1; open = text.indexOf("[", i)) {
      const end = nextBracketChar(text, open + 1);
      if (end === -1) break;
      if (text[end] !== "]" || !OPENS_CITATION.test(text.slice(open, open + 3))) {
        // Not a closed citation: keep it, and look again from a "[" that cut it short.
        const to = text[end] === "[" ? end : end + 1;
        out += text.slice(i, to);
        i = to;
        continue;
      }
      const replaced = this.rewriteBracket(text.slice(open + 1, end));
      out += text.slice(i, open) + (replaced ?? text.slice(open, end + 1));
      i = end + 1;
    }
    return out + text.slice(i);
  }
}

/** Streams text through a CitationMap, holding back an unfinished "[..." until it closes. */
export class CitationStream {
  private pending = "";
  constructor(private readonly map: CitationMap) {}

  push(delta: string): string {
    const text = this.pending + delta;
    const open = text.lastIndexOf("[");
    // Hold only what could still become a citation: "[", "[c", "[c:..." with no "]" or newline yet.
    const tail = open === -1 ? "" : text.slice(open);
    if (open === -1 || !/^\[(?:[a-z](?::[^[\]\n]*)?)?$/.test(tail)) {
      this.pending = "";
      return this.map.rewrite(text);
    }
    if (tail.length <= HOLD_MAX) {
      this.pending = tail;
      return this.map.rewrite(text.slice(0, open));
    }
    return this.map.rewrite(text.slice(0, open)) + this.overflow(tail);
  }

  /**
   * An open bracket past HOLD_MAX: rewrites its finished parts as a bracket of their own and holds the rest
   * as a new one, so refs never reach the answer raw. A bracket with no ref in it goes out as written.
   */
  private overflow(tail: string): string {
    const cut = Math.max(tail.lastIndexOf(","), tail.lastIndexOf(";"));
    const rest = cut === -1 ? "" : tail.slice(cut + 1).trimStart();
    const replaced = cut === -1 ? null : this.map.rewriteBracket(tail.slice(1, cut));
    if (replaced === null) {
      this.pending = "";
      return tail;
    }
    // The rest is held while it can still be a ref; text goes out in brackets of its own, as it was written.
    if (/^(?:$|[a-z]$|[a-z]:)/.test(rest)) {
      this.pending = `[${rest}`;
      return replaced;
    }
    this.pending = "";
    return `${replaced}[${rest}`;
  }

  flush(): string {
    const rest = this.map.rewrite(this.pending);
    this.pending = "";
    return rest;
  }
}
