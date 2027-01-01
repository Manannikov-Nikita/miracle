import { chatWorkColor, type AgentEntityWork } from "../../shared/agent-work";
import { AgentWorkIndicator } from "../agents/AgentWorkIndicator";
import {
  use,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type RefObject,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import * as ContextMenu from "@radix-ui/react-context-menu";
import {
  BaseEdge,
  useStore,
  useViewport,
  type ReactFlowState,
  type Edge,
  type EdgeProps,
} from "@xyflow/react";
import type { BoardEdge } from "../../shared/types";
import BoardEdgeToolbar from "./BoardEdgeToolbar";
import LayerMenuItems from "./LayerMenuItems";
import { BoardActions } from "./board-actions";
import { GroupMoveContext } from "./group-move";
import { CanvasCameraContext } from "./board-chart-overview";
import { resolveBoardEdgeColors } from "../../shared/board-role-colors";
import { edgeAppearance, edgeBendPoint, edgeGeometry, hasExactEdgeMidpoint } from "./edge-appearance";
import {
  canonicalEdgeGeometry,
  pointAlongPath,
  type BoardEdgeGeometryPatch,
} from "./edge-geometry";
import useEdgeGestures from "./useEdgeGestures";
import "./board-edge.css";

export type { BoardEdgeGeometryPatch } from "./edge-geometry";

export type BoardEdgeViewData = {
  edge: BoardEdge;
  inSelection?: boolean;
  crossesSelection?: boolean;
  grouped?: boolean;
  editable: boolean;
  work?: AgentEntityWork;
  editing: boolean;
  gestureScope?: string;
  onEdit: () => void;
  onFinishEdit: () => void;
  onChange: (patch: Partial<Pick<BoardEdge, "label" | "appearance">>) => void;
  onGeometryChange: (
    patch: BoardEdgeGeometryPatch,
    expected?: BoardEdge,
  ) => void;
  onSelect?: () => void;
  onClose: () => void;
};
export type BoardFlowEdge = Edge<BoardEdgeViewData, "board">;
const selectZoom = (state: ReactFlowState) => state.transform[2];
const unitZoom = () => 1;
const labelTargetZoom = 12 / 14;
const maxLabelScale = 1.75;
export const edgeLabelScale = (zoom: number) => clamp(labelTargetZoom / zoom, 1, maxLabelScale);
// Outside this interval the caption has already reached its scale limit.
// Return the same value so camera updates can skip the entire edge.
const selectLabelZoom = (state: ReactFlowState) =>
  clamp(selectZoom(state), labelTargetZoom / maxLabelScale, labelTargetZoom);
const labelHosts = new WeakMap<HTMLElement, HTMLElement>();
function labelHost(root: HTMLElement | null) {
  if (!root) return null;
  const cached = labelHosts.get(root);
  if (cached && root.contains(cached)) return cached;
  // EdgeLabelRenderer targets this same XYFlow layer. Its selector searches
  // the entire canvas DOM once per mounted edge on every camera event.
  const host = root.querySelector<HTMLElement>(".react-flow__edgelabel-renderer");
  if (host) labelHosts.set(root, host);
  return host;
}
const selectLabelHost = (state: ReactFlowState) => labelHost(state.domNode);
const scaleProperty = "--board-edge-label-scale";
export function syncEdgeLabelScale(root: HTMLElement, zoom: number | null) {
  const layer = labelHost(root);
  if (!layer) return;
  if (zoom === null) {
    layer.style.removeProperty(scaleProperty);
    return;
  }
  const scale = String(edgeLabelScale(zoom));
  // Restrict inherited style invalidation to the overlay, never the node tree.
  if (layer.style.getPropertyValue(scaleProperty) !== scale)
    layer.style.setProperty(scaleProperty, scale);
}
function EdgeOverlay({ children }: { children: ReactNode }) {
  const host = useStore(selectLabelHost);
  return host && createPortal(children, host);
}

function EdgeLayerMenu({
  data,
  dragging,
  children,
}: {
  data: BoardEdgeViewData;
  dragging: boolean;
  children: ReactElement;
}) {
  const actions = useContext(BoardActions);
  if (!data.editable || data.editing || !actions.editable || !actions.layerMove)
    return children;
  return (
    <ContextMenu.Root
      modal={false}
      onOpenChange={(open) => {
        if (open) data.onSelect?.();
      }}
    >
      <ContextMenu.Trigger
        asChild
        disabled={dragging}
        aria-haspopup="menu"
        onContextMenu={(event) => {
          if (dragging) return;
          event.stopPropagation();
          // Radix restores focus to the active element when the menu closes.
          event.currentTarget.closest<HTMLElement | SVGGraphicsElement>(
            "button, .react-flow__edge",
          )?.focus({ preventScroll: true });
          // Edges only have ordering commands. Select a lone edge without
          // opening an empty popup.
          if (!actions.layerMove?.("edge", data.edge.id, "up") &&
              !actions.layerMove?.("edge", data.edge.id, "down")) {
            event.preventDefault();
            data.onSelect?.();
          }
        }}
      >
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          aria-label="Слои стрелки"
          className="dropdown-menu board-card-menu nodrag nopan nowheel"
          collisionPadding={8}
          onKeyDown={(event) => event.stopPropagation()}
          onKeyUp={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <LayerMenuItems actions={actions} kind="edge" id={data.edge.id} />
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

function EdgeCaption({
  data,
  x,
  y,
  zoom,
  scale,
  selected,
  onKeyboardFinish,
  gestures,
  labelRef,
}: {
  data: BoardEdgeViewData;
  x: number;
  y: number;
  zoom: number;
  scale?: number;
  selected: boolean;
  onKeyboardFinish: () => void;
  gestures: ReturnType<typeof useEdgeGestures>;
  labelRef: { current: HTMLElement | null };
}) {
  const label = data.edge.label ?? "";
  const [draft, setDraft] = useState(label);
  const input = useRef<HTMLInputElement>(null);
  const completed = useRef(false);
  const previousLabel = useRef(label);
  useEffect(() => {
    // A remote label wins over an unfinished local draft. Merely reading the
    // new version must never turn into a write of the previous version.
    const remoteChanged = previousLabel.current !== label;
    previousLabel.current = label;
    setDraft(label);
    completed.current = false;
    if (data.editing && data.editable && !remoteChanged) {
      input.current?.focus({ preventScroll: true });
      input.current?.select();
    }
  }, [data.edge.id, data.editing, label, data.editable]);
  const finish = (save: boolean) => {
    if (completed.current || !data.editing || !data.editable) return;
    completed.current = true;
    if (save && draft !== label) data.onChange({ label: draft });
    data.onFinishEdit();
  };
  const position: CSSProperties = { left: x, top: y };
  if (data.editing && data.editable)
    return (
      <input
        ref={input}
        className="board-edge-input nodrag nopan nowheel nokey"
        aria-label="Подпись стрелки"
        placeholder="Подпись"
        maxLength={500}
        value={draft}
        style={{
          ...position,
          width: `${Math.min(320, Math.max(140, draft.length * 7 + 24))}px`,
          transform: `translate(-50%, -50%) scale(${1 / zoom})`,
        }}
        onPointerDown={(event) => event.stopPropagation()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" || event.key === "Escape") {
            event.preventDefault();
            finish(event.key === "Enter");
            onKeyboardFinish();
          }
        }}
      />
    );
  if (!label) return null;
  if (scale !== undefined) position.transform = `translate(-50%, -50%) scale(${scale})`;
  return data.editable ? (
    <EdgeLayerMenu data={data} dragging={!!gestures.preview}>
      <button
        ref={(element) => {
          labelRef.current = element;
        }}
        type="button"
        className="board-edge-label nodrag nopan nokey"
        data-board-group-edge={data.inSelection || undefined}
        data-selected={selected || undefined}
        data-dragging={gestures.preview?.kind === "label" || undefined}
        style={position}
        title="Перетащите подпись или нажмите, чтобы изменить текст"
        data-shortcut="← ↑ ↓ →"
        onDragStart={event => event.preventDefault()}
        onPointerDown={(event) => gestures.begin("label", event)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            data.onClose();
          } else gestures.keyboard("label", event);
        }}
        onClick={(event) => {
          event.stopPropagation();
          if (gestures.consumeClick()) return;
          data.onEdit();
        }}
      >
        {label}
      </button>
    </EdgeLayerMenu>
  ) : (
    <span
      ref={(element) => {
        labelRef.current = element;
      }}
      className="board-edge-label"
      data-board-group-edge={data.inSelection || undefined}
      style={position}
    >
      {label}
    </span>
  );
}

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(value, Math.max(min, max)));

// Only the selected edge has screen-space UI that must follow every pan.
function EdgeToolbarAnchor({
  data,
  x,
  y,
  clearance,
  grips,
  toolbar,
}: {
  data: BoardEdgeViewData;
  x: number;
  y: number;
  clearance: number;
  grips: { x: number; y: number }[];
  toolbar: RefObject<HTMLDivElement | null>;
}) {
  const viewport = useViewport();
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const [toolbarHeight, setToolbarHeight] = useState(42);
  useLayoutEffect(() => {
    const element = toolbar.current;
    if (!element) return;
    const measure = () => {
      if (element.offsetHeight) setToolbarHeight(element.offsetHeight);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [toolbar, width]);
  const centerX = x * viewport.zoom + viewport.x;
  const centerY = y * viewport.zoom + viewport.y;
  const resettable = !!data.edge.bend && data.edge.appearance?.path !== "straight";
  const toolbarWidth = Math.min(resettable ? 264 : 228, Math.max(168, width - 24));
  const toolbarX = clamp(
    centerX - toolbarWidth / 2,
    12,
    width - toolbarWidth - 12,
  );
  // Moving past the bend can put the toolbar over an endpoint. Check handles
  // in order from the label outwards, ignoring those beyond the toolbar width.
  const offsets = grips.flatMap((grip) => {
    const gripX = grip.x * viewport.zoom + viewport.x;
    return gripX > toolbarX - 14 && gripX < toolbarX + toolbarWidth + 14
      ? [(grip.y - y) * viewport.zoom] : [];
  }).sort((a, b) => Math.abs(a) - Math.abs(b));
  const avoidGrips = (side: number) => offsets.reduce((gap, offset) => {
    const distance = side * offset;
    return distance < gap + toolbarHeight + 14 ? Math.max(gap, distance + 18) : gap;
  }, clearance);
  const aboveY = centerY - toolbarHeight - avoidGrips(-1);
  const belowY = centerY + avoidGrips(1);
  // Keep the side between an offset label and its attachment point clear.
  const preferBelow = (data.edge.labelOffset?.y ?? 0) > 0;
  const below = belowY + toolbarHeight <= height - 12
    ? preferBelow || aboveY < 12
    : aboveY < 12 && centerY < height / 2;
  const toolbarY = clamp(
    below ? belowY : aboveY,
    12,
    height - toolbarHeight - 12,
  );
  return (
    <div
      ref={toolbar}
      className="board-edge-toolbar-anchor"
      style={{
        left: (toolbarX - viewport.x) / viewport.zoom,
        top: (toolbarY - viewport.y) / viewport.zoom,
        width: toolbarWidth,
        transform: `scale(${1 / viewport.zoom})`,
      }}
    >
      <BoardEdgeToolbar
        appearance={data.edge.appearance}
        onSlide={!!data.edge.slideId}
        onResetBend={resettable
          ? () => data.onGeometryChange({ bend: undefined }, data.edge)
          : undefined}
        onEdit={data.onEdit}
        onClose={data.onClose}
        onChange={(appearance) => data.onChange({ appearance })}
      />
    </div>
  );
}

// Share the actual SVG paint with the inert pan layer, without its hit area.
export function useBoardEdgePaint(edge?: BoardEdge, workColor?: string) {
  const markerId = `board-edge-arrow-${useId().replaceAll(":", "")}`;
  const { roleColors } = useContext(BoardActions);
  const resolved = edge && roleColors ? resolveBoardEdgeColors(edge, roleColors) : edge;
  const appearance = edgeAppearance(resolved?.appearance);
  const stroke = workColor ?? appearance.color;
  const marker = (appearance.startArrow || appearance.endArrow) && (
    <defs>
      {/* Anchor inside the triangle so it covers the round line cap up to 3 px. */}
      <marker
        id={markerId}
        viewBox="0 0 8 8"
        markerWidth={8 + appearance.width * 2}
        markerHeight={8 + appearance.width * 2}
        refX="6"
        refY="4"
        orient="auto-start-reverse"
        markerUnits="userSpaceOnUse"
      >
        <path d="M0 0L8 4L0 8Z" fill={stroke} />
      </marker>
    </defs>
  );
  const line = {
    markerStart: appearance.startArrow ? `url(#${markerId})` : undefined,
    markerEnd: appearance.endArrow ? `url(#${markerId})` : undefined,
    style: {
      stroke,
      strokeWidth: appearance.width,
      strokeDasharray: appearance.dash,
      strokeLinecap: "round" as const,
    },
  };
  return { marker, line };
}

// Keep arc-length measurements across handoffs between the two renderers.
// Attached nodes can move independently of the edge, so verify the path too.
type LabelPoint = { path: string; position: number; x: number; y: number };
const labelPoints = new WeakMap<BoardEdge, LabelPoint>();
export function useEdgeLabelPoint(
  root: RefObject<SVGElement | null>,
  edge: BoardEdge | undefined,
  path: string,
  position: number,
) {
  const [point, setPoint] = useState(() => edge && labelPoints.get(edge));
  const measured = point?.path === path && point.position === position;
  useLayoutEffect(() => {
    if (!edge || measured) return;
    const element = root.current?.querySelector<SVGPathElement>(".react-flow__edge-path");
    const anchor = pointAlongPath(element, position);
    if (!anchor) return;
    const next = { path, position, ...anchor };
    labelPoints.set(edge, next);
    setPoint(next);
  }, [root, edge, path, position, measured]);
  return measured ? point : undefined;
}

export default function BoardEdgeView(props: EdgeProps<BoardFlowEdge>) {
  const data = props.data;
  const camera = useContext(CanvasCameraContext);
  // Group members have no individual editing grips. Their captions can
  // follow the shared overlay scale, even while the whole group is selected.
  const needsZoom = data?.work || (data?.editable && (props.selected || data.editing))
    || (camera && props.selected);
  const sharedScale = !!camera && !needsZoom;
  const zoom = useStore(needsZoom ? selectZoom : data?.edge.label && !sharedScale ? selectLabelZoom : unitZoom);
  const toolbar = useRef<HTMLDivElement>(null);
  const edgeGroup = useRef<SVGGElement>(null);
  const labelRef = useRef<HTMLElement | null>(null);
  const [labelSize, setLabelSize] = useState({ width: 0, height: 30 });
  const labelScale = edgeLabelScale(zoom);
  // Only arrows crossing the selection need a different route during a drag.
  const move = data?.crossesSelection ? use(GroupMoveContext) : null;
  const canonical = canonicalEdgeGeometry(!move ? props : move.ids.has(props.source)
    ? { ...props, sourceX: props.sourceX + move.dx, sourceY: props.sourceY + move.dy }
    : { ...props, targetX: props.targetX + move.dx, targetY: props.targetY + move.dy }, data?.edge);
  // Only a selected, editable edge exposes a bend handle and its gestures.
  const canonicalBend = props.selected && data?.editable && !data.editing
    ? edgeBendPoint(canonical, data.edge.appearance, data.edge.bend)
    : undefined;
  const measuredPath = () =>
    edgeGroup.current?.querySelector<SVGPathElement>(".react-flow__edge-path");
  const gestures = useEdgeGestures({
    edge: data?.edge,
    scope: data?.gestureScope,
    geometry: canonical,
    enabled: !!data?.editable && !data.editing && (!data.grouped || !!props.selected),
    path: measuredPath,
    bendPoint: canonicalBend,
    onCommit: data?.onGeometryChange,
    onSelect: data?.onSelect,
  });
  const geometry = gestures.preview?.geometry ?? canonical;
  const renderedAppearance = {
    ...data?.edge.appearance,
    path: gestures.preview?.path ?? data?.edge.appearance?.path,
  };
  const renderedBend = gestures.preview?.bend ?? data?.edge.bend;
  const bendPoint = canonicalBend && gestures.preview
    ? edgeBendPoint(geometry, renderedAppearance, renderedBend)
    : canonicalBend;
  const draggingLabel = gestures.preview?.kind === "label";
  const previewAnchor = gestures.preview?.labelAnchor;
  const labelPosition =
    gestures.preview?.labelPosition ?? data?.edge.labelPosition ?? 0.5;
  const [path, fallbackX, fallbackY] = edgeGeometry(
    geometry,
    renderedAppearance,
    renderedBend,
  );
  const needsLabelPoint = !!(
    data?.edge.label ||
    data?.editing ||
    data?.work ||
    (props.selected && data?.editable)
  );
  const midpoint = labelPosition === 0.5 && hasExactEdgeMidpoint(geometry, renderedAppearance, renderedBend);
  const labelPoint = useEdgeLabelPoint(
    edgeGroup, needsLabelPoint && !previewAnchor && !midpoint ? data?.edge : undefined, path, labelPosition,
  );
  useLayoutEffect(() => {
    const element = labelRef.current;
    if (!element || !props.selected) return;
    const measure = () => {
      const { offsetWidth: width, offsetHeight: height } = element;
      if (height) setLabelSize(old =>
        old.width === width && old.height === height ? old : { width, height });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [data?.edge.label, data?.editing, props.selected, data?.editable]);
  const workColor = data?.work && chatWorkColor(data.work.chatId);
  const { marker, line } = useBoardEdgePaint(data?.edge, workColor);
  if (!data) return null;
  const anchorX = previewAnchor?.x ?? labelPoint?.x ?? fallbackX;
  const anchorY = previewAnchor?.y ?? labelPoint?.y ?? fallbackY;
  const offset = draggingLabel ? gestures.preview?.labelOffset : data.edge.labelOffset;
  const x = anchorX + (offset?.x ?? 0);
  const y = anchorY + (offset?.y ?? 0);
  const halfHeight = data.edge.label ? labelSize.height * labelScale / 2 : 0;
  const overlapsGrip = !!bendPoint && !!data.edge.label &&
    Math.abs(bendPoint.x - x) <= labelSize.width * labelScale / 2 + 14 / zoom &&
    Math.abs(bendPoint.y - y) <= halfHeight + 14 / zoom;
  const gripSide = (offset?.y ?? 0) > 0 ? -1 : 1;
  const bendGrip = bendPoint && {
    x: bendPoint.x,
    y: overlapsGrip ? y + gripSide * (halfHeight + 18 / zoom) : bendPoint.y,
  };
  const showHandles = !!bendGrip && !draggingLabel;
  return (
    <>
      {marker}
      <EdgeLayerMenu data={data} dragging={!!gestures.preview}>
        <g
          ref={edgeGroup}
          data-board-group-edge={data.inSelection || undefined}
          className={`${data.editable && !data.editing ? "board-edge-draggable nodrag nopan" : ""}${data.work ? " board-edge-agent-work" : ""}`}
          onPointerDown={(event) => gestures.begin("line", event)}
          onClickCapture={(event) => {
            if (gestures.consumeClick()) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          onDoubleClick={(event) => {
            if (data.editable) {
              event.stopPropagation();
              data.onEdit();
            }
          }}
        >
          {showHandles && overlapsGrip && (
            <line
              x1={bendPoint.x}
              y1={bendPoint.y}
              x2={bendGrip.x}
              y2={bendGrip.y}
              stroke="var(--board-accent)"
              strokeDasharray="2 3"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
              opacity={0.6}
              pointerEvents="none"
            />
          )}
          {(props.selected || data.inSelection) && (
            <path
              className="board-edge-selection"
              d={path}
              fill="none"
              stroke={workColor ?? "var(--board-accent)"}
              strokeWidth={line.style.strokeWidth + 5}
              opacity={0.22}
              pointerEvents="none"
            />
          )}
          <BaseEdge
            id={props.id}
            path={path}
            interactionWidth={20}
            {...line}
          />
          {offset && props.selected && data.edge.label && (
            <g pointerEvents="none" aria-hidden="true">
              <line x1={anchorX} y1={anchorY} x2={x} y2={y}
                stroke="var(--board-accent)" strokeWidth={1} strokeDasharray="3 3"
                vectorEffect="non-scaling-stroke" opacity={0.75} />
              <circle cx={anchorX} cy={anchorY} r={3 / zoom} fill="var(--board-accent)" />
            </g>
          )}
        </g>
      </EdgeLayerMenu>
      {needsLabelPoint && <EdgeOverlay>
        {data.work && (
          <div
            className="board-edge-agent-indicator"
            data-board-group-edge={data.inSelection || undefined}
            style={{
              left: x,
              top: y - 24,
              transform: `translate(-50%, -100%) scale(${1 / zoom})`,
            }}
          >
            <AgentWorkIndicator work={data.work} compact />
          </div>
        )}
        <EdgeCaption
          data={data}
          x={x}
          y={y}
          zoom={zoom}
          scale={sharedScale ? undefined : labelScale}
          selected={!!props.selected || !!data.inSelection}
          gestures={gestures}
          labelRef={labelRef}
          onKeyboardFinish={() => {
            const target =
              toolbar.current?.querySelector<HTMLButtonElement>(
                'button[aria-label="Изменить подпись стрелки"]',
              ) ??
              edgeGroup.current?.closest<SVGGraphicsElement>(
                ".react-flow__edge",
              );
            target?.focus({ preventScroll: true });
          }}
        />
        {showHandles && (
          <button
            type="button"
            className="board-edge-bend nodrag nopan nowheel nokey"
            aria-label="Изгиб стрелки"
            data-tooltip="Изменить изгиб стрелки"
            data-shortcut="← ↑ ↓ →"
            style={{
              left: bendGrip.x,
              top: bendGrip.y,
              transform: `translate(-50%, -50%) scale(${1 / zoom}) rotate(45deg)`,
            }}
            onPointerDown={(event) => gestures.begin("bend", event)}
            onKeyDown={(event) => gestures.keyboard("bend", event)}
            onClick={(event) => {
              event.stopPropagation();
              gestures.consumeClick();
            }}
          />
        )}
        {showHandles &&
          (["source", "target"] as const).map((end) => (
            <button
              key={end}
              data-attached={(!!data.edge[end] && gestures.preview?.kind !== end) || undefined}
              type="button"
              className={`board-edge-endpoint nodrag nopan nowheel nokey${gestures.preview?.snap && gestures.preview.kind === end ? " board-edge-endpoint-snapping" : ""}`}
              aria-label={end === "source" ? "Начало стрелки" : "Конец стрелки"}
              data-shortcut="← ↑ ↓ →"
              style={{
                left: geometry[`${end}X`],
                top: geometry[`${end}Y`],
                transform: `translate(-50%, -50%) scale(${1 / zoom})`,
              }}
              onPointerDown={(event) => gestures.begin(end, event)}
              onKeyDown={(event) => gestures.keyboard(end, event)}
              onClick={(event) => {
                event.stopPropagation();
                gestures.consumeClick();
              }}
            />
          ))}
        {props.selected && data.editable && !draggingLabel && (
          <EdgeToolbarAnchor
            data={data}
            x={x}
            y={y}
            clearance={data.editing ? 28 : Math.max(24, halfHeight * zoom + 12)}
            grips={showHandles ? [
              bendGrip,
              { x: geometry.sourceX, y: geometry.sourceY },
              { x: geometry.targetX, y: geometry.targetY },
            ] : []}
            toolbar={toolbar}
          />
        )}
      </EdgeOverlay>}
    </>
  );
}
