import { useContext, useLayoutEffect, useState, type RefObject } from "react";

import { CanvasChartDetailContext } from "./board-chart-overview";
import { afterCameraMove } from "./after-camera-move";
import { useMemoryPressure } from "../memory-pressure";

type Watcher = {
  observer: IntersectionObserver;
  targets: Map<Element, (near: boolean) => void>;
};

const canvases = new WeakMap<Element, Watcher>();

// One observer per canvas, including when two boards are open side by side.
// XYFlow's translated/scaled viewport remains the observed node's ancestor.
function watch(
  root: Element,
  element: Element,
  change: (near: boolean) => void,
) {
  let watcher = canvases.get(root);
  if (!watcher) {
    const targets: Watcher["targets"] = new Map();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          targets.get(entry.target)?.(entry.isIntersecting);
      },
      { root, rootMargin: "200px" },
    );
    watcher = { observer, targets };
    canvases.set(root, watcher);
  }
  watcher.targets.set(element, change);
  watcher.observer.observe(element);
  return {
    recheck() {
      watcher.observer.unobserve(element);
      watcher.observer.observe(element);
    },
    stop() {
      watcher.targets.delete(element);
      watcher.observer.unobserve(element);
      if (!watcher.targets.size) {
        watcher.observer.disconnect();
        canvases.delete(root);
      }
    },
  };
}

export function useCanvasCardViewport(
  content: RefObject<HTMLDivElement | null>,
  surface: "chart" | "table" | "editor" | undefined,
  eager: boolean,
  scope: string,
  visible = true,
) {
  const detail = useContext(CanvasChartDetailContext);
  const pressure = useMemoryPressure();
  const chart = surface === "chart";
  const restore = chart && detail.phase === "restore" ? detail : undefined;
  const [promoted, setPromoted] = useState<typeof detail>();
  const [visitedScope, setVisitedScope] = useState<string | null>(
    eager ? scope : null,
  );
  // Keep the document, editor and drafts alive. Only the read-only chart
  // subtree and its snapshot subscriptions can be dropped without a save.
  const [suspended, setSuspended] = useState(false);
  useLayoutEffect(() => {
    if (!chart || visible) {
      setSuspended(false);
      return;
    }
    const timer = setTimeout(() => setSuspended(true), pressure ? 0 : 5000);
    return () => clearTimeout(timer);
  }, [chart, visible, pressure]);
  // Tables and editors keep their mounted grid, draft, focus and scroll after
  // the first visit. Only charts need subsequent visibility or zoom changes.
  const observe = chart || (!!surface && !eager && visitedScope !== scope);
  useLayoutEffect(() => {
    const body = content.current;
    if (!chart) body?.removeAttribute("data-chart-away");
    if (!observe) return;
    const root = body?.closest(".react-flow");
    if (!body || !root || typeof IntersectionObserver !== "function") {
      setVisitedScope(scope);
      if (restore) setPromoted(restore);
      return;
    }
    // Re-observe after a zoom-in. Last frame's intersection can belong to the
    // fit-to-board camera and would promote every previously visible chart.
    const viewport =
      surface === "editor" ? body.closest(".react-flow__viewport") : null;
    let cancelWait: (() => void) | undefined;
    let eviction: ReturnType<typeof setTimeout> | undefined;
    const subscription = watch(root, body, (near) => {
      clearTimeout(eviction);
      if (chart) body.toggleAttribute("data-chart-away", !near);
      if (!near) {
        if (chart && !eager)
          eviction = setTimeout(() => {
            if (!body.contains(body.ownerDocument.activeElement))
              setVisitedScope(null);
          }, pressure ? 500 : 12000);
        cancelWait?.();
        cancelWait = undefined;
        return;
      }
      if (viewport?.classList.contains("board-camera-moving")) {
        // A fast pan can cross many editors. Recheck the final geometry
        // before mounting one, including when its tab was hidden mid-gesture.
        cancelWait ??= afterCameraMove(viewport, () => {
          cancelWait = undefined;
          subscription.recheck();
        });
        return;
      }
      setVisitedScope(scope);
      if (restore) setPromoted(restore);
    });
    return () => {
      clearTimeout(eviction);
      cancelWait?.();
      subscription.stop();
    };
  }, [content, scope, surface, chart, observe, restore, eager, pressure]);
  useLayoutEffect(() => {
    if (eager) setVisitedScope(scope);
  }, [eager, scope]);
  return {
    mount:
      !(chart && suspended && !visible) &&
      (!surface ||
        eager ||
        visitedScope === scope ||
        typeof IntersectionObserver !== "function"),
    overview:
      chart &&
      (detail.phase === "overview" ||
        (detail.phase === "restore" &&
          typeof IntersectionObserver === "function" &&
          promoted !== detail)),
  };
}
