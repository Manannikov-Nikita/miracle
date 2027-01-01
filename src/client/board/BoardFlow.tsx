import { useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";
import { ReactFlow, useStore, useStoreApi, type ReactFlowProps } from "@xyflow/react";
import { BoardEndpointDrag } from "./BoardEndpointDrag";
import { isBoardTableCard } from "../../shared/board-card-heading";
import { prepareBoardGrid } from "./BoardVisualTable";
import { syncEdgeLabelScale, type BoardFlowEdge } from "./BoardEdgeView";
import { hasDenseEdgeLayer, type BoardCanvasNode, type toBoardFlow } from "./edge-flow";
import { createPanWindow, useWindowedBoard } from "./board-window";
import BoardPanLayer from "./BoardPanLayer";
import { BoardSelectionIds } from "./board-actions";
import { batchBoardPan } from "./board-pan";
import { AlignmentGuides } from "./AlignmentGuides";
import { GroupMoveContext, type GroupMove } from "./group-move";

import { CanvasCameraContext, createCanvasCamera, isDenseCanvas } from "./board-chart-overview";

const canvasLabels = {
  "controls.ariaLabel": "Масштаб",
  "controls.zoomIn.ariaLabel": "Приблизить",
  "controls.zoomOut.ariaLabel": "Отдалить",
  "controls.fitView.ariaLabel": "Вписать доску в окно",
  "minimap.ariaLabel": "Мини-карта доски",
};

type Scene = {
  scope?: string;
  movePreview?: Ref<(move: GroupMove | null) => void>;
  selection: ReadonlySet<string>;
  graph: ReturnType<typeof toBoardFlow>;
  selectedEdge: string | null;
  renderEdge: (edge: ReturnType<typeof toBoardFlow>["edges"][number]) => BoardFlowEdge;
};
type FlowProps = ReactFlowProps<BoardCanvasNode, BoardFlowEdge>;

// XYFlow forwards some handlers to every NodeWrapper and publishes others
// separately in its store. Changing the selection shouldn't invalidate them.
function useFlowHandlers(props: FlowProps) {
  const live = useRef(props);
  useLayoutEffect(() => { live.current = props; });
  return useMemo(() => {
    return {
      onNodesChange: (...args) => live.current.onNodesChange?.(...args),
      onEdgesChange: (...args) => live.current.onEdgesChange?.(...args),
      onConnect: (...args) => live.current.onConnect?.(...args),
      onNodeContextMenu: (...args) => live.current.onNodeContextMenu?.(...args),
      onNodeClick: (...args) => live.current.onNodeClick?.(...args),
      onNodeDoubleClick: (...args) => live.current.onNodeDoubleClick?.(...args),
      onNodeDragStart: (...args) => live.current.onNodeDragStart?.(...args),
      onNodeDragStop: (...args) => live.current.onNodeDragStop?.(...args),
      onSelectionDragStart: (...args) => live.current.onSelectionDragStart?.(...args),
      onSelectionDragStop: (...args) => live.current.onSelectionDragStop?.(...args),
      onEdgeClick: (...args) => live.current.onEdgeClick?.(...args),
      onMoveStart: (...args) => live.current.onMoveStart?.(...args),
      onMove: (...args) => live.current.onMove?.(...args),
      onMoveEnd: (...args) => live.current.onMoveEnd?.(...args),
      isValidConnection: connection => live.current.isValidConnection?.(connection) ?? true,
    } satisfies FlowProps;
  }, []);
}

// Keep ReactFlow and the windowing queue out of pointer updates.
function GroupMoveProvider({ scene, children }: { scene: Scene; children: ReactNode }) {
  const [preview, setMove] = useState<GroupMove | null>(null);
  useImperativeHandle(scene.movePreview, () => setMove, []);
  const move = preview?.ids === scene.selection ? preview : null;
  return <GroupMoveContext.Provider value={move}>{children}</GroupMoveContext.Provider>;
}

// XYFlow controls transform. An independent translation moves the mounted
// cards, internal paths and their portalled captions in one paint without
// publishing a new graph on every pointer event. Rebind on window changes.
function MovingGroup({ graph, complete }: { graph: Scene["graph"]; complete: boolean }) {
  const move = useContext(GroupMoveContext);
  const ids = move?.ids;
  const store = useStoreApi();
  const elements = useRef<(HTMLElement | SVGElement)[]>([]);
  // When the whole board moves there are no crossing arrows, stationary
  // objects or slide backgrounds. Translate the whole viewport once.
  const all = useMemo(() => complete && !!ids && ids.size > 20 &&
    graph.nodes.every(node => ids.has(node.id)), [complete, graph, ids]);
  const scale = useStore(state => all ? state.transform[2] : 1);
  useLayoutEffect(() => {
    if (!ids) return;
    const root = store.getState().domNode;
    if (!root) return;
    const viewport = all && root.querySelector<HTMLElement>(".react-flow__viewport");
    if (viewport) {
      viewport.classList.add("board-group-moving");
      elements.current = [viewport];
      return () => {
        viewport.classList.remove("board-group-moving");
        viewport.style.removeProperty("translate");
        elements.current = [];
      };
    }
    // On large groups move the outer SVG together with its marker. XYFlow
    // gives each edge its own SVG. Never translate a shared container.
    const artwork = Array.from(root.querySelectorAll<HTMLElement | SVGElement>("[data-board-group-edge]"),
      item => ids.size > 20 && item instanceof SVGElement &&
        item.ownerSVGElement?.parentElement?.classList.contains("react-flow__edges")
        ? item.ownerSVGElement : item);
    for (const layer of artwork) layer.classList.add("board-group-moving");
    elements.current = [
      ...Array.from(root.querySelectorAll<HTMLElement>(".react-flow__node"))
        .filter(node => node.dataset.id && ids.has(node.dataset.id)),
      ...artwork,
    ];
    return () => {
      for (const layer of artwork) layer.classList.remove("board-group-moving");
      for (const element of elements.current) element.style.removeProperty("translate");
      elements.current = [];
    };
  }, [store, graph, ids, all]);
  useLayoutEffect(() => {
    if (!move) return;
    const offset = `${move.dx * scale}px ${move.dy * scale}px`;
    for (const element of elements.current) element.style.translate = offset;
  });
  return move && <AlignmentGuides guides={move.guides} />;
}

// Keep camera window changes below the workspace and its event handlers.
// React Flow publishes an individual store update for each changed callback.
function WorkspaceFlow({ scene, ...props }: FlowProps & { scene: Scene; ref?: Ref<HTMLDivElement> }) {
  const { graph, scope, selectedEdge, renderEdge } = scene;
  const pan = useMemo(() => scope ? createPanWindow() : undefined, [scope]);
  const visible = useWindowedBoard(graph, scope, selectedEdge, pan);
  const store = useStoreApi();
  // Keep the callbacks of already visible arrows stable across preview batches.
  const edgeCache = useMemo(() => new WeakMap<Scene["graph"]["edges"][number], BoardFlowEdge>(), [renderEdge]);
  const edges = useMemo(() => visible.edges.map(item => {
    let edge = edgeCache.get(item);
    if (!edge) {
      edge = renderEdge(item);
      edgeCache.set(item, edge);
    }
    return edge;
  }), [visible.edges, edgeCache, renderEdge]);
  const denseEdges = useMemo(() => !!scope && hasDenseEdgeLayer(graph), [scope, graph]);
  const handlers = useFlowHandlers({
    ...props,
    onMoveStart(event, viewport) {
      if (pan && event) {
        pan.moving = true;
        // XYFlow emits moveStart before changing scale for a pinch. Keep
        // imperative viewport changes (fit, search, reveal) on the normal path.
        pan.zooming = (event.type === "wheel" && event.ctrlKey) || event.type.startsWith("touch");
      }
      props.onMoveStart?.(event, viewport);
    },
    onMoveEnd(event, viewport) {
      pan?.finish();
      props.onMoveEnd?.(event, viewport);
    },
  });
  useEffect(() => {
    if (!pan) return;
    const root = store.getState().domNode;
    if (!root) return;
    // XYFlow translates the camera before firing onMoveStart for the first
    // wheel event. A single large impulse can already leave the live area.
    let armed: number | undefined;
    const prime = (event: WheelEvent) => {
      if (pan.moving || event.defaultPrevented || event.ctrlKey ||
          (event.target instanceof Element && event.target.closest(".nowheel"))) return;
      const before = store.getState().transform;
      pan.moving = true;
      armed = requestAnimationFrame(() => {
        armed = undefined;
        // A nested control may have consumed the event instead.
        if (before === store.getState().transform) pan.moving = false;
      });
    };
    // A click can interrupt trackpad inertia. Prioritise the object under
    // the pointer ahead of the normal centre-first restoration queue.
    const interrupt = (event: PointerEvent) => {
      if (!pan.snapshot()) return;
      const { transform: [tx, ty, zoom] } = store.getState();
      const rect = root.getBoundingClientRect();
      const x = (event.clientX - rect.x - tx) / zoom;
      const y = (event.clientY - rect.y - ty) / zoom;
      flushSync(() => pan.finish({ x, y, right: x + 1, bottom: y + 1 }));
      // The inert preview hit the pane. Let the native mousedown reach
      // the newly mounted node rather than starting a marquee beneath it.
      if (event.target instanceof Element && event.target.classList.contains("react-flow__pane") &&
          root.ownerDocument.elementFromPoint?.(event.clientX, event.clientY)?.closest(".react-flow__node, .react-flow__edge"))
        event.stopPropagation();
    };
    root.addEventListener("wheel", prime, { capture: true, passive: true });
    root.addEventListener("pointerdown", interrupt, true);
    return () => {
      if (armed !== undefined) cancelAnimationFrame(armed);
      root.removeEventListener("wheel", prime, true);
      root.removeEventListener("pointerdown", interrupt, true);
    };
  }, [pan, store]);
  return (
    <BoardSelectionIds.Provider value={scene.selection}>
      <GroupMoveProvider scene={scene}>
        <ReactFlow {...props} {...handlers} nodes={visible.nodes} edges={edges}
          data-board-dense-edges={denseEdges || undefined}>
          <MovingGroup graph={visible} complete={!!scope && visible.nodes.length === graph.nodes.length} />
          {pan && <BoardPanLayer pan={pan} graph={graph} />}
          {props.children}
        </ReactFlow>
      </GroupMoveProvider>
    </BoardSelectionIds.Provider>
  );
}

export default function BoardFlow({
  gestureScope,
  presentation = false,
  scene,
  ...props
}: FlowProps & {
  gestureScope: string;
  presentation?: boolean;
  scene?: Scene;
}) {
  const [oppositeNode, setOppositeNode] = useState<string | null>();
  const endpointDrag = useMemo(
    () => presentation ? { oppositeNode: undefined } : { oppositeNode, setOppositeNode },
    [presentation, oppositeNode],
  );
  const host = useRef<HTMLDivElement>(null);
  const boardWheel = useRef(false);
  const movingViewport = useRef<Element | null>(null);
  const settleFrame = useRef<number | null>(null);
  const dense = useMemo(
    () => !presentation && isDenseCanvas(props.nodes ?? []),
    [presentation, props.nodes],
  );
  // Like React Flow, read the initial zoom just once for this board or slide.
  const camera = useMemo(
    () => createCanvasCamera(props.defaultViewport?.zoom ?? 1),
    [gestureScope],
  );
  const hasGrid = useMemo(() => dense && props.nodes?.some(node =>
    node.type === "artifact" && !node.hidden && !node.data.sourceOnly && isBoardTableCard(node.data)),
    [dense, props.nodes]);
  useEffect(() => {
    if (hasGrid && camera.snapshot().phase === "overview") return prepareBoardGrid();
  }, [hasGrid, camera]);
  // A board can cross the density threshold while the camera stands still.
  const currentZoom = useRef(props.defaultViewport?.zoom ?? 1);
  const syncLabels = (zoom: number) => {
    currentZoom.current = zoom;
    if (dense && host.current) syncEdgeLabelScale(host.current, zoom);
  };

  // Settle shortcut size and grid resolution once per gesture without
  // subscribing every table to viewport updates.
  const syncBoardScale = (zoom: number) => {
    if (presentation || !host.current || zoom <= 0) return;
    if (dense) camera.settleScale(zoom);
    else host.current.style.setProperty("--board-action-unit", `${1 / zoom}px`);
    host.current.toggleAttribute("data-board-zoomed-in", zoom > 1);
    host.current.toggleAttribute("data-board-camera-overview", dense && camera.snapshot().phase === "overview");
  };
  useLayoutEffect(() => {
    const root = host.current;
    if (!root || presentation) return;
    syncBoardScale(currentZoom.current);
    if (dense) syncEdgeLabelScale(root, currentZoom.current);
    return () => {
      root.removeAttribute("data-board-camera-overview");
      if (dense) syncEdgeLabelScale(root, null);
      else root.style.removeProperty("--board-action-unit");
    };
  }, [dense, camera, presentation]);

  function cancelSettle() {
    if (settleFrame.current !== null) cancelAnimationFrame(settleFrame.current);
    settleFrame.current = null;
  }
  function beginCameraMove() {
    cancelSettle();
    if (movingViewport.current) return;
    movingViewport.current = host.current?.querySelector(".react-flow__viewport") ?? null;
    movingViewport.current?.classList.add("board-camera-moving");
  }
  function finishCameraMove() {
    cancelSettle();
    movingViewport.current?.classList.remove("board-camera-moving", "board-camera-zooming");
    movingViewport.current = null;
  }

  useEffect(() => {
    const pane = dense && props.panOnScroll && host.current?.querySelector(".react-flow__pane");
    if (pane) return batchBoardPan(pane);
  }, [gestureScope, dense, props.panOnScroll]);

  useEffect(() => {
    boardWheel.current = false;
    const element = host.current;
    if (!element) return;
    const reset = () => {
      boardWheel.current = false;
      finishCameraMove();
    };
    const continueBoardGesture = (event: WheelEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest(".nowheel")) return;
      // An expanded grid may cover the whole canvas. Its cells must allow
      // starting a pan as well as continuing one from the surrounding board.
      if (!boardWheel.current && (
        !target.closest('.sql-table-grid[data-table-scrollable="false"]') ||
        target.closest("input, textarea, [contenteditable=true], .ag-cell-inline-editing")
      )) return;
      const pane = element.querySelector(".react-flow__pane");
      if (!pane) return;

      // Keep the gesture with the board when moving content passes under the
      // pointer. XYFlow still owns speed, pinch zoom and its wheel-idle timeout.
      event.preventDefault();
      event.stopPropagation();
      pane.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          deltaZ: event.deltaZ,
          deltaMode: event.deltaMode,
          clientX: event.clientX,
          clientY: event.clientY,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
        }),
      );
    };
    element.addEventListener("wheel", continueBoardGesture, {
      capture: true,
      passive: false,
    });
    element.addEventListener("pointerdown", reset, true);
    window.addEventListener("blur", reset);
    return () => {
      reset();
      element.removeEventListener("wheel", continueBoardGesture, true);
      element.removeEventListener("pointerdown", reset, true);
      window.removeEventListener("blur", reset);
    };
  }, [gestureScope]);

  const surface: FlowProps = {
    ariaLabelConfig: canvasLabels,
    ...props,
    onInit: (instance) => {
      const zoom = instance.getZoom();
      syncBoardScale(zoom);
      syncLabels(zoom);
      props.onInit?.(instance);
    },
    onMoveStart: (event, viewport) => {
      boardWheel.current = event?.type === "wheel";
      if (event || dense) beginCameraMove();
      props.onMoveStart?.(event, viewport);
    },
    onMove: (event, viewport) => {
      if (event?.type === "wheel") boardWheel.current = true;
      if (viewport.zoom !== currentZoom.current) {
        movingViewport.current?.classList.add("board-camera-zooming");
        syncLabels(viewport.zoom);
        camera.syncZoom(viewport.zoom);
      }
      props.onMove?.(event, viewport);
    },
    onMoveEnd: (event, viewport) => {
      boardWheel.current = false;
      syncLabels(viewport.zoom);
      camera.syncZoom(viewport.zoom);
      // Animated setViewport calls may emit an end event per frame.
      // Wait one quiet frame before mounting grids or invalidating the
      // entire canvas with an inherited CSS variable.
      const settle = () => {
        finishCameraMove();
        syncBoardScale(viewport.zoom);
      };
      if (dense && !event) {
        beginCameraMove();
        settleFrame.current = requestAnimationFrame(() => {
          settleFrame.current = requestAnimationFrame(settle);
        });
      } else settle();
      props.onMoveEnd?.(event, viewport);
    },
  };
  return (
    <CanvasCameraContext.Provider value={dense ? camera : null}>
      <BoardEndpointDrag.Provider value={endpointDrag}>
        {scene
          ? <WorkspaceFlow {...surface} scene={scene} ref={host} />
          : <ReactFlow {...surface} ref={host} />}
      </BoardEndpointDrag.Provider>
    </CanvasCameraContext.Provider>
  );
}
