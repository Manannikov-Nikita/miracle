import { useContext, useLayoutEffect, useState, useSyncExternalStore, type RefObject } from "react";

import { CanvasCameraContext, fullDetail } from "./board-chart-overview";
import { afterCameraMove, cardPrefetchMargin, scheduleCardMount } from "./after-camera-move";
import { useMemoryPressure } from "../memory-pressure";

type OnIntersection = (entry: IntersectionObserverEntry, batch: boolean) => void;
type Watcher = {
  observer: IntersectionObserver;
  targets: Map<Element, OnIntersection>;
};

const canvases = new WeakMap<Element, Watcher>();
const noSubscription = () => () => {};
const defaultDetail = () => fullDetail;

// One observer per canvas, including when two boards are open side by side.
// XYFlow's translated/scaled viewport remains the observed node's ancestor.
function watch(
  root: Element,
  element: Element,
  change: OnIntersection,
) {
  let watcher = canvases.get(root);
  if (!watcher) {
    const targets: Watcher["targets"] = new Map();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          targets.get(entry.target)?.(entry, entries.length > 1);
      },
      { root, rootMargin: `${cardPrefetchMargin}px` },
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
  kind: "chart" | "table" | "editor" | "artwork" | "note" | "output" | undefined,
  eager: boolean,
  scope: string,
  visible = true,
) {
  const camera = useContext(CanvasCameraContext);
  const pressure = useMemoryPressure();
  const surface = !camera && (kind === "artwork" || kind === "output") ? undefined : kind;
  const chart = surface === "chart";
  const [visitedScope, setVisitedScope] = useState<string | null>(
    eager ? scope : null,
  );
  const visited = visitedScope === scope || typeof IntersectionObserver !== "function";
  const previewable = !!camera && !!surface && !chart;
  const liveCamera = chart || (previewable && visited) ? camera : null;
  const detail = useSyncExternalStore(
    liveCamera?.subscribe ?? noSubscription,
    liveCamera?.snapshot ?? defaultDetail,
    defaultDetail,
  );
  const lightweight = surface === "artwork" || surface === "note";
  const restore = chart && detail.phase === "restore" ? detail : undefined;
  const [promoted, setPromoted] = useState<typeof detail>();
  // Retained editors stay mounted under the preview until their own turn.
  // Do not uncover every visited editor at once when crossing the threshold.
  const pending = previewable && !lightweight && detail.phase === "restore" &&
    promoted !== detail && typeof IntersectionObserver === "function";
  const overview = previewable && (detail.phase === "overview" || pending);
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
  // Don't promote every card that intersects during zoom-out. Re-attaching
  // on zoom-in asks for fresh bounds instead of using the wide camera's set.
  const observe = chart || (!!surface && !eager && (visitedScope !== scope || pending));
  useLayoutEffect(() => {
    const body = content.current;
    if (!chart) body?.removeAttribute("data-chart-away");
    if (!observe) return;
    const promote = () => {
      setVisitedScope(scope);
      const current = camera?.snapshot();
      if (!lightweight && current?.phase === "restore") setPromoted(current);
    };
    const root = body?.closest(".react-flow");
    if (!body || !root || typeof IntersectionObserver !== "function") {
      promote();
      return;
    }
    // Re-observe after a zoom-in. Last frame's intersection can belong to the
    // fit-to-board camera and would promote every previously visible chart.
    const viewport =
      previewable || surface === "editor" || surface === "note" || (chart && camera)
        ? body.closest(".react-flow__viewport") : null;
    let cancelWait: (() => void) | undefined;
    let eviction: ReturnType<typeof setTimeout> | undefined;
    let subscription: ReturnType<typeof watch> | undefined;
    const recheckWhenStill = () => {
      if (!viewport?.classList.contains("board-camera-moving")) return false;
      cancelWait ??= afterCameraMove(viewport, () => {
        cancelWait = undefined;
        subscription?.recheck();
      });
      return true;
    };
    const change: OnIntersection = (entry, batch) => {
      const near = entry.isIntersecting;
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
      // Overview plots are already cheap. Queue only a cohort of full plots.
      const staged = previewable || (chart && camera && camera.snapshot().phase !== "overview" && batch && !eager);
      if ((!chart || staged) && recheckWhenStill()) return;
      if (staged && viewport && surface && (batch || surface === "editor" || surface === "table")) {
        cancelWait ??= scheduleCardMount(viewport, entry, surface, () => {
          cancelWait = undefined;
          if (!recheckWhenStill()) promote();
        });
        return;
      }
      promote();
    };
    const syncObserver = () => {
      if (previewable && camera?.snapshot().phase === "overview") {
        cancelWait?.();
        cancelWait = undefined;
        subscription?.stop();
        subscription = undefined;
      } else {
        subscription ??= watch(root, body, change);
      }
    };
    syncObserver();
    const unsubscribe = previewable && camera?.subscribe(syncObserver);
    return () => {
      clearTimeout(eviction);
      cancelWait?.();
      if (unsubscribe) unsubscribe();
      subscription?.stop();
    };
  }, [content, scope, surface, chart, observe, restore, eager, pressure, previewable, camera, lightweight]);
  useLayoutEffect(() => {
    if (eager) {
      setVisitedScope(scope);
      if (pending) setPromoted(detail);
    }
    // Drop passive artwork, but keep a visited grid or editor's live DOM,
    // undo history, scroll and pending writes intact.
    else if (lightweight && overview) setVisitedScope(null);
  }, [eager, scope, lightweight, overview, pending, detail]);
  return {
    preview: previewable && !eager && (!visited || overview),
    retained: overview && !eager && visited && !lightweight,
    mount:
      !(chart && suspended && !visible) &&
      (!surface || eager || visited),
    overview:
      chart &&
      (detail.phase === "overview" ||
        (detail.phase === "restore" &&
          typeof IntersectionObserver === "function" &&
          promoted !== detail)),
  };
}
