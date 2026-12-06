import {
  findRelevantMatch,
  nameRelevance,
  relevanceScore,
  type PreparedSearchQuery,
} from "./search-relevance.js";
import {
  findSearchRanges,
  searchMatchAt,
  searchSnippet,
  type NotebookSearchTarget,
  type SearchResult,
  type SearchTextMatch,
} from "./workspace-search.js";

export function notebookNameResult(
  host: string,
  target: NotebookSearchTarget,
  name: string,
  query: PreparedSearchQuery,
): SearchResult | undefined {
  const score =
    nameRelevance(name, query) ?? nameRelevance(target.path, query, true);
  if (!score) return;
  return {
    key: JSON.stringify(["jupyter", target.path, null, null]),
    group: "notebooks",
    title: name,
    subtitle: host + " · " + target.path,
    relevance: relevanceScore(score),
    target,
  };
}

export function* notebookCellResults(
  host: string,
  target: NotebookSearchTarget,
  name: string,
  index: number,
  source: string,
  query: PreparedSearchQuery,
): Generator<SearchResult> {
  function result(match: SearchTextMatch, score: number): SearchResult {
    return {
      key: JSON.stringify([
        "jupyter",
        target.path,
        target.cellKey ?? target.cellId ?? index,
        match.start,
      ]),
      group: "notebooks",
      title: name,
      subtitle: host + " · " + target.path + " · ячейка " + (index + 1),
      relevance: score,
      target: { ...target, match },
      snippet: searchSnippet(source, match),
    };
  }
  const score = relevanceScore({
    coverage: Math.max(1, query.terms.length),
    rank: 5,
    phrase: true,
  });
  let literal = false;
  for (const { start, end } of findSearchRanges(source, query.query)) {
    literal = true;
    yield result(searchMatchAt(source, start, end), score);
  }
  if (!literal) {
    const word = findRelevantMatch(source, query);
    if (word) yield result(word.match, relevanceScore({ ...word, rank: 5 }));
  }
}
