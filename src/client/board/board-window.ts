import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useStoreApi } from "@xyflow/react";
import type { BoardNode } from "../../shared/types";
import type { VisualBounds } from "./shape-geometry";
import type { BoardCanvasNode, toBoardFlow } from "./edge-flow";
import { toArtifactFlowNode, visibleTableSize, type TableMeasurements } from "./flow-nodes";
import { cardPrefetchMargin } from "./after-camera-move";
import { overviewZoom, restoreZoom } from "./board-chart-overview";

type View = { width: number; height: number; transform: [number, number, number] };
export type BoardGraph = ReturnType<typeof toBoardFlow>;

export function boardView(view: View, margin = 0): VisualBounds {
  const [x, y, zoom] = view.transform;
  return {
    x: (-x - margin) / zoom, y: (-y - margin) / zoom,
    right: (view.width - x + margin) / zoom, bottom: (view.height - y + margin) / zoom,
  };
}

function hits(node: BoardCanvasNode, area: VisualBounds, size = node.measured) {
  const { x, y } = node.position;
  return x < area.right && y < area.bottom &&
    x + (size?.width ?? node.width ?? 0) > area.x &&
    y + (size?.height ?? node.height ?? 0) > area.y;
}

function pinned(node: BoardCanvasNode) {
  return node.selected || node.dragging || (node.type === "artifact" && node.selectable === false);
}

// In overview the full-card observer is suspended. A smaller band is enough
// for previews and avoids mounting hundreds of off-screen editors at low zoom.
// Spend the margin gradually on a short pan. Overview previews can arrive in
// larger batches, avoiding repeated XYFlow updates for each column of cards.
const detailBand = { margin: 360, threshold: cardPrefetchMargin, add: 8, remove: 12 };
const overviewBand = { margin: 112, threshold: 36, add: 18, remove: 36 };
const defaultBudget = { add: 32, remove: 144 };
const resumeBudget = { add: 10, remove: 16 };
type Region = { scope: string; area: VisualBounds; budget: typeof defaultBudget; focus?: VisualBounds };

function covers(outer: VisualBounds, inner: VisualBounds) {
  return outer.x <= inner.x && outer.y <= inner.y && outer.right >= inner.right && outer.bottom >= inner.bottom;
}

// Keep a short return trip warm. Never retain the whole trajectory of a long
// swipe, or load the space between distant camera positions.
function extendPan(view: View, margin: number, previous?: VisualBounds) {
  const next = boardView(view, margin);
  if (!previous) return next;
  const union = {
    x: Math.min(previous.x, next.x), y: Math.min(previous.y, next.y),
    right: Math.max(previous.right, next.right), bottom: Math.max(previous.bottom, next.bottom),
  };
  return (union.right - union.x) * (union.bottom - union.y) <=
    (next.right - next.x) * (next.bottom - next.y) * 4 ? union : next;
}

// Only the extra artwork subscribes to this window. React Flow keeps its
// existing nodes, handles and edge lookups until the gesture ends.
export function createPanWindow() {
  const listeners = new Set<() => void>();
  let paint: { area: VisualBounds } | undefined;
  const notify = () => listeners.forEach(callback => callback());
  return {
    moving: false,
    zooming: false,
    restore: undefined as ((focus?: VisualBounds) => void) | undefined,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    snapshot: () => paint,
    extend(view: View) {
      // On a pinch, warm a narrower strip and release distant previews
      // as the view shrinks. Keep a margin so tiny reversals are free.
      const margin = this.zooming ? 56 : 96;
      const shrink = paint && this.zooming &&
        (paint.area.right - paint.area.x) * view.transform[2] > (view.width + margin * 2) * 1.25;
      if (paint && !shrink && covers(paint.area, boardView(view))) return;
      paint = { area: extendPan(view, margin, shrink ? undefined : paint?.area) };
      notify();
    },
    settle(view: View) {
      if (!paint) return;
      // Discard the return path before replacing previews with live nodes.
      // Otherwise cards being unmounted off screen get painted a second time.
      paint = { area: boardView(view) };
      notify();
    },
    finish(focus?: VisualBounds) {
      // Zooming in may never leave the old live area. Trim it once at
      // the end even when no extra objects had to be painted.
      const restore = this.zooming || paint;
      this.moving = false;
      this.zooming = false;
      if (restore) this.restore?.(focus);
    },
    clear() {
      if (!paint) return;
      paint = undefined;
      notify();
    },
  };
}
export type PanWindow = ReturnType<typeof createPanWindow>;

export function useBoardWindow(scope: string | undefined, panWindow?: PanWindow) {
  const store = useStoreApi();
  const [region, setRegion] = useState<Region>();
  useLayoutEffect(() => {
    if (!scope) return;
    let area: VisualBounds | undefined;
    let band = detailBand;
    let previous: View["transform"] | undefined;
    let trim: ReturnType<typeof setTimeout> | undefined;
    let lastZoom: number | undefined;
    const commit = (view: View, focus?: VisualBounds) => {
      const [x, y, zoom] = view.transform;
      const shortPan = previous && zoom === previous[2] &&
        Math.abs(previous[0] - x) < band.margin && Math.abs(previous[1] - y) < band.margin;
      previous = view.transform;
      area = boardView(view, band.margin);
      const budget = panWindow?.snapshot() ? resumeBudget : shortPan ? band : defaultBudget;
      setRegion({ scope, area, budget, focus });
    };
    const update = (view: View) => {
      clearTimeout(trim);
      if (!view.width || !view.height) return;
      const zoom = view.transform[2];
      const mode = zoom <= overviewZoom ? overviewBand : zoom >= restoreZoom ? detailBand : band;
      const panning = panWindow?.moving && (lastZoom === zoom || panWindow.zooming);
      lastZoom = zoom;
      if (area && panWindow && panning) {
        band = mode;
        // `area` is the requested window. A second gesture can start while
        // the first is still restoring its cards. Keep that artwork until
        // live nodes actually cover the screen, even inside the same area.
        if (panWindow.snapshot() || !covers(area, boardView(view, 32))) panWindow.extend(view);
        return;
      }
      panWindow?.clear();
      const required = boardView(view, mode.threshold);
      if (!area || band !== mode || !covers(area, required)) {
        band = mode;
        commit(view);
      } else if (area.right - area.x >= (required.right - required.x) * 1.6 ||
                 area.bottom - area.y >= (required.bottom - required.y) * 1.6) {
        // Zooming in can remove hundreds of previews. Wait until the user
        // stops, especially for a short zoom in and back out during a pan.
        trim = setTimeout(() => commit(store.getState()), 150);
      }
    };
    if (panWindow) panWindow.restore = focus => {
      const current = store.getState();
      // pointerdown must finish before the browser hit-tests mousedown.
      // Leave offscreen cleanup to the frame queue, outside that event.
      if (!focus) panWindow.settle(current);
      commit(current, focus);
    };
    update(store.getState());
    const unsubscribe = store.subscribe((state, previous) => {
      if (state.transform !== previous.transform ||
          state.width !== previous.width || state.height !== previous.height) update(state);
    });
    return () => {
      clearTimeout(trim);
      unsubscribe();
      if (panWindow) panWindow.restore = undefined;
    };
  }, [scope, store, panWindow]);
  return scope && region?.scope === scope ? region : undefined;
}

// Window only the React Flow representation. The document, groups, history,
// fit bounds and mini-map must always see every object. An arrow crossing the
// view needs both its handles even when neither endpoint is on screen.
export function windowBoard(graph: BoardGraph, area: VisualBounds | undefined, selectedEdge: string | null): BoardGraph {
  const mounted = new Set<string>();
  const byId = new Map<string, BoardCanvasNode>();
  for (const node of graph.nodes) {
    byId.set(node.id, node);
    if (pinned(node) || (area && !node.hidden && hits(node, area))) mounted.add(node.id);
  }
  const edges = graph.edges.filter(({ edge, source, target }) => {
    const a = byId.get(source), b = byId.get(target);
    if (!a || !b) return false;
    // The full selection can move into view without a camera change.
    // Keep its internal arrows pinned along with their two endpoints.
    if (edge.id !== selectedEdge && !(a.selected && b.selected)) {
      if (!area) return false;
      // Include elbow clearance, the displaced control polygon and labels.
      const dx = 40 + Math.abs(edge.bend?.x ?? 0) * 2 + Math.abs(edge.labelOffset?.x ?? 0);
      const dy = 40 + Math.abs(edge.bend?.y ?? 0) * 2 + Math.abs(edge.labelOffset?.y ?? 0);
      if (Math.min(a.position.x, b.position.x) > area.right + dx ||
          Math.min(a.position.y, b.position.y) > area.bottom + dy ||
          Math.max(a.position.x + (a.measured?.width ?? 0), b.position.x + (b.measured?.width ?? 0)) < area.x - dx ||
          Math.max(a.position.y + (a.measured?.height ?? 0), b.position.y + (b.measured?.height ?? 0)) < area.y - dy) return false;
    }
    mounted.add(source);
    mounted.add(target);
    return true;
  });
  return {
    nodes: mounted.size === graph.nodes.length ? graph.nodes : graph.nodes.filter(node => mounted.has(node.id)),
    edges: edges.length === graph.edges.length ? graph.edges : edges,
  };
}

// Bound both mounting during zoom-out and disposal after zoom-in. Keep the
// original document order for stacking, even when the centre arrives first.
export function nextBoardBatch(
  graph: BoardGraph,
  target: BoardGraph,
  previous: BoardGraph | undefined,
  area: VisualBounds,
  selectedEdge: string | null,
  addLimit = defaultBudget.add,
  removeLimit = defaultBudget.remove,
  focus?: VisualBounds,
): BoardGraph {
  if (previous?.nodes === target.nodes) return target;
  const active = new Set(previous?.nodes.map(node => node.id));
  const wanted = new Set(target.nodes.map(node => node.id));
  let arriving = target.nodes.filter(node => !active.has(node.id));
  const leaving = (previous?.nodes ?? []).filter(node => !wanted.has(node.id));
  if (arriving.length <= addLimit && leaving.length <= removeLimit) return target;

  if (focus) {
    // A hit on a card needs just that stack of objects. A hit between
    // cards can be a connector, so include its two anchors as well.
    const stack = arriving.filter(node => hits(node, focus));
    if (stack.length) {
      // The last object at a given z-index is painted on top. If a
      // stack exceeds the synchronous budget, restore its front first.
      arriving = stack.length > addLimit
        ? stack.reverse().sort((a, b) => (b.zIndex ?? 0) - (a.zIndex ?? 0))
        : stack;
    } else {
      const anchors = new Set(windowBoard(target, focus, selectedEdge).nodes.map(node => node.id));
      arriving = arriving.filter(node => anchors.has(node.id));
    }
  }
  if (addLimit && arriving.length > addLimit) {
    // Both endpoints of an arrow crossing the view can lie far beyond
    // it. Reserve part of the batch for those pairs, in edge order.
    const distant = new Set(arriving.filter(node => !hits(node, area)).map(node => node.id));
    const crossing = new Set<string>();
    for (const { source, target: end } of target.edges) {
      if (!distant.size || crossing.size >= addLimit / 4) break;
      if (distant.has(source) && distant.has(end)) {
        crossing.add(source);
        crossing.add(end);
      }
    }
    const dx = area.right - area.x, dy = area.bottom - area.y;
    const distance = (node: BoardCanvasNode) => focus && hits(node, focus) ? -2 : crossing.has(node.id) ? -1 : Math.max(
      Math.abs((node.position.x - area.x) * 2 / dx - 1),
      Math.abs((node.position.y - area.y) * 2 / dy - 1),
    );
    arriving.sort((a, b) => distance(a) - distance(b));
  }
  for (const [i, node] of arriving.entries())
    if (i < addLimit || pinned(node)) active.add(node.id);
  const selected = selectedEdge && target.edges.find(item => item.edge.id === selectedEdge);
  if (selected) {
    active.add(selected.source);
    active.add(selected.target);
  }
  for (const node of leaving.slice(0, removeLimit)) active.delete(node.id);
  // Consult the current graph on every step. Never put back a deleted node
  // or traverse an edge whose second endpoint is still waiting for a frame.
  // Retire connections along with their endpoints instead of tearing down
  // every departed SVG and label on the very first frame after a swipe.
  let paths = target.edges;
  if (previous?.edges.length && leaving.length > removeLimit) {
    const retained = new Set([...target.edges, ...previous.edges].map(item => item.edge.id));
    paths = graph.edges.filter(item => retained.has(item.edge.id));
  }
  return {
    nodes: graph.nodes.filter(node => active.has(node.id)),
    edges: paths.filter(e => active.has(e.source) && active.has(e.target)),
  };
}

// XYFlow rebuilds its lookups when either list changes identity. A new camera
// window often contains exactly the same objects, in the same stacking order.
function reuseList<T>(previous: T[], next: T[]) {
  if (previous === next || previous.length !== next.length) return next;
  return next.every((item, index) => previous[index] === item) ? previous : next;
}

function visibleBatch(previous: BoardGraph | undefined, next: BoardGraph, target: BoardGraph) {
  // Completion belongs to the scheduler, independent of list reuse.
  const pending = next !== target;
  if (!previous) return { shown: next, pending };
  const nodes = reuseList(previous.nodes, next.nodes);
  const edges = reuseList(previous.edges, next.edges);
  const shown = nodes === previous.nodes && edges === previous.edges ? previous : { nodes, edges };
  return { shown, pending };
}

export function useWindowedBoard(graph: BoardGraph, scope: string | undefined, selectedEdge: string | null, panWindow?: PanWindow) {
  const region = useBoardWindow(scope, panWindow);
  const area = region?.area;
  const target = useMemo(
    () => scope ? windowBoard(graph, area, selectedEdge) : graph,
    [graph, area, selectedEdge, scope],
  );
  const [batch, setBatch] = useState({ scope, target, shown: target, pending: false, area, graph, selectedEdge, budget: defaultBudget });
  // Rebase immediately when the camera reverses, the document changes, or a
  // selection is made. Only animation frames may advance a pending batch.
  if (batch.target !== target || batch.scope !== scope) {
    const previous = batch.scope === scope ? batch.shown : undefined;
    const pending = previous && batch.pending;
    let budget = region && batch.area !== area ? region.budget : defaultBudget;
    // Publishing a new list rebuilds the flow lookups and rechecks every
    // subscriber. Avoid rebuilding a near-complete overview 80+ times.
    if (budget === resumeBudget && target.nodes.length > 100)
      budget = { add: Math.ceil(Math.sqrt(target.nodes.length) * 2), remove: Math.max(16, Math.ceil((previous?.nodes.length ?? 0) / 8)) };
    const focus = batch.area !== area ? region?.focus : undefined;
    const shown = area
      ? nextBoardBatch(graph, target, previous, area, selectedEdge,
          focus ? resumeBudget.add : pending ? 0 : budget.add, focus ? 0 : budget.remove, focus)
      : target;
    setBatch({ scope, target, area, graph, selectedEdge, budget, ...visibleBatch(previous, shown, target) });
  }
  // React Flow installs the final node/edge arrays in its child effect.
  // Clearing in a layout effect can leave the last batch blank for a frame.
  useEffect(() => {
    if (!batch.pending && !panWindow?.moving) panWindow?.clear();
  }, [batch, panWindow]);
  useLayoutEffect(() => {
    if (!batch.pending) return;
    // Keep a single clock even when the viewport changes between two frames.
    // Replacing a pending region must neither double the budget nor starve it.
    let frame: number;
    const advance = () => {
      if (panWindow?.moving && panWindow.snapshot()) {
        frame = requestAnimationFrame(advance);
        return;
      }
      setBatch(current => {
        if (!current.area || !current.pending || current.scope !== scope) return current;
        const shown = nextBoardBatch(current.graph, current.target, current.shown, current.area, current.selectedEdge,
          current.budget.add, current.budget.remove);
        return { ...current, ...visibleBatch(current.shown, shown, current.target) };
      });
      frame = requestAnimationFrame(advance);
    };
    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [scope, batch.pending, panWindow]);
  return batch.shown;
}

export function visibleSnapNodes(
  nodes: BoardNode[],
  view: View,
  tables?: TableMeasurements,
  moving?: ReadonlySet<string>,
) {
  if (!view?.width || !view.height || !view.transform) return nodes;
  const area = boardView(view);
  return nodes.filter(node => {
    if (moving?.has(node.id)) return true;
    if (node.data.sourceOnly) return false;
    // Reuse the same cached, rotated bounds as the painter.
    const size = visibleTableSize(node, tables?.heights, tables?.widths);
    return hits(toArtifactFlowNode(node, null), area, size);
  });
}
