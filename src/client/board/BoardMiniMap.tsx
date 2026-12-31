import { memo, useEffect, useId, useMemo, useRef, type CSSProperties } from "react";
import { Panel, useStore, useStoreApi, type ReactFlowState } from "@xyflow/react";
import { isMacPlatform } from "../shortcuts";
import type { BoardCanvasNode } from "./edge-flow";

const width = 120, height = 75;
const style = {
  width, height,
  "--xy-minimap-node-background-color-props": "var(--board-border)",
  "--xy-minimap-mask-background-color-props": "color-mix(in srgb, var(--board-bg) 72%, transparent)",
} as CSSProperties;

function rectangle(x: number, y: number, w: number, h: number) {
  return `M${x} ${y}h${w}v${h}h${-w}z`;
}

// Keep the full board on the map even when React Flow contains only nearby
// objects. Translating the camera must not walk or subscribe to all nodes.
function geometry(nodes: readonly BoardCanvasNode[]) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  let path = "";
  for (const node of nodes) {
    if (node.hidden || node.type !== "artifact" || node.data.sourceOnly) continue;
    const { x, y } = node.position;
    const w = node.measured?.width ?? node.width ?? 0;
    const h = node.measured?.height ?? node.height ?? 0;
    if (!w || !h) continue;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + w);
    bottom = Math.max(bottom, y + h);
    path += rectangle(x, y, w, h);
  }
  return { left, top, right, bottom, path };
}

const viewport = (state: ReactFlowState) => [state.width, state.height, ...state.transform] as const;

type Props = { nodes: readonly BoardCanvasNode[]; dragging?: boolean };
export default memo(function BoardMiniMap({ nodes }: Props) {
  const map = useMemo(() => geometry(nodes), [nodes]);
  const store = useStoreApi();
  const [canvasWidth, canvasHeight, tx, ty, zoom] = useStore(viewport,
    (a, b) => a.every((value, i) => value === b[i]));
  const svg = useRef<SVGSVGElement>(null);
  const label = useId();
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const x = -tx / zoom, y = -ty / zoom;
  const w = canvasWidth / zoom, h = canvasHeight / zoom;
  const left = Math.min(x, map.left), top = Math.min(y, map.top);
  const right = Math.max(x + w, map.right), bottom = Math.max(y + h, map.bottom);
  const scale = Math.max((right - left) / (width - 10), (bottom - top) / (height - 10), 0.001);
  const viewWidth = width * scale, viewHeight = height * scale;
  const viewX = (right + left - viewWidth) / 2, viewY = (bottom + top - viewHeight) / 2;

  useEffect(() => {
    const element = svg.current!;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const step = event.deltaMode === 1 ? 0.05 : event.deltaMode ? 1 : 0.002;
      const pinch = event.ctrlKey && isMacPlatform() ? 10 : 1;
      void store.getState().panZoom?.scaleBy(2 ** (-event.deltaY * step * pinch));
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [store]);

  function pan(dx: number, dy: number) {
    const { panZoom, transform: [x, y, zoom], width, height, translateExtent } = store.getState();
    void panZoom?.setViewportConstrained(
      { x: x - dx * zoom, y: y - dy * zoom, zoom }, [[0, 0], [width, height]], translateExtent,
    );
  }

  return (
    <Panel position="top-right" className="react-flow__minimap" data-testid="rf__minimap" style={style}>
      <svg
        ref={svg} role="img" aria-labelledby={label} className="react-flow__minimap-svg"
        width={width} height={height} viewBox={`${viewX} ${viewY} ${viewWidth} ${viewHeight}`}
        style={{ touchAction: "none" }}
        onPointerDown={event => {
          if (event.button !== 0 || drag.current) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
        }}
        onPointerMove={event => {
          const point = drag.current;
          if (point?.id !== event.pointerId) return;
          const dx = event.clientX - point.x, dy = event.clientY - point.y;
          if (!point.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
          point.x = event.clientX;
          point.y = event.clientY;
          point.moved = true;
          pan(dx * scale, dy * scale);
        }}
        onPointerUp={event => {
          const point = drag.current;
          if (point?.id !== event.pointerId) return;
          drag.current = null;
          if (point.moved) return;
          const bounds = event.currentTarget.getBoundingClientRect();
          pan(viewX + (event.clientX - bounds.left) * scale - (x + w / 2),
            viewY + (event.clientY - bounds.top) * scale - (y + h / 2));
        }}
        onLostPointerCapture={event => {
          if (drag.current?.id === event.pointerId) drag.current = null;
        }}
      >
        <title id={label}>Мини-карта доски</title>
        <path className="react-flow__minimap-node" d={map.path} />
        <path className="react-flow__minimap-mask" fillRule="evenodd" pointerEvents="none"
          d={rectangle(viewX, viewY, viewWidth, viewHeight) + rectangle(x, y, w, h)} />
      </svg>
    </Panel>
  );
// Rebuild the full-board path once at drop, not on every pointer event.
// The store subscription still moves the mask during automatic panning.
}, (previous, next) => previous.dragging === next.dragging &&
  (next.dragging || previous.nodes === next.nodes));
