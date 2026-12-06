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

const MARKER = /\[([a-z]:[^[\]\n]{1,160})\]/g;

/** Whether an unknown ref reads like a record id rather than prose such as "[h:mm]".
 * Tool ids carry a digit, a capital, or a separator ("c:CPSC 110", "d:doc/7", "g:bsc-cpsc"). */
function looksLikeId(value: string): boolean {
  const parsed = parseRef(value);
  return !!parsed && (parsed.prefix === "u" || /[0-9A-Z/|>_-]/.test(parsed.id));
}

/** Numbers cited refs in order of first use. Unknown refs that look like ids are dropped
 * from the text; bracketed text that only resembles a ref is left alone. */
export class CitationMap {
  readonly seeds = new Map<string, CitationSeed>();
  readonly cited: Citation[] = [];
  private readonly index = new Map<string, number>();

  learn(result: unknown, tool: string) {
    for (const rec of recordsIn(result)) {
      const seed = seedFor(rec, tool);
      if (seed && !this.seeds.has(String(rec.ref))) this.seeds.set(String(rec.ref), seed);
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

  /** Rewrites complete markers in text: "[c:CPSC 110, d:9]" becomes "[1, 2]". */
  rewrite(text: string): string {
    return text.replace(MARKER, (whole, inner: string) => {
      const parts = inner
        .split(/\s*[,;]\s*/)
        .map((p) => p.trim())
        .filter(Boolean);
      if (!parts.every((p) => parseRef(p))) return whole;
      if (!parts.some((p) => this.seeds.has(p) || looksLikeId(p))) return whole;
      const nums = [...new Set(parts.map((p) => this.number(p)).filter((n): n is number => n !== null))];
      return nums.length ? `[${nums.join(", ")}]` : "";
    });
  }
}

/** Streams text through a CitationMap, holding back an unfinished "[..." until it closes. */
export class CitationStream {
  private pending = "";
  constructor(private readonly map: CitationMap) {}

  push(delta: string): string {
    const text = this.pending + delta;
    const open = text.lastIndexOf("[");
    const holdFrom = open !== -1 && !text.includes("]", open) && text.length - open <= 160 ? open : text.length;
    this.pending = text.slice(holdFrom);
    return this.map.rewrite(text.slice(0, holdFrom));
  }

  flush(): string {
    const rest = this.map.rewrite(this.pending);
    this.pending = "";
    return rest;
  }
}
