import { useEffect, useMemo, useRef, useState } from "react";
import { ReactFlow, type ReactFlowProps } from "@xyflow/react";
import { BoardEndpointDrag } from "./BoardEndpointDrag";
import type { BoardFlowEdge } from "./BoardEdgeView";
import type { BoardCanvasNode } from "./edge-flow";

import {
  CanvasChartDetailContext,
  chartDetailAtZoom,
  fullChartDetail,
} from "./board-chart-overview";

export default function BoardFlow({
  gestureScope,
  presentation = false,
  largeChartBoard = false,
  ...props
}: ReactFlowProps<BoardCanvasNode, BoardFlowEdge> & {
  gestureScope: string;
  presentation?: boolean;
  largeChartBoard?: boolean;
}) {
  const [oppositeNode, setOppositeNode] = useState<string | null>();
  const endpointDrag = useMemo(
    () => presentation ? { oppositeNode: undefined } : { oppositeNode, setOppositeNode },
    [presentation, oppositeNode],
  );
  const host = useRef<HTMLDivElement>(null);
  const boardWheel = useRef(false);
  const movingViewport = useRef<Element | null>(null);

  // Settle shortcut size and grid resolution once per gesture without
  // subscribing every table to viewport updates.
  const syncBoardScale = (zoom: number) => {
    if (presentation || !host.current || zoom <= 0) return;
    host.current.style.setProperty("--board-action-unit", `${1 / zoom}px`);
    host.current.toggleAttribute("data-board-zoomed-in", zoom > 1);
  };

  function finishCameraMove() {
    movingViewport.current?.classList.remove("board-camera-moving");
    movingViewport.current = null;
  }

  const initialDetail = () => ({
    scope: gestureScope,
    detail: chartDetailAtZoom(
      fullChartDetail,
      props.defaultViewport?.zoom ?? 1,
    ),
  });
  const [camera, setCamera] = useState(initialDetail);
  const latestCamera = useRef(camera);
  if (camera.scope !== gestureScope) {
    latestCamera.current = initialDetail();
    setCamera(latestCamera.current);
  }
  const syncZoom = (zoom: number) => {
    const previous = latestCamera.current;
    if (previous.scope !== gestureScope) return;
    const next = chartDetailAtZoom(previous.detail, zoom);
    if (next === previous.detail) return;
    // Track rapid reversals even if React batches consecutive zoom events.
    latestCamera.current = { scope: gestureScope, detail: next };
    setCamera(latestCamera.current);
  };

  useEffect(() => {
    boardWheel.current = false;
    const element = host.current;
    if (!element) return;
    const reset = () => {
      boardWheel.current = false;
      finishCameraMove();
    };
    const continueBoardGesture = (event: WheelEvent) => {
      if (!boardWheel.current || !(event.target instanceof Element)) return;
      if (!event.target.closest(".nowheel")) return;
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

  return (
    <CanvasChartDetailContext.Provider
      value={largeChartBoard ? camera.detail : fullChartDetail}
    >
      <BoardEndpointDrag.Provider value={endpointDrag}>
        <ReactFlow<BoardCanvasNode, BoardFlowEdge>
          {...props}
          ref={host}
          onInit={(instance) => {
            syncBoardScale(instance.getZoom());
            props.onInit?.(instance);
          }}
          onMoveStart={(event, viewport) => {
            boardWheel.current = event?.type === "wheel";
            if (event && !movingViewport.current) {
              movingViewport.current = host.current?.querySelector(".react-flow__viewport") ?? null;
              movingViewport.current?.classList.add("board-camera-moving");
            }
            props.onMoveStart?.(event, viewport);
          }}
          onMove={(event, viewport) => {
            if (event?.type === "wheel") boardWheel.current = true;
            syncZoom(viewport.zoom);
            props.onMove?.(event, viewport);
          }}
          onMoveEnd={(event, viewport) => {
            boardWheel.current = false;
            finishCameraMove();
            syncBoardScale(viewport.zoom);
            syncZoom(viewport.zoom);
            props.onMoveEnd?.(event, viewport);
          }}
        />
      </BoardEndpointDrag.Provider>
    </CanvasChartDetailContext.Provider>
  );
}
