import ImageContent from "./ImageContent";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  lazy,
  Suspense,
  type CSSProperties,
} from "react";
import {
  Handle,
  NodeResizer,
  Position,
  useStore,
  useUpdateNodeInternals,
  type ReactFlowState,
  type OnResizeStart,
  type OnResize,
  type OnResizeEnd,
  type ResizeParams,
  type NodeProps,
  type Node,
} from "@xyflow/react";
import {
  ArrowClockwise,
  Code,
  FileMd,
  SlidersHorizontal,
  Table,
  Trash,
} from "@phosphor-icons/react";
import type { BoardNodeData, ResultSet } from "../../shared/types";
import { CHART_HEADING_SIZES } from "../../shared/chart-appearance";
import ChartCardMenu from "./ChartCardMenu";
import ResultView from "./ResultView";
import { BoardChartOverviewContext } from "./board-chart-overview";
import { useCanvasChartViewport } from "./useCanvasChartViewport";
import { agentWorkColor, type AgentEntityWork } from "../../shared/agent-work";
import { AgentWorkIndicator } from "../agents/AgentWorkIndicator";
import MarkdownEditor from "./MarkdownEditor";
import StickyNoteEditor from "./StickyNoteEditor";
import ShapeContent from "./ShapeContent";
import TextBlockContent from "./TextBlockContent";
import { boardHandleOptions } from "./connection-sides";
import type { ResizeSides } from "./resize-snapping";
import { presentationColors } from "./presentation-colors";
import ShapeTransformControls, {
  type ShapeTransformPatch,
} from "./ShapeTransformControls";
import { normalizeRotation } from "./shape-rotation";
import LineTransformControls from "./LineTransformControls";
const handlePositions = {
  top: Position.Top,
  right: Position.Right,
  bottom: Position.Bottom,
  left: Position.Left,
};
export type ArtifactFlowNode = Node<
  BoardNodeData & {
    shapeFrame?: { x: number; y: number; width: number; height: number };
  },
  "artifact"
> & {
  slideId?: string;
};
export const BoardActions = createContext<{
  boardId: string;
  editable: boolean;
  presentation?: boolean;
  inspectPresentationCharts?: boolean;
  slideBackground?: string;
  reportChartStatus?: boolean;
  canEditNode?: (id: string) => boolean;
  canRemoveNode?: (id: string) => boolean;
  nodeWork?: (id: string) => AgentEntityWork | undefined;
  update: (id: string, patch: Partial<BoardNodeData>) => void;
  remove: (id: string) => void;
  refresh: (id: string) => void;
  openSource: (id: string) => void;
  inspect: (id: string) => void;
  metadata: (result: ResultSet) => void;
  resizeStart: (id: string, sides: ResizeSides, raw: ResizeParams) => void;
  resize: (id: string, raw: ResizeParams, moved: boolean) => void;
  shapeTransformStart?: (id: string) => boolean;
  shapeTransform?: (id: string, patch: ShapeTransformPatch) => void;
  shapeTransformEnd?: (id: string, cancelled: boolean) => void;
  busy: Record<string, boolean>;
  refreshing?: Record<string, boolean>;
}>({
  boardId: "",
  editable: false,
  update: () => {},
  remove: () => {},
  refresh: () => {},
  openSource: () => {},
  inspect: () => {},
  metadata: () => {},
  resizeStart: () => {},
  resize: () => {},
  busy: {},
});
const selectZoom = (state: ReactFlowState) => state.transform[2];
const unitZoom = () => 1;
const SqlTableView = lazy(() => import("./SqlTableView"));

// Selected handles track zoom even when the chart itself has no new props.
const ArtifactResult = memo(function ArtifactResult({
  id,
  data,
  inlineEditable,
}: {
  id: string;
  data: BoardNodeData;
  inlineEditable: boolean;
}) {
  const actions = useContext(BoardActions);
  const presentation = actions.presentation === true;
  return (
    <ResultView
      refreshing={actions.refreshing?.[id]}
      boardId={actions.boardId}
      nodeId={id}
      id={data.resultSetId!}
      view={data.view ?? "table"}
      chart={data.chart}
      customChart={data.customChart}
      visibleColumns={data.visibleColumns}
      table={data.table}
      visualTable={data.visualTable}
      visualTableEnabled={data.visualTableEnabled}
      onVisualTableChange={
        inlineEditable
          ? (visualTable) => actions.update(id, { visualTable })
          : undefined
      }
      onVisualTableToggle={
        inlineEditable
          ? (enabled, visualTable) =>
              actions.update(id, {
                visualTableEnabled: enabled,
                ...(visualTable ? { visualTable } : {}),
              })
          : undefined
      }
      onMetadata={actions.metadata}
      reportChartStatus={actions.reportChartStatus}
      presentationBackground={
        presentation ? (actions.slideBackground ?? "#ffffff") : undefined
      }
      onTableChange={
        inlineEditable ? (table) => actions.update(id, { table }) : undefined
      }
    />
  );
});

function ArtifactNode({
  id,
  data,
  selected,
  width,
  height,
  positionAbsoluteX,
  positionAbsoluteY,
}: NodeProps<ArtifactFlowNode>) {
  const actions = useContext(BoardActions);
  const editable = actions.editable && (actions.canEditNode?.(id) ?? true);
  const presentation = actions.presentation === true;
  const inspectable =
    actions.inspectPresentationCharts &&
    data.kind === "result" &&
    data.view === "chart";
  const freeform =
    data.kind === "shape" || data.kind === "text" || data.kind === "image";
  const inlineEditable = editable && !presentation;
  const colors = presentation
    ? presentationColors(actions.slideBackground ?? "#ffffff")
    : undefined;
  const work = actions.nodeWork?.(id);
  const workColor = work?.worker
    ? agentWorkColor(work.worker.color)
    : undefined;
  const content = useRef<HTMLDivElement>(null);
  const updateNodeInternals = useUpdateNodeInternals();
  const shapeType = data.kind === "shape" ? data.shape?.type : undefined;
  const needsZoom =
    (selected && editable) ||
    shapeType === "line" ||
    (!!work?.worker && (freeform || presentation));
  const zoom = useStore(needsZoom ? selectZoom : unitZoom);
  const canvasChart =
    data.kind === "result" && data.view === "chart" && !presentation;
  const chartCard =
    !presentation &&
    data.kind === "result" &&
    (data.view === "chart" || data.view === "custom");
  const chartViewport = useCanvasChartViewport(
    content,
    canvasChart,
    data.kind === "result" &&
      (!canvasChart || !!selected || !!actions.refreshing?.[id]),
    `${actions.boardId}:${id}`,
  );
  const shapeFrame = data.kind === "shape" ? data.shapeFrame : undefined;
  const rectangle = {
    x: positionAbsoluteX + (shapeFrame?.x ?? 0),
    y: positionAbsoluteY + (shapeFrame?.y ?? 0),
    width: shapeFrame?.width ?? width ?? 480,
    height: shapeFrame?.height ?? height ?? 300,
  };
  const rotation =
    data.kind === "shape" ? normalizeRotation(data.shape?.rotation ?? 0) : 0;
  const anchorGeometry = `${shapeType}:${rotation}:${width}:${height}`;
  const previousAnchorGeometry = useRef(anchorGeometry);
  useLayoutEffect(() => {
    // Shape rotation moves the anchors inside XYFlow's unrotated wrapper.
    if (previousAnchorGeometry.current !== anchorGeometry)
      updateNodeInternals(id);
    previousAnchorGeometry.current = anchorGeometry;
  }, [id, anchorGeometry, updateNodeInternals]);
  useLayoutEffect(() => {
    const element = content.current;
    if (!presentation || !element) return;
    // Keep slide contents in the accessibility tree while the canvas owns
    // keyboard interaction. Snapshot tables/charts may mount asynchronously.
    const preventTabStops = () => {
      for (const control of element.querySelectorAll<HTMLElement>(
        "a[href],button,input,select,textarea,iframe,[tabindex],[contenteditable]",
      )) {
        if (
          inspectable &&
          control.closest(".board-chart") &&
          control.matches('svg[role="img"], .bk-legend button')
        )
          continue;
        control.tabIndex = -1;
      }
    };
    preventTabStops();
    const observer = new MutationObserver(preventTabStops);
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [presentation, inspectable]);
  // Keep these handlers stable: XYFlow installs its raw resize calculation in
  // an effect keyed by the callback identities, including during the gesture.
  const resizeStart = useCallback<OnResizeStart>(
    (event, raw) => {
      const target = event.sourceEvent.target;
      const control =
        target instanceof Element
          ? target.closest(".react-flow__resize-control")
          : null;
      if (!control) return;
      actions.resizeStart(
        id,
        {
          left: control.classList.contains("left"),
          right: control.classList.contains("right"),
          top: control.classList.contains("top"),
          bottom: control.classList.contains("bottom"),
        },
        raw,
      );
    },
    [id, actions.resizeStart],
  );
  const resize = useCallback<OnResize>(
    (_, raw) => actions.resize(id, raw, true),
    [id, actions.resize],
  );
  const resizeEnd = useCallback<OnResizeEnd>(
    (_, raw) => actions.resize(id, raw, false),
    [id, actions.resize],
  );
  const article = (
    <article
      className={`board-artifact board-artifact-${data.kind}${presentation ? " presentation-artifact" : ""}${selected ? " board-artifact-selected" : ""}${work ? " agent-work-active" : ""}`}
      aria-label={data.title || (chartCard ? "График" : undefined)}
      data-chart-overview={chartViewport.overview || undefined}
      inert={actions.inspectPresentationCharts && !inspectable}
      data-agent-worker={work?.worker?.id}
      style={
        {
          "--board-resize-unit": `${1 / zoom}px`,
          "--agent-work-color": workColor,
          ...(data.kind === "shape" && {
            "--board-shape-rotation": `${rotation}deg`,
            ...(shapeFrame && {
              position: "absolute",
              left: shapeFrame.x,
              top: shapeFrame.y,
              width: shapeFrame.width,
              height: shapeFrame.height,
            }),
            transform: `rotate(${rotation}deg)`,
            transformOrigin: "center",
          }),
          ...(colors && {
            "--board-text": colors.text,
            "--board-muted": colors.muted,
            "--board-border": colors.grid,
            "--board-border-subtle": colors.grid,
            "--board-raised": colors.raised,
            "--board-accent": colors.accent,
          }),
        } as CSSProperties
      }
    >
      <NodeResizer
        minWidth={freeform ? 40 : data.kind === "markdown" ? 240 : 280}
        minHeight={freeform ? 40 : data.kind === "markdown" ? 140 : 180}
        isVisible={
          selected && editable && rotation === 0 && shapeType !== "line"
        }
        lineClassName="board-resize-line"
        handleClassName="board-resize-handle"
        autoScale={false}
        onResizeStart={resizeStart}
        onResize={resize}
        onResizeEnd={resizeEnd}
      />
      {selected &&
        editable &&
        data.kind === "shape" &&
        actions.shapeTransformStart &&
        actions.shapeTransform &&
        actions.shapeTransformEnd &&
        (shapeType === "line" ? (
          <LineTransformControls
            key={`${actions.boardId}:${id}`}
            shape={data.shape!}
            zoom={zoom}
            rectangle={rectangle}
            onStart={() => actions.shapeTransformStart!(id)}
            onChange={(patch) => actions.shapeTransform!(id, patch)}
            onEnd={(cancelled) => actions.shapeTransformEnd!(id, cancelled)}
          />
        ) : (
          <ShapeTransformControls
            key={`${actions.boardId}:${id}`}
            rotation={rotation}
            zoom={zoom}
            rectangle={rectangle}
            onStart={() => actions.shapeTransformStart!(id)}
            onChange={(patch) => actions.shapeTransform!(id, patch)}
            onEnd={(cancelled) => actions.shapeTransformEnd!(id, cancelled)}
          />
        ))}
      {/* Retain measured anchors for existing edges when a shape becomes a line. */}
      {boardHandleOptions.map(({ value, label }, index) => (
        <Handle
          key={value}
          id={value}
          type="source"
          position={
            handlePositions[
              boardHandleOptions[(index + Math.round(rotation / 90)) % 4].value
            ]
          }
          style={
            rotation !== 0
              ? {
                  left:
                    value === "left"
                      ? shapeType === "triangle"
                        ? "25%"
                        : "0%"
                      : value === "right"
                        ? shapeType === "triangle"
                          ? "75%"
                          : "100%"
                        : shapeType === "arrow"
                          ? "62%"
                          : "50%",
                  top:
                    value === "top"
                      ? "0%"
                      : value === "bottom"
                        ? "100%"
                        : "50%",
                  right: "auto",
                  bottom: "auto",
                  transform: "translate(-50%, -50%)",
                  ...(shapeType === "line" && {
                    visibility: "hidden",
                    pointerEvents: "none",
                  }),
                }
              : shapeType === "line"
                ? { visibility: "hidden", pointerEvents: "none" }
                : shapeType === "triangle" && value === "left"
                  ? { left: "25%" }
                  : shapeType === "triangle" && value === "right"
                    ? { right: "25%" }
                    : shapeType === "arrow" &&
                        (value === "top" || value === "bottom")
                      ? { left: "62%" }
                      : undefined
          }
          isConnectable={editable && shapeType !== "line"}
          title={
            shapeType === "line"
              ? undefined
              : `Соединить ${label.toLowerCase()}`
          }
          aria-hidden={shapeType === "line" || undefined}
          aria-label={
            shapeType === "line"
              ? undefined
              : `Соединить ${label.toLowerCase()}: ${data.title}`
          }
        />
      ))}
      {work?.worker && (presentation || freeform) && (
        <div className="board-node-agent-indicator">
          <AgentWorkIndicator work={work} />
        </div>
      )}
      {chartCard && (
        <header
          className="board-node-header board-chart-heading"
          onDoubleClick={() => actions.inspect(id)}
          style={
            {
              "--chart-title-size": `${data.titleFontSize ?? CHART_HEADING_SIZES.title}px`,
              "--chart-subtitle-size": `${data.subtitleFontSize ?? CHART_HEADING_SIZES.subtitle}px`,
            } as CSSProperties
          }
        >
          <div className="board-chart-captions">
            {data.title && <h3 title={data.title}>{data.title}</h3>}
            {data.subtitle && <p title={data.subtitle}>{data.subtitle}</p>}
          </div>
          <AgentWorkIndicator work={work} compact={!work?.worker} />
        </header>
      )}
      {!presentation && !freeform && !chartCard && (
        <header className="board-node-header">
          <AgentWorkIndicator work={work} compact={!work?.worker} />
          {data.kind !== "note" && (
            <>
              <span className="board-node-kind" aria-hidden="true">
                {data.kind === "markdown" ? (
                  <FileMd size={16} />
                ) : (
                  <Table size={16} />
                )}
              </span>
              <strong title={data.title}>{data.title}</strong>
            </>
          )}
          <span className="board-node-toolbar nodrag nopan">
            {data.kind !== "note" && (
              <button
                title="Свойства блока"
                aria-label={`Свойства: ${data.title}`}
                onClick={() => actions.inspect(id)}
              >
                <SlidersHorizontal size={16} aria-hidden="true" />
              </button>
            )}
            {data.source && (
              <button
                title="Открыть закреплённый SQL"
                aria-label="Открыть исходный SQL"
                onClick={() => actions.openSource(id)}
              >
                <Code size={16} aria-hidden="true" />
              </button>
            )}
            {editable && data.kind === "result" && (
              <button
                title="Обновить по закреплённому SQL"
                disabled={actions.busy[id]}
                aria-label={
                  actions.busy[id] ? "Обновление снимка" : "Обновить снимок"
                }
                aria-busy={actions.busy[id] || undefined}
                onClick={() => actions.refresh(id)}
              >
                <ArrowClockwise
                  size={15}
                  className={actions.busy[id] ? "board-refreshing" : undefined}
                  aria-hidden="true"
                />
              </button>
            )}
            {editable && (
              <button
                disabled={!(actions.canRemoveNode?.(id) ?? true)}
                title="Удалить блок"
                aria-label="Удалить блок"
                onClick={() => actions.remove(id)}
              >
                <Trash size={16} aria-hidden="true" />
              </button>
            )}
          </span>
        </header>
      )}
      <div
        ref={content}
        data-inspectable-chart={inspectable || undefined}
        data-canvas-chart={canvasChart || undefined}
        className={`board-node-body${presentation ? " presentation-node-content" : freeform ? "" : " nodrag nopan"}${freeform || (data.kind === "result" && data.view === "chart") ? "" : " nowheel"}`}
      >
        {data.kind === "table" && data.visualTable && (
          <Suspense
            fallback={<div className="board-loading">Загрузка таблицы…</div>}
          >
            <SqlTableView
              key={`${actions.boardId}:${id}`}
              spec={data.visualTable}
              editable={inlineEditable}
              presentationBackground={
                presentation
                  ? (actions.slideBackground ?? "#ffffff")
                  : undefined
              }
              onChange={
                inlineEditable
                  ? (visualTable) => actions.update(id, { visualTable })
                  : undefined
              }
            />
          </Suspense>
        )}
        {data.kind === "result" && data.resultSetId && chartViewport.mount && (
          <BoardChartOverviewContext.Provider value={chartViewport.overview}>
            <ArtifactResult
              key={`${actions.boardId}:${id}`}
              id={id}
              data={data}
              inlineEditable={inlineEditable}
            />
          </BoardChartOverviewContext.Provider>
        )}
        {data.kind === "image" && data.image && (
          <ImageContent
            key={data.image.id}
            image={data.image}
            title={data.title}
          />
        )}
        {data.kind === "note" && (
          <StickyNoteEditor
            value={data.text ?? ""}
            readOnly={!inlineEditable}
            onChange={(text) => actions.update(id, { text })}
          />
        )}
        {data.kind === "shape" && (
          <ShapeContent
            key={`${actions.boardId}:${id}`}
            text={data.text ?? ""}
            shape={data.shape}
            editable={inlineEditable}
            onChange={(text) => actions.update(id, { text })}
          />
        )}
        {data.kind === "text" && (
          <TextBlockContent
            key={`${actions.boardId}:${id}`}
            text={data.text ?? ""}
            textStyle={data.textStyle}
            editable={inlineEditable}
            onChange={(text) => actions.update(id, { text })}
          />
        )}
        {data.kind === "markdown" && (
          <MarkdownEditor
            key={`${actions.boardId}:${id}`}
            value={data.text ?? ""}
            readOnly={!inlineEditable}
            onChange={(text) => actions.update(id, { text })}
          />
        )}
      </div>
    </article>
  );
  return !presentation && data.kind === "result" ? (
    <ChartCardMenu id={id} data={data} actions={actions} enabled={chartCard}>
      {article}
    </ChartCardMenu>
  ) : (
    article
  );
}

// Only shape controls consume geometry; other cards keep their cheap memo path.
export default memo(
  ArtifactNode,
  (previous, next) =>
    previous.id === next.id &&
    previous.data === next.data &&
    previous.selected === next.selected &&
    (next.data.kind !== "shape" ||
      (previous.width === next.width &&
        previous.height === next.height &&
        previous.positionAbsoluteX === next.positionAbsoluteX &&
        previous.positionAbsoluteY === next.positionAbsoluteY)),
);
