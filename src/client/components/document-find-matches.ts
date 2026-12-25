import { findSearchRanges } from "../../shared/workspace-search";

// Keep two numbers per match rather than an editor range per occurrence.
export function matchOffsets(text: string, query: string) {
  const offsets: number[] = [];
  for (const { start, end } of findSearchRanges(text, query)) offsets.push(start, end);
  return offsets;
}

export function firstVisibleMatch(offsets: number[], start: number) {
  let low = 0, high = offsets.length / 2;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (offsets[mid * 2 + 1] <= start) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function initialFindText(selection?: string | null) {
  return selection && selection.length <= 200 && !/[\r\n]/.test(selection) ? selection : "";
}
