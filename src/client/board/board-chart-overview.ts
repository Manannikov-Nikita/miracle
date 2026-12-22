import { createContext } from "react";
import { isBoardChartCard } from "../../shared/board-card-heading";
import type { BoardNode } from "../../shared/types";

// Consumers outside the editable board (including slides and standalone charts)
// always render the full chart.
export const BoardChartOverviewContext = createContext(false);

// Only the plot has the resolved series colors needed to choose an automatic
// fill. On the board its parent paints that fill behind the captions as well.
export const BoardChartFillContext = createContext<
  ((fill: string | undefined) => void) | null
>(null);

export function isLargeChartBoard(nodes: readonly BoardNode[]) {
  let charts = 0;
  for (const { data } of nodes) {
    if (data.sourceOnly || !isBoardChartCard(data) || (!data.linkedTableId && !data.resultSetId && !data.visualTable))
      continue;
    charts++;
    if (charts > 20) return true;
  }
  return false;
}

// A new "restore" value identifies a new zoom-in. Each visible chart can
// remember that it has been promoted during this particular transition.
type CanvasChartDetail = { readonly phase: "full" | "overview" | "restore" };
export const fullChartDetail: CanvasChartDetail = { phase: "full" };
export const CanvasChartDetailContext = createContext(fullChartDetail);

export function chartDetailAtZoom(
  previous: CanvasChartDetail,
  zoom: number,
): CanvasChartDetail {
  if (zoom <= 0.45 && previous.phase !== "overview")
    return { phase: "overview" };
  if (zoom >= 0.55 && previous.phase === "overview")
    return { phase: "restore" };
  return previous;
}
