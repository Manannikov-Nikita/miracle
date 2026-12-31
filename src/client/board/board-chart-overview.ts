import { createContext } from "react";
import type { BoardCanvasNode } from "./edge-flow";

// Consumers outside the editable board (including slides and standalone charts)
// always render the full chart.
export const BoardChartOverviewContext = createContext(false);

// Only the plot has the resolved series colors needed to choose an automatic
// fill. On the board its parent paints that fill behind the captions as well.
export const BoardChartFillContext = createContext<
  ((fill: string | undefined) => void) | null
>(null);

export function isDenseCanvas(nodes: readonly BoardCanvasNode[]) {
  let count = 0;
  for (const node of nodes) {
    if (node.type !== "artifact" || node.hidden || node.data.sourceOnly) continue;
    if (++count > 20) return true;
  }
  return false;
}

// A fresh "restore" snapshot identifies a new zoom-in. Visible charts remember
// whether they have been promoted during this particular transition.
type CanvasDetail = { readonly phase: "full" | "overview" | "restore" };
export const fullDetail: CanvasDetail = { phase: "full" };
export const overviewZoom = 0.45;
export const restoreZoom = 0.55;

// Keep the context stable. Only live cards need to re-render on a transition,
// not hundreds of unvisited cards already displaying their previews.
export function createCanvasCamera(zoom: number) {
  let detail: CanvasDetail = zoom <= overviewZoom ? { phase: "overview" } : fullDetail;
  const listeners = new Set<() => void>();
  // An inherited custom property on the flow root invalidates even the
  // thousands of previews without shortcuts, linked outlines or line hits.
  const scaledCards = new Set<HTMLElement>();
  let actionUnit = `${1 / zoom}px`;
  return {
    bindActionScale(card: HTMLElement | null) {
      if (!card) return;
      scaledCards.add(card);
      card.style.setProperty("--board-action-unit", actionUnit);
      return () => {
        scaledCards.delete(card);
        card.style.removeProperty("--board-action-unit");
      };
    },
    settleScale(zoom: number) {
      const unit = `${1 / zoom}px`;
      if (unit === actionUnit) return;
      actionUnit = unit;
      for (const card of scaledCards) card.style.setProperty("--board-action-unit", unit);
    },
    snapshot: () => detail,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    syncZoom(zoom: number) {
      if (zoom <= overviewZoom && detail.phase !== "overview") detail = { phase: "overview" };
      else if (zoom >= restoreZoom && detail.phase === "overview") detail = { phase: "restore" };
      else return;
      for (const listener of listeners) listener();
    },
  };
}

export const CanvasCameraContext = createContext<ReturnType<typeof createCanvasCamera> | null>(null);
