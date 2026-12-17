// Relevance ranking for heterogeneous search candidates: IDF-weighted field coverage, concise
// title focus, phrase matches, and engine score, with content-hash and URL duplicate collapse.

export interface RankingCandidate {
  /** Primary label: entity name, course code and title, or page title. */
  title: string;
  /** Supporting text: entity description/summary or cropped page excerpt. */
  body: string;
  /** Search-engine relevance in [0, 1], when the source returned one. */
  engineScore?: number;
  /** Zero-based position in the engine result list that returned this candidate. */
  engineRank?: number;
  /** Keys shared by duplicate copies of the same content across indexes or hosts. */
  dedupeKeys?: readonly string[];
  /** True for concise canonical records from a structured entity index. */
  structured?: boolean;
}

export const STOP_WORDS: ReadonlySet<string> = new Set(
  `a about after all also am an and any are as at be been before but by can could did do does doing for from get
  got had has have how i if in into is it its just me might more most much my need no not now of on or our out
  over please should so some than that the their them then there these they this those to too up us was we were
  what when where which while who why will with would you your yours i'm can't don't
  ubc vancouver take taking still course courses`.split(/\s+/),
);

const TOKEN = /[\p{L}\p{N}]+/gu;
const APOSTROPHES = /[‘’ʼ′]/g;

// Fixed weights: title evidence counts for roughly three times body evidence, title focus
// rewards concise matching labels, phrase matches add a bounded bonus, and the engine score
// refines close calls instead of overriding lexical fit. Numeric/acronym identifiers get a
// prior because candidate-pool IDF understates them when probes return many matching entities;
// canonical records and the engine's leading order break near ties between comparable hits.
const BODY_FIELD_WEIGHT = 0.7;
const TITLE_FOCUS_WEIGHT = 0.3;
const PHRASE_WEIGHT = 0.15;
const BODY_PHRASE_FACTOR = 0.4;
const ENGINE_WEIGHT = 0.35;
const PREFIX_MATCH = 0.85;
const STRUCTURED_BONUS = 0.45;
const ENGINE_RANK_WEIGHT = 0.06;
const DIGIT_TERM_BOOST = 2.4;
const ACRONYM_TERM_BOOST = 1.8;
const YEAR_TERM_BOOST = 1;
const WHOLE_TITLE_BONUS = 0.3;
const IDENTIFIER_MATCH_BONUS = 0.5;
const IDENTIFIER_BODY_WEIGHT = 1;
const IDENTIFIER_PHRASE_BONUS = 0.45;
const STRUCTURED_ENTITY_BONUS = 0.8;
const YEAR_TOKEN = /^(?:19|20)\d{2}$/;

/** Folds common English contractions so "what's" and "don't" leave no stray fragments. */
function foldContractions(text: string): string {
  return text
    .toLowerCase()
    .replace(APOSTROPHES, "'")
    .replace(/\bcan't\b/g, "can")
    .replace(/\bwon't\b/g, "will")
    .replace(/\blet's\b/g, "")
    .replace(/'s\b/g, "")
    .replace(/n't\b/g, "")
    .replace(/'(?:re|ve|ll|d|m)\b/g, "");
}

function tokenize(text: string): string[] {
  return foldContractions(text).match(TOKEN) ?? [];
}

/** Keeps meaningful query terms in order, without duplicates, or the raw words if nothing else remains. */
export function queryTerms(query: string): string[] {
  const tokens = tokenize(query);
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const token of tokens) {
    if (STOP_WORDS.has(token) || seen.has(token)) continue;
    seen.add(token);
    terms.push(token);
  }
  return terms.length ? terms : [...new Set(tokens)];
}

/** Words with punctuation split out, so hyphenated terms and contractions never pollute an engine query. */
function surfaceWords(query: string): string[] {
  return query
    .replace(APOSTROPHES, "'")
    .replace(/[‐‑‒–—―-]/g, " ")
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/^[\p{P}]+|[\p{P}]+$/gu, ""))
    .filter(Boolean);
}

/** Meaningful words with their original case; falls back to every word when the query is all stop words. */
export function keywordWords(query: string): string[] {
  const words = surfaceWords(query);
  const kept = words.filter((word) => !STOP_WORDS.has(foldContractions(word)));
  return kept.length ? kept : words;
}

/** The leading meaningful words in their original order, capped so the engine query stays fast. */
export function baseKeywords(query: string, limit = 4): string {
  return keywordWords(query).slice(0, limit).join(" ");
}

/** Code-like tokens and long words make the most selective focused windows. */
function wordSalience(word: string): number {
  let score = word.length * 0.02;
  const capitals = (word.match(/\p{Lu}/gu) ?? []).length;
  if (/\d/.test(word)) score += 3;
  else if (capitals >= 2) score += 2;
  else if (word.length >= 5) score += 1;
  if (word.length <= 2) score -= 0.5;
  return score;
}

export interface QueryWindowOptions {
  /** Window sizes to generate, in words. */
  lengths?: readonly number[];
  /** Maximum number of windows returned. */
  limit?: number;
}

/**
 * Focused engine query variants with stop words removed. A Meilisearch prefix match applies to a
 * query's last word, so short windows ending at a term recover matches like "undergrad" to
 * "undergraduate" when a longer natural-language query would drop or miss that term. Shorter
 * windows that contain selective or code-like words rank first.
 */
export function queryWindows(query: string, options: QueryWindowOptions = {}): string[] {
  const { lengths = [1, 2, 3], limit = 8 } = options;
  const tokens = keywordWords(query);
  if (!tokens.length || limit <= 0) return [];
  const seen = new Set<string>();
  const windows: { query: string; score: number }[] = [];
  for (const length of [...lengths].sort((a, b) => a - b)) {
    if (length < 1 || length > tokens.length) continue;
    for (let i = 0; i + length <= tokens.length; i++) {
      const parts = tokens.slice(i, i + length);
      const key = parts.join(" ").toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const score = parts.reduce((sum, word) => sum + wordSalience(word), 0) / Math.sqrt(parts.length);
      windows.push({ query: parts.join(" "), score });
    }
  }
  return windows
    .sort((a, b) => b.score - a.score || a.query.length - b.query.length || a.query.localeCompare(b.query))
    .slice(0, limit)
    .map((window) => window.query);
}

/** Light English suffix stripping; enough for plurals and common verb forms without a dictionary. */
function stem(token: string): string {
  if (token.length <= 3) return token;
  let word = token;
  if (word.endsWith("ies") && word.length > 4) word = `${word.slice(0, -3)}y`;
  else if (word.endsWith("sses") && word.length > 4) word = word.slice(0, -2);
  else // Four-letter consonant-only tokens like PHYS are subject codes, not plurals.
  if (
    word.endsWith("s") &&
    !word.endsWith("ss") &&
    !word.endsWith("us") &&
    !word.endsWith("is") &&
    (word.length > 4 || /[aeiou]/.test(word))
  ) {
    word = word.slice(0, -1);
  }
  if (word.endsWith("ing") && word.length > 5) word = word.slice(0, -3);
  else if (word.endsWith("ed") && word.length > 4) word = word.slice(0, -2);
  if (word.endsWith("e") && word.length > 4) word = word.slice(0, -1);
  return word;
}

function tokenStems(text: string): string[] {
  return tokenize(text).map(stem);
}

function stemMatch(queryStem: string, set: ReadonlySet<string>): number {
  if (set.has(queryStem)) return 1;
  if (queryStem.length < 4) return 0;
  for (const candidateStem of set) {
    if (candidateStem.length >= 4 && (candidateStem.startsWith(queryStem) || queryStem.startsWith(candidateStem))) {
      return PREFIX_MATCH;
    }
  }
  return 0;
}

function queryAcronyms(query: string): Set<string> {
  const raw = query.replace(APOSTROPHES, "'").match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(
    raw
      .filter((word) => word.length <= 6 && (word.match(/\p{Lu}/gu) ?? []).length >= 2)
      .map((word) => word.toLowerCase()),
  );
}

/** Numeric and acronym tokens usually name exact courses, programs or years, so they weigh more. */
function termBoosts(query: string, terms: readonly string[]): number[] {
  const acronyms = queryAcronyms(query);
  return terms.map((term) => {
    if (YEAR_TOKEN.test(term)) return YEAR_TERM_BOOST;
    if (/\d/.test(term)) return DIGIT_TERM_BOOST;
    if (acronyms.has(term)) return ACRONYM_TERM_BOOST;
    return 1;
  });
}

/** Query terms that name exact identifiers rather than ordinary words; calendar years are excluded. */
function identifierIndexes(query: string, terms: readonly string[]): number[] {
  const acronyms = queryAcronyms(query);
  return terms.flatMap((term, index) =>
    (/\d/.test(term) && !YEAR_TOKEN.test(term)) || acronyms.has(term) ? [index] : [],
  );
}

function stemsMatch(first: string, second: string): boolean {
  if (first === second) return true;
  const shorter = Math.min(first.length, second.length);
  return shorter >= 4 && (first.startsWith(second) || second.startsWith(first));
}

function adjacentMatch(stems: readonly string[], first: string, second: string): boolean {
  for (let i = 0; i + 1 < stems.length; i++) {
    if (stemsMatch(first, stems[i]) && stemsMatch(second, stems[i + 1])) return true;
  }
  return false;
}

function uniqueInOrder<T extends RankingCandidate>(candidates: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const candidate of candidates) {
    const keys = candidate.dedupeKeys;
    if (keys?.length) {
      if (keys.some((key) => seen.has(key))) continue;
      for (const key of keys) seen.add(key);
    }
    out.push(candidate);
  }
  return out;
}

/**
 * Orders candidates by relevance to `query`. IDF is computed from the supplied candidate pool so
 * distinctive query terms dominate common ones; duplicates sharing any dedupe key keep only their
 * highest-scoring copy. With no query terms, the input order is kept after duplicate collapse.
 */
export function rankCandidates<T extends RankingCandidate>(candidates: readonly T[], query: string): T[] {
  if (candidates.length === 0) return [];
  const terms = queryTerms(query);
  if (terms.length === 0) return uniqueInOrder(candidates);
  const termStems = terms.map(stem);
  const identifierTerms = identifierIndexes(query, terms);
  const queryPhrase = terms.join(" ");
  const prepared = candidates.map((candidate) => {
    const titleTokens = tokenize(candidate.title);
    const titleStems = titleTokens.map(stem);
    const bodyStems = tokenStems(candidate.body);
    const titleSet = new Set(titleStems);
    const bodySet = new Set(bodyStems);
    return {
      candidate,
      titleTokens: new Set(titleTokens),
      titlePhrase: titleTokens.filter((token) => !STOP_WORDS.has(token)).join(" "),
      titleStems,
      bodyStems,
      titleMatches: termStems.map((term) => stemMatch(term, titleSet)),
      bodyMatches: termStems.map((term) => stemMatch(term, bodySet)),
      engine:
        typeof candidate.engineScore === "number" && Number.isFinite(candidate.engineScore)
          ? Math.min(1, Math.max(0, candidate.engineScore))
          : 0,
    };
  });
  const count = prepared.length;
  const boosts = termBoosts(query, terms);
  const weights = termStems.map((_, i) => {
    const df = prepared.reduce((n, item) => n + (item.titleMatches[i] > 0 || item.bodyMatches[i] > 0 ? 1 : 0), 0);
    return Math.log(1 + (count - df + 0.5) / (df + 0.5)) * boosts[i];
  });
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || 1;
  const identifierWeight = identifierTerms.reduce((sum, index) => sum + weights[index] / totalWeight, 0);
  const identifierSet = new Set(identifierTerms);
  const scored = prepared.map((item) => {
    let coverage = 0;
    let titleMatched = 0;
    for (let i = 0; i < termStems.length; i++) {
      const weight = weights[i] / totalWeight;
      const title = item.titleMatches[i];
      const body = item.bodyMatches[i];
      if (title > 0) {
        coverage += weight * title;
        titleMatched += weight * title;
      } else if (body > 0) {
        coverage += weight * BODY_FIELD_WEIGHT * body;
      }
    }
    let phraseTitle = 0;
    let phraseBody = 0;
    let identifierPhrases = 0;
    for (let i = 0; i + 1 < termStems.length; i++) {
      const pairWeight = (weights[i] + weights[i + 1]) / totalWeight;
      const identifierPair = identifierSet.has(i) && identifierSet.has(i + 1);
      if (adjacentMatch(item.titleStems, termStems[i], termStems[i + 1])) {
        phraseTitle += pairWeight;
        if (identifierPair) identifierPhrases += 1;
      } else if (adjacentMatch(item.bodyStems, termStems[i], termStems[i + 1])) {
        phraseBody += pairWeight;
        if (identifierPair) identifierPhrases += IDENTIFIER_BODY_WEIGHT;
      }
    }
    const titleFocus = item.titleStems.length ? titleMatched / Math.sqrt(item.titleStems.length) : 0;
    const identifierMatched = identifierTerms.reduce((sum, index) => {
      const weight = weights[index] / totalWeight;
      if (item.titleTokens.has(terms[index])) return sum + weight;
      if (item.bodyStems.includes(termStems[index])) return sum + weight * IDENTIFIER_BODY_WEIGHT;
      return sum;
    }, 0);
    const identifierBonus = identifierWeight > 0 ? IDENTIFIER_MATCH_BONUS * (identifierMatched / identifierWeight) : 0;
    const identifierPhraseBonus = IDENTIFIER_PHRASE_BONUS * identifierPhrases;
    const wholeTitleBonus = item.titlePhrase && item.titlePhrase === queryPhrase ? WHOLE_TITLE_BONUS : 0;
    const entityMatch =
      identifierWeight > 0
        ? identifierMatched >= identifierWeight - 1e-9
        : item.titleMatches.every((match) => match > 0);
    const structuredBonus =
      item.candidate.structured && titleMatched > 0 && (identifierWeight === 0 || entityMatch)
        ? STRUCTURED_BONUS + (entityMatch ? STRUCTURED_ENTITY_BONUS : 0)
        : 0;
    const rankPrior =
      item.candidate.engineRank === undefined
        ? 0
        : ENGINE_RANK_WEIGHT / Math.sqrt(1 + Math.max(0, item.candidate.engineRank));
    const score =
      coverage +
      TITLE_FOCUS_WEIGHT * titleFocus +
      PHRASE_WEIGHT * (phraseTitle + BODY_PHRASE_FACTOR * phraseBody) +
      ENGINE_WEIGHT * item.engine +
      rankPrior +
      identifierBonus +
      identifierPhraseBonus +
      wholeTitleBonus +
      structuredBonus;
    return { candidate: item.candidate, score, engine: item.engine };
  });
  scored.sort((a, b) => b.score - a.score || b.engine - a.engine);
  const seen = new Set<string>();
  const ranked: T[] = [];
  for (const { candidate } of scored) {
    const keys = candidate.dedupeKeys;
    if (keys?.length) {
      if (keys.some((key) => seen.has(key))) continue;
      for (const key of keys) seen.add(key);
    }
    ranked.push(candidate);
  }
  return ranked;
}
