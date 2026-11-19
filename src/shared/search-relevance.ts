import {
  findSearchMatch,
  findSearchRanges,
  normalizeSearchText,
  type SearchTextMatch,
} from "./workspace-search.js";

const STOP_WORDS = new Set(
  "и или а но за по в во на с со к ко из от до для о об обо у над под при про the a an of for in on at to and or by with from".split(
    " ",
  ),
);
const words = () => /[\p{L}\p{N}\p{M}]+/gu;
const fold = (text: string) => normalizeSearchText(text).replace(/ё/g, "е");

// Light inflection matching, not a dictionary: keep a substantial Russian stem
// and leave SQL identifiers, numbers and other languages unchanged.
function stem(word: string) {
  if (!/^[а-я]{4,}$/.test(word)) return word;
  const root = word.replace(
    /(?:иями|ями|ами|ого|его|ому|ему|ыми|ими|ая|яя|ое|ее|ые|ие|ый|ий|ой|ых|их|ов|ев|ам|ям|ах|ях|ом|ем|ою|ею|ия|ии|ию|ей|а|я|ы|и|у|ю|е|о|ь)$/,
    "",
  );
  return root.length >= 3 ? root : word;
}

export function prepareSearchQuery(query: string) {
  const terms = new Map<string, string>();
  for (const [word] of fold(query).matchAll(words())) {
    if (!STOP_WORDS.has(word)) terms.set(stem(word), word);
  }
  return {
    query,
    normalized: normalizeSearchText(query),
    terms: [...terms].map(([root, word]) => ({ root, word })),
  };
}
export type PreparedSearchQuery = ReturnType<typeof prepareSearchQuery>;
export type RelevantMatch = {
  match: SearchTextMatch;
  coverage: number;
  phrase: boolean;
};

// Used for names in workspace search, SQL completion and source metadata.
// A path can match when the last (displayed) component alone does not.
export function nameRelevance(
  name: string,
  query: PreparedSearchQuery,
  path = false,
) {
  const folded = normalizeSearchText(name);
  const offset = folded.indexOf(query.normalized);
  if (offset >= 0) {
    const rank = path
      ? offset === 0
        ? 3
        : 4
      : folded === query.normalized
        ? 0
        : offset === 0
          ? 1
          : 2;
    return { coverage: Math.max(1, query.terms.length), phrase: true, rank };
  }
  // A single ASCII word cannot match by inflection, and a word prefix
  // would already have been found above. This path runs on every keystroke.
  if (!query.terms.length || /^[a-z0-9]+$/.test(query.normalized)) return;
  const found = findRelevantMatch(name, query);
  if (found)
    return { coverage: found.coverage, phrase: false, rank: path ? 4 : 2 };
}

export function relevanceScore(match?: {
  coverage: number;
  phrase: boolean;
  rank: number;
}) {
  return match
    ? match.coverage * 100 + Number(match.phrase) * 10 + (5 - match.rank)
    : 0;
}

export function rankSearchItems<T>(items: T[], relevance: (item: T) => number) {
  const matches: { item: T; score: number }[] = [];
  for (const item of items) {
    const score = relevance(item);
    if (score) matches.push({ item, score });
  }
  return matches.sort((a, b) => b.score - a.score);
}

function* wordHits(text: string, terms: PreparedSearchQuery["terms"]) {
  for (const token of text.matchAll(words())) {
    const value = fold(token[0]);
    const root = stem(value);
    const hits: number[] = [];
    let end = token.index;
    terms.forEach((term, index) => {
      if (
        value === term.word ||
        value.startsWith(term.word) ||
        root === term.root
      ) {
        hits.push(index);
        const length =
          value === term.word || root === term.root
            ? token[0].length
            : (findSearchMatch(token[0], term.word)?.end ?? term.word.length);
        end = Math.max(end, token.index + length);
      }
    });
    if (hits.length) yield { start: token.index, end, terms: hits };
  }
}

function* wordRanges(text: string, terms: PreparedSearchQuery["terms"]) {
  const covered = new Set<number>();
  let range: { start: number; end: number } | undefined;
  for (const hit of wordHits(text, terms)) {
    if (
      range &&
      (hit.end - range.start > 160 ||
        hit.terms.every((term) => covered.has(term)))
    ) {
      yield { ...range, coverage: covered.size };
      range = undefined;
      covered.clear();
    }
    if (range) range.end = hit.end;
    else range = { start: hit.start, end: hit.end };
    for (const term of hit.terms) covered.add(term);
    if (covered.size === terms.length) {
      yield { ...range, coverage: covered.size };
      range = undefined;
      covered.clear();
    }
  }
  if (range) yield { ...range, coverage: covered.size };
}

/** Literal occurrences first, then word matches by coverage. Ties retain document order. */
export function* findRelevantRanges(text: string, query: PreparedSearchQuery) {
  const phrases = findSearchRanges(text, query.query);
  if (!query.terms.length || /^[a-z0-9]+$/.test(query.normalized)) {
    yield* phrases;
    return;
  }
  const byCoverage: number[][] = Array.from(
    { length: query.terms.length + 1 },
    () => [],
  );
  const byWord = wordRanges(text, query.terms);
  let word = byWord.next().value;
  for (const phrase of phrases) {
    while (word && word.end <= phrase.start) {
      byCoverage[word.coverage].push(word.start, word.end);
      word = byWord.next().value;
    }
    while (word && word.start < phrase.end) word = byWord.next().value;
    yield phrase;
  }
  while (word) {
    byCoverage[word.coverage].push(word.start, word.end);
    word = byWord.next().value;
  }
  for (const offsets of byCoverage.reverse()) {
    for (let i = 0; i < offsets.length; i += 2) {
      yield { start: offsets[i], end: offsets[i + 1] };
    }
  }
}

export function findRelevantMatch(
  text: string,
  { query, terms }: PreparedSearchQuery,
): RelevantMatch | undefined {
  const phrase = findSearchMatch(text, query);
  if (phrase)
    return { match: phrase, coverage: Math.max(1, terms.length), phrase: true };
  if (!terms.length) return;

  const found = new Set<number>();
  const nearby = new Map<number, number>();
  const window: { start: number; end: number; terms: number[] }[] = [];
  let best: { start: number; end: number; count: number } | undefined;
  for (const hit of wordHits(text, terms)) {
    const { end, terms: hits } = hit;
    window.push(hit);
    for (const index of hits) found.add(index);
    for (const index of hits) nearby.set(index, (nearby.get(index) ?? 0) + 1);
    while (
      window.length > 1 &&
      (end - window[0].start > 160 ||
        window[0].terms.every((index) => nearby.get(index)! > 1))
    ) {
      for (const index of window.shift()!.terms) {
        const count = nearby.get(index)! - 1;
        if (count) nearby.set(index, count);
        else nearby.delete(index);
      }
    }
    // Prefer the excerpt containing the most query words, then the tightest
    // original-text range. Memory stays bounded even for a 2 MiB text file.
    const start = window[0].start;
    if (
      !best ||
      nearby.size > best.count ||
      (nearby.size === best.count && end - start < best.end - best.start)
    ) {
      best = { start, end, count: nearby.size };
    }
  }
  if (!best) return;
  const { start, end } = best;
  return {
    coverage: found.size,
    phrase: false,
    match: {
      start,
      end,
      text: text.slice(start, end),
      before: text.slice(Math.max(0, start - 32), start),
      after: text.slice(end, end + 32),
    },
  };
}
