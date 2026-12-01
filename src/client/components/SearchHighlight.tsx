import type { ReactNode } from "react";
import {
  findRelevantMatch,
  prepareSearchQuery,
} from "../../shared/search-relevance";
import { findSearchRanges } from "../../shared/workspace-search";

type Match = { start: number; end: number };
function matchRanges(text: string, query: string): Match[] {
  const needle = query.trim();
  if (!needle) return [];
  const matches = [...findSearchRanges(text, needle)];
  if (!matches.length) {
    const found = findRelevantMatch(text, prepareSearchQuery(needle));
    if (found) matches.push(found.match);
  }
  return matches;
}

export default function SearchHighlight({
  text,
  query,
  searchText = text,
  textOffset = 0,
}: {
  text: string;
  query: string;
  searchText?: string;
  textOffset?: number;
}) {
  const matches = matchRanges(searchText, query)
    .map(({ start, end }) => ({
      start: Math.max(0, start - textOffset),
      end: Math.min(text.length, end - textOffset),
    }))
    .filter(({ start, end }) => start < end);
  if (!matches.length) return text;
  const content: ReactNode[] = [];
  let offset = 0;
  for (const { start, end } of matches) {
    if (start > offset) content.push(text.slice(offset, start));
    content.push(
      <mark className="explorer-search-match" key={start}>
        {text.slice(start, end)}
      </mark>,
    );
    offset = end;
  }
  if (offset < text.length) content.push(text.slice(offset));
  return content;
}
