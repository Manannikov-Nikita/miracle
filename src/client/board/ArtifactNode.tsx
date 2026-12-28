import { OutputList } from "../jupyter/NotebookOutputs";
import { canvasTextEditEvent } from "./canvas-text-edit";
import { caretAtClick } from "./text-editor-selection";
import { getBoardFrame } from "../../shared/board-frames";
import { PRESENTATION_HEIGHT } from "../../shared/presentation";
import { paddingCss, paddingSides } from "../../shared/board-padding";
import { markdownInsets, textBlockMinimum } from "./text-block-layout";
import ImageContent from "./ImageContent";
import {
  memo,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  Suspense,
  type CSSProperties,
  type MouseEvent,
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
  type NodeProps,
  type Node,
} from "@xyflow/react";
import {
  Warning,
  Code,
  Copy,
  DotsSix,
  Notebook,
  ChartBar,
  Funnel,
  SlidersHorizontal,
  Trash,
} from "@phosphor-icons/react";
import type { BoardNodeData } from "../../shared/types";
import { resolveBoardDataColors } from "../../shared/board-role-colors";
import { BoardActions, cardPlacementTrigger } from "./board-actions";
import {
  BOARD_CARD_HEADING_SIZES,
  boardCardLabel,
  hasBoardCardHeading,
  isBoardTableCard,
  isBoardChartCard,
} from "../../shared/board-card-heading";
import BoardCardMenu from "./BoardCardMenu";
import { preserveTableTextMenu } from "./board-table-menu";
import { deferTableColumnFit } from "./board-table-column-sizing";
import { measureBoardTableContent, measureBoardTableFit } from "./table-content-size";
import ResultView, { BoardVisualTable, Chart } from "./ResultView";
import { BoardChartFillContext, BoardChartOverviewContext } from "./board-chart-overview";
import { ChartWarningScope } from "./ChartDataWarning";
import { chartSurfaceColors } from "./chart-surface";
import { useCanvasCardViewport } from "./useCanvasCardViewport";
import { AgentWorkIndicator, workStyle } from "../agents/AgentWorkIndicator";
import MarkdownEditor from "./MarkdownEditor";
import BoardMarkdownEditor from "./BoardMarkdownEditor";
import { fontStack } from "./text-fonts";
import StickyNoteEditor from "./StickyNoteEditor";
import ShapeContent from "./ShapeContent";
import TextBlockContent from "./TextBlockContent";
import { boardHandleOptions, rotatedHandleSide } from "./connection-sides";
import { BoardEndpointDrag } from "./BoardEndpointDrag";
import { TABLE_RESIZE_MAXIMUM, type ResizeSize } from "./resize-snapping";
import { presentationColors } from "./presentation-colors";
import SlideTableFrame from "./SlideTableFrame";
import { presentationTableStyle } from "./presentation-table-style";
import ShapeTransformControls from "./ShapeTransformControls";
import { getNodeRotation } from "./shape-geometry";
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
  groupId?: string;
};
export { BoardActions };
const selectZoom = (state: ReactFlowState) => state.transform[2];
const selectConnectionSource = (state: ReactFlowState) =>
  state.connection?.fromHandle?.nodeId;
const unitZoom = () => 1;

// Selected handles track zoom even when the chart itself has no new props.
const ArtifactResult = memo(function ArtifactResult({
  id,
  data,
  inlineEditable,
  formattingActive,
}: {
  id: string;
  data: BoardNodeData;
  inlineEditable: boolean;
  formattingActive: boolean;
}) {
  const actions = useContext(BoardActions);
  const presentation = actions.presentation === true;
  return (
    <ResultView
      boardId={actions.boardId}
      nodeId={id}
      formattingActive={formattingActive}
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
          ? (visualTable) =>
              actions.update(id, { visualTable, visualTableEnabled: true })
          : undefined
      }
      onInspectSettings={
        inlineEditable && actions.inspectTableSettings
          ? (section, columnId) =>
              actions.inspectTableSettings?.(id, section, columnId)
          : undefined
      }
      onMetadata={actions.metadata}
      onSourceCapability={actions.sourceCapability}
      reportChartStatus={actions.reportChartStatus}
      gradientEnd={actions.frameSurfaces?.has(id) ? undefined : actions.slideGradientEnd}
      presentationBackground={
        presentation
          ? (actions.frameSurfaces?.get(id) ??
            actions.slideBackground ??
            "#ffffff")
          : undefined
      }
      onTableChange={
        inlineEditable
          ? (table, visualTable) =>
              actions.update(id, {
                table,
                ...(visualTable && { visualTable, visualTableEnabled: true }),
              })
          : undefined
      }
    />
  );
});

function ArtifactNode({
  id,
  data: source,
  selected,
  width,
  height,
  positionAbsoluteX,
  positionAbsoluteY,
}: NodeProps<ArtifactFlowNode>) {
  const actions = useContext(BoardActions);
  // Only the paint layer sees concrete colors. Editors must keep references
  // intact when they change text, resize rows, reorder columns or move shapes.
  const data = useMemo(() => actions.roleColors
    ? resolveBoardDataColors(source, actions.roleColors) as typeof source
    : source, [source, actions.roleColors]);
  const noteFill = data.kind === "note" && /^#[\da-f]{6}$/i.test(data.color ?? "")
    ? data.color : undefined;
  const noteText = noteFill ? chartSurfaceColors(noteFill).text : undefined;
  const editable = actions.editable && (actions.canEditNode?.(id) ?? true);
  const frame = getBoardFrame(data);
  const presentation = actions.presentation === true;
  const inspectable =
    actions.inspectPresentationCharts && isBoardChartCard(data);
  const freeform =
    data.kind === "shape" ||
    data.kind === "text" ||
    data.kind === "image" ||
    data.kind === "frame";
  const tableNode = isBoardTableCard(data);
  const growTable = tableNode && data.visualTable && !data.visualTable.sourceResultSetId &&
    data.table?.wrap !== false;
  const freeformMinimum = data.kind === "text" ? textBlockMinimum(data) : 40;
  const slideTableActive = presentation && editable && selected && tableNode;
  // A linked table edits its view via the inspector. Cell/formula edits belong to the source.
  const inlineEditable = editable && !data.linkedTableId && (!presentation || slideTableActive);
  const formattingActive = !!selected && !actions.multipleSelection && inlineEditable;
  const canEditText = editable && (
    data.kind === "note" ||
    data.kind === "text" ||
    (data.kind === "shape" && data.shape?.type !== "line") ||
    (presentation && data.kind === "markdown")
  );
  const canEditSlideText = presentation && canEditText;
  const textDraft = actions.textDraft?.id === id ? actions.textDraft : null;
  const [editingText, setEditingText] = useState(!!textDraft);
  const textEditingActive = canEditText && editingText;
  useLayoutEffect(() => {
    if (!canEditText) setEditingText(false);
  }, [canEditText]);
  const slideSurface = presentation
    ? actions.frameSurfaces?.get(id) ?? actions.slideBackground ?? "#ffffff"
    : undefined;
  const colors = slideSurface ? presentationColors(slideSurface) : undefined;
  const textTarget = {
    data: source,
    selected: !!selected && !actions.multipleSelection && editable,
    ink: colors?.text ?? actions.canvasInk,
  };
  const tableGradient = actions.frameSurfaces?.has(id) ? undefined : actions.slideGradientEnd;
  const tableStyle = useMemo(
    () => tableNode && slideSurface
      ? presentationTableStyle(data.table?.appearance, data.slideTable?.surface, slideSurface, tableGradient)
      : undefined,
    [tableNode, slideSurface, data.table?.appearance, data.slideTable?.surface, tableGradient],
  );
  const work = actions.nodeWork?.(id);
  const content = useRef<HTMLDivElement>(null);
  const noteClick = useRef<globalThis.MouseEvent | null>(null);
  useLayoutEffect(() => {
    if (!textEditingActive) return;
    const editor = content.current?.querySelector<HTMLElement>('textarea,[contenteditable="true"]');
    editor?.focus({ preventScroll: true });
    const click = noteClick.current;
    noteClick.current = null;
    if (editor && click) {
      const caret = caretAtClick(editor, click);
      editor.ownerDocument.getSelection()?.collapse(
        caret?.node ?? editor, caret?.offset ?? editor.childNodes.length,
      );
    }
    // Fit existing labels when editing starts, without rewriting a board on open.
    if (editor?.classList.contains("board-shape-editor") && editor.parentElement &&
        (editor.scrollHeight > editor.parentElement.clientHeight ||
         editor.scrollWidth > editor.parentElement.clientWidth))
      actions.update(id, {});
  }, [textEditingActive]);
  useLayoutEffect(() => {
    const entry = content.current;
    if (!canEditText || !entry) return;
    const start = () => setEditingText(true);
    if (actions.pendingNoteEdit?.current === id) {
      actions.pendingNoteEdit.current = null;
      start();
    }
    entry.addEventListener(canvasTextEditEvent, start);
    return () => entry.removeEventListener(canvasTextEditEvent, start);
  }, [canEditText, id, actions.pendingNoteEdit]);
  const [textOverflows, setTextOverflows] = useState(false);
  useLayoutEffect(() => {
    if (!canEditSlideText || (data.kind !== "text" && data.kind !== "shape"))
      return;
    const area = content.current?.querySelector<HTMLElement>(
      ".board-text-content, .board-shape-text-area",
    );
    const text = area?.querySelector<HTMLElement>(
      ".board-text-value, .board-text-editor, .board-shape-text, textarea",
    );
    if (!area || !text) {
      setTextOverflows(false);
      return;
    }
    const measure = () =>
      setTextOverflows(text.scrollHeight > area.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    observer.observe(text);
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [
    canEditSlideText,
    data.kind,
    data.text,
    data.textStyle,
    data.textRuns,
    data.shape,
    textEditingActive,
  ]);
  const updateNodeInternals = useUpdateNodeInternals();
  const shapeType = data.kind === "shape" ? data.shape?.type : undefined;
  const canConnect = editable && shapeType !== "line";
  const connectionSource = useStore(selectConnectionSource);
  const attachedSides = useStore((state: ReactFlowState) => {
    if (!selected || !canConnect) return "";
    const connections = state.connectionLookup?.get(id);
    if (!connections) return "";
    return Array.from(connections.values(), (edge) =>
      edge.source === id ? edge.sourceHandle ?? "right" : edge.targetHandle ?? "left",
    ).join(",");
  });
  const { oppositeNode } = useContext(BoardEndpointDrag);
  let connectionRole: "source" | "target" | undefined;
  if (!presentation && canConnect) {
    if (oppositeNode !== undefined) {
      if (oppositeNode !== id) connectionRole = "target";
    } else if (connectionSource) {
      connectionRole = connectionSource === id ? "source" : "target";
    } else if (selected) {
      connectionRole = "source";
    }
  }
  const needsZoom = (editable && (selected || !!connectionRole || !!textDraft || (presentation && tableNode))) || shapeType === "line" || !!work;
  const zoom = useStore(needsZoom ? selectZoom : unitZoom);
  const canvasChart = isBoardChartCard(data) && !presentation;
  const [autoFill, setAutoFill] = useState<string>();
  const chartSurface = canvasChart ? data.chart?.surface : undefined;
  const chartFill = chartSurface?.mode === "solid"
    ? chartSurface.color ?? "#ffffff"
    : chartSurface?.mode === "auto" ? autoFill : undefined;
  const chartInk = chartFill && chartSurfaceColors(chartFill);
  const chartPadding = paddingSides(chartSurface?.padding ?? 8);
  const cardHeading = !presentation && hasBoardCardHeading(data);
  const tableCard = !presentation && tableNode;
  const pendingTableFit = useRef<AbortController | null>(null);
  const tableResize = useRef<{
    article: HTMLElement;
    corner: boolean;
    scrolling: boolean;
    finish: () => void;
  } | null>(null);
  useLayoutEffect(() => () => {
    tableResize.current?.finish();
    tableResize.current = null;
  }, [actions.boardId, id, selected, tableCard]);
  useLayoutEffect(() => () => {
    pendingTableFit.current?.abort();
  }, [actions.boardId, id, selected, data, editable]);
  const captionless = cardHeading && !data.title.trim() && !data.subtitle?.trim();
  const nodeLabel = boardCardLabel(data);
  const editorCard = !presentation && (data.kind === "note" || data.kind === "markdown");
  const markdownCard = !presentation && data.kind === "markdown";
  const markdownStyle = markdownCard ? data.textStyle : undefined;
  const tablePadding = tableCard ? data.tablePadding : tableStyle?.padding;
  const markdownFill = markdownStyle?.background;
  const themedCard = tableCard || (canvasChart && !chartFill) || (markdownCard && !markdownFill);
  const markdownInk = markdownFill && markdownFill !== "transparent"
    ? chartSurfaceColors(markdownFill)
    : undefined;
  const surface = canvasChart ? "chart" : tableCard ? "table" : editorCard ? "editor" : undefined;
  const cardViewport = useCanvasCardViewport(
    content,
    surface,
    !!selected || (!surface && cardHeading),
    `${actions.boardId}:${id}`,
    actions.visible !== false,
  );
  const transformable = data.kind === "shape" || data.kind === "text";
  const shapeFrame = transformable ? data.shapeFrame : undefined;
  const rectangle = {
    x: positionAbsoluteX + (shapeFrame?.x ?? 0),
    y: positionAbsoluteY + (shapeFrame?.y ?? 0),
    width: shapeFrame?.width ?? width ?? 480,
    height: shapeFrame?.height ?? height ?? 300,
  };
  const rotation = getNodeRotation({ data });
  const anchorGeometry = `${shapeType}:${rotation}:${width}:${height}`;
  const previousAnchorGeometry = useRef(anchorGeometry);
  useLayoutEffect(() => {
    // Shape rotation moves the anchors inside XYFlow's unrotated wrapper.
    // XYFlow already observes the unrotated table's bounds on resize.
    if (!tableNode && previousAnchorGeometry.current !== anchorGeometry)
      updateNodeInternals(id);
    previousAnchorGeometry.current = anchorGeometry;
  }, [id, anchorGeometry, updateNodeInternals, tableNode]);
  useLayoutEffect(() => {
    const element = content.current;
    if (!presentation || !element || slideTableActive) return;
    // Keep slide contents in the accessibility tree while the canvas owns
    // keyboard interaction. Snapshot tables/charts may mount asynchronously.
    const preventTabStops = () => {
      for (const control of element.querySelectorAll<HTMLElement>(
        "a[href],button,input,select,textarea,iframe,[tabindex],[contenteditable]",
      )) {
        if (
          control.matches(".md-preview-link[data-miracle-object]") ||
          (inspectable &&
            control.closest(".board-chart") &&
            control.matches('svg[role="img"], .bk-legend button'))
        )
          continue;
        control.tabIndex = -1;
      }
    };
    preventTabStops();
    const observer = new MutationObserver(preventTabStops);
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [presentation, inspectable, slideTableActive]);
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
      const article = content.current?.parentElement;
      pendingTableFit.current?.abort();
      tableResize.current?.finish();
      const size = tableNode && article ? measureBoardTableContent(article) : undefined;
      tableResize.current = tableNode && article
        ? {
            article,
            corner: control.classList.contains("handle"),
            // A page taller than the largest card will keep its scrollbar.
            scrolling: !!size && size.height > TABLE_RESIZE_MAXIMUM,
            finish: deferTableColumnFit(article),
          }
        : null;
      actions.resizeStart(
        id,
        {
          left: control.classList.contains("left"),
          right: control.classList.contains("right"),
          top: control.classList.contains("top"),
          bottom: control.classList.contains("bottom"),
        },
        raw,
        size,
      );
    },
    [id, tableNode, actions.resizeStart],
  );
  const resize = useCallback<OnResize>(
    (_, raw) => {
      const table = tableResize.current;
      actions.resize(id, raw, true, table?.corner && !table.scrolling
        ? measureBoardTableContent(table.article, raw.width, raw.height)
        : undefined);
    },
    [id, actions.resize],
  );
  const resizeEnd = useCallback<OnResizeEnd>(
    (_, raw) => {
      const table = tableResize.current;
      tableResize.current = null;
      table?.finish();
      actions.resize(id, raw, false, table?.corner
        ? measureBoardTableContent(table.article, raw.width, raw.height)
        : undefined);
    },
    [id, actions.resize],
  );
  function editText(event: MouseEvent<HTMLElement>) {
    if (!canEditText || event.button !== 0 || event.ctrlKey) return;
    if (
      event.target instanceof Element &&
      event.target.closest("button, .react-flow__handle, .react-flow__resize-control")
    ) return;
    if (event.type === "click") {
      if (textEditingActive || event.shiftKey || event.metaKey || event.altKey ||
          (selected && actions.multipleSelection)) return;
      // The preview has no caret. Hit-test after the editable text has mounted.
      noteClick.current = event.nativeEvent;
    } else event.stopPropagation();
    setEditingText(true);
  }
  function fitTableOnDoubleClick(event: MouseEvent<HTMLElement>) {
    if (
      event.button !== 0 || event.ctrlKey ||
      !(event.target instanceof Element) ||
      !event.target.closest(".board-resize-line.bottom, .board-resize-handle.bottom, .react-flow__handle-bottom")
    ) return;
    event.preventDefault();
    event.stopPropagation();
    pendingTableFit.current?.abort();
    const request = new AbortController();
    pendingTableFit.current = request;
    const apply = (size?: ResizeSize) => {
      if (request.signal.aborted) return;
      pendingTableFit.current = null;
      if (size) actions.fitTableHeight?.(id, size.height);
    };
    const size = measureBoardTableFit(event.currentTarget, request.signal);
    if (size instanceof Promise) void size.then(apply);
    else apply(size);
  }
  const article = (
    <article
      className={`board-artifact board-artifact-${data.kind}${presentation ? " presentation-artifact" : ""}${selected ? " board-artifact-selected" : ""}${work ? " agent-work-active" : ""}`}
      aria-label={hasBoardCardHeading(data) ? nodeLabel : data.title || undefined}
      onClick={data.kind === "note" ? editText : undefined}
      onDoubleClick={data.kind === "note" ? editText : undefined}
      onDoubleClickCapture={tableNode && selected && editable ? fitTableOnDoubleClick : undefined}
      data-canvas-table={tableNode || undefined}
      data-table-grow-limit={growTable
        ? presentation ? Math.max(0, Math.floor(PRESENTATION_HEIGHT - positionAbsoluteY)) : TABLE_RESIZE_MAXIMUM
        : undefined}
      data-text-draft={textDraft ? true : undefined}
      data-table-fill-height={(tableNode && data.tableFillHeight) || undefined}
      data-board-table-card={tableCard || undefined}
      data-board-surface={themedCard || undefined}
      data-captionless-table={(captionless && tableCard) || undefined}
      data-captionless-chart={(captionless && !tableCard) || undefined}
      data-chart-overview={cardViewport.overview || undefined}
      data-chart-fill={chartFill}
      // An inert ancestor suppresses both pointer and keyboard activation of
      // the Markdown source links, even when their CSS restores pointer events.
      inert={actions.inspectPresentationCharts && !inspectable && data.kind !== "markdown"}
      data-agent-worker={work?.worker?.id}
      style={
        {
          "--board-resize-unit": `${1 / zoom}px`,
          ...workStyle(work),
          ...(noteFill && {
            backgroundColor: noteFill,
            "--note-ink": noteText,
            "--note-border": `color-mix(in srgb, ${noteText} 20%, ${noteFill})`,
          }),
          ...(markdownCard && {
            backgroundColor: markdownFill,
            "--markdown-font": fontStack(markdownStyle?.fontFamily ?? "sans"),
            "--markdown-size": `${markdownStyle?.fontSize ?? 15}px`,
            "--markdown-inset": paddingCss(markdownInsets(markdownStyle?.padding)),
            "--markdown-align": markdownStyle?.textAlign,
            "--markdown-color": markdownStyle?.textColor,
          }),
          ...(markdownInk && {
            "--board-text": markdownInk.text,
            "--board-muted": markdownInk.muted,
            "--board-raised": markdownInk.raised,
            "--board-hover": markdownInk.raised,
            "--board-border": markdownInk.grid,
            "--board-accent": markdownInk.accent,
          }),
          ...(chartInk && {
            backgroundColor: chartFill,
            borderRadius: chartSurface?.radius ?? 8,
            "--board-text": chartInk.text,
            "--board-muted": chartInk.muted,
            "--board-raised": chartInk.raised,
            "--chart-inset-top": `${chartPadding.top}px`,
            "--chart-inset-left": `${chartPadding.left}px`,
            "--chart-inset-right": `${chartPadding.right}px`,
          }),
          ...(frame && {
            backgroundColor: frame.background,
            borderRadius: frame.cornerRadius ?? 0,
          }),
          ...((data.kind === "shape" || rotation !== 0) && {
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
            "--table-surface": slideSurface,
            "--board-control-surface": slideSurface,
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
        minWidth={tableCard ? 1 : freeform || canvasChart ? freeformMinimum : data.kind === "markdown" ? 240 : 280}
        minHeight={tableNode ? 1 : freeform || canvasChart ? freeformMinimum : data.kind === "markdown" ? 140 : 180}
        isVisible={
          selected &&
          !actions.multipleSelection &&
          editable &&
          rotation === 0 &&
          shapeType !== "line" &&
          !(frame?.childIds.length && frame.layout !== "free")
        }
        lineClassName="board-resize-line"
        handleClassName="board-resize-handle"
        autoScale={false}
        onResizeStart={resizeStart}
        onResize={resize}
        onResizeEnd={resizeEnd}
      />
      {selected &&
        !actions.multipleSelection &&
        editable &&
        transformable &&
        !textDraft &&
        actions.shapeTransformStart &&
        actions.shapeTransform &&
        actions.shapeTransformEnd &&
        (shapeType === "line" ? (
          <LineTransformControls
            key={`${actions.boardId}:${id}`}
            shape={source.shape!}
            zoom={zoom}
            rectangle={rectangle}
            onStart={() => actions.shapeTransformStart!(id)}
            onChange={(patch) => actions.shapeTransform!(id, patch)}
            onEnd={(cancelled) => actions.shapeTransformEnd!(id, cancelled)}
          />
        ) : (
          <ShapeTransformControls
            key={`${actions.boardId}:${id}`}
            ellipse={shapeType === "ellipse"}
            text={data.kind === "text"}
            minimum={freeformMinimum}
            rotation={rotation}
            zoom={zoom}
            rectangle={rectangle}
            onStart={() => actions.shapeTransformStart!(id)}
            onChange={(patch) => actions.shapeTransform!(id, patch)}
            onEnd={(cancelled) => actions.shapeTransformEnd!(id, cancelled)}
          />
        ))}
      {/* Retain measured anchors for existing edges when a shape becomes a line. */}
      {boardHandleOptions.map(({ value, label }) => (
        <Handle
          key={value}
          id={value}
          type="source"
          position={handlePositions[rotatedHandleSide(value, rotation)]}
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
          data-connection-role={connectionRole}
          data-attached={attachedSides.includes(value) || undefined}
          isConnectable={canConnect}
          isConnectableStart={presentation || connectionRole === "source"}
          title={
            shapeType === "line"
              ? undefined
              : `Соединить ${label.toLowerCase()}`
          }
          aria-hidden={
            shapeType === "line" || (!presentation && !connectionRole) || undefined
          }
          aria-label={
            shapeType === "line"
              ? undefined
              : `Соединить ${label.toLowerCase()}: ${nodeLabel}`
          }
        />
      ))}
      {tableCard && editable && !actions.multipleSelection &&
        (actions.createLinkedChart || actions.createFilteredTable) && (
        <div className="board-table-shortcuts nodrag nopan nokey" onDoubleClick={(event) => event.stopPropagation()}>
          {actions.createLinkedChart && (
            <button
              type="button"
              className="board-add-linked-chart"
              aria-label="Создать связанный график"
              title="Создать связанный график"
              disabled={actions.canSwitchView?.(data) === false}
              {...cardPlacementTrigger(id, "chart", actions.createLinkedChart, actions.startCardPlacement)}
            >
              <ChartBar aria-hidden="true" />
            </button>
          )}
          {actions.createFilteredTable && (
            <button
              type="button"
              aria-label="Создать таблицу с фильтрами"
              title="Создать таблицу с фильтрами"
              {...cardPlacementTrigger(id, "filtered-table", actions.createFilteredTable, actions.startCardPlacement)}
            >
              <Funnel aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {work && (presentation || freeform || captionless) && (
        <div className="board-node-agent-indicator">
          <AgentWorkIndicator work={work} compact={!work.worker} />
        </div>
      )}
      {canEditSlideText &&
        (data.kind === "text" || data.kind === "shape") &&
        textOverflows && (
          <span
            className="presentation-text-overflow"
            role="img"
            aria-label="Текст не помещается. Увеличьте блок или уменьшите шрифт."
            title="Текст не помещается. Увеличьте блок или уменьшите шрифт."
          >
            <Warning size={16} weight="fill" aria-hidden="true" />
          </span>
        )}
      {frame && actions.editable && (
        <span className="board-frame-caption">{data.title}</span>
      )}
      {cardHeading && !captionless && (
        <header
          className="board-node-header board-card-heading"
          onDoubleClick={() => actions.inspect(id, true)}
          style={
            {
              "--card-title-size": `${data.titleFontSize ?? BOARD_CARD_HEADING_SIZES.title}px`,
              "--card-subtitle-size": `${data.subtitleFontSize ?? BOARD_CARD_HEADING_SIZES.subtitle}px`,
              "--table-inset-left": tableCard ? `${paddingSides(tablePadding).left}px` : undefined,
            } as CSSProperties
          }
        >
          <div className="board-card-captions">
            {data.title.trim() && <h3 title={data.title} style={{ color: data.titleColor }}>{data.title}</h3>}
            {data.subtitle?.trim() && (
              <p title={data.subtitle} style={{ color: data.subtitleColor }}>{data.subtitle}</p>
            )}
          </div>
          <AgentWorkIndicator work={work} compact={!work?.worker} />
        </header>
      )}
      {!presentation && !freeform && !cardHeading && (
        <header className="board-node-header">
          <AgentWorkIndicator work={work} compact={!work?.worker} />
          {data.kind === "notebook-output" && (
            <span className="board-node-kind" aria-hidden="true">
              <Notebook size={16} />
            </span>
          )}
          {markdownCard && editable && (
            <DotsSix className="board-markdown-grip" size={20} aria-hidden="true" />
          )}
          {data.kind !== "note" && (!markdownCard || (data.title.trim() && data.title !== "Markdown")) && (
            <strong title={data.title}>{data.title}</strong>
          )}
          <span className="board-node-toolbar nodrag nopan">
            {data.kind !== "note" && (
              <button
                title="Свойства блока"
                aria-label={`Свойства: ${nodeLabel}`}
                onClick={() => actions.inspect(id)}
              >
                <SlidersHorizontal size={16} aria-hidden="true" />
              </button>
            )}
            {markdownCard && editable && actions.duplicate && (
              <button
                type="button"
                title="Дублировать блок"
                aria-label="Дублировать блок"
                onClick={(event) => {
                  event.stopPropagation();
                  actions.duplicate?.(id);
                }}
              >
                <Copy size={16} aria-hidden="true" />
              </button>
            )}
            {data.source && (
              <button
                title="Открыть исходный SQL"
                aria-label="Открыть исходный SQL"
                onClick={() => actions.openSource(id)}
              >
                <Code size={16} aria-hidden="true" />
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
        data-slide-table={slideTableActive || undefined}
        style={tablePadding ? {
          padding: paddingCss(tablePadding),
          backgroundColor: tableStyle?.fill,
        } : undefined}
        data-editable-text={canEditText || undefined}
        data-text-editing={textEditingActive || undefined}
        onDoubleClick={data.kind === "note" ? undefined : editText}
        onBlur={(event) => {
          if (data.kind === "markdown" && !event.currentTarget.contains(event.relatedTarget))
            setEditingText(false);
        }}
        onKeyDownCapture={(event) => {
          if (
            textEditingActive &&
            data.kind === "markdown" &&
            event.key === "Escape" &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            event.stopPropagation();
            setEditingText(false);
            event.currentTarget
              .closest<HTMLElement>(".board-workspace")
              ?.focus({ preventScroll: true });
          }
        }}
        onClick={
          textEditingActive ? (event) => event.stopPropagation() : undefined
        }
        onContextMenu={
          tableCard || markdownCard || textEditingActive ? preserveTableTextMenu : undefined
        }
        data-inspectable-chart={inspectable || undefined}
        data-canvas-chart={canvasChart || undefined}
        className={[
          "board-node-body",
          // A note's editor owns text gestures. Keep the surrounding padding
          // draggable, including on slides where the note has no header.
          textEditingActive && data.kind !== "note" && "nodrag nopan nowheel nokey",
          presentation && "presentation-node-content",
          !presentation && !freeform && "nopan",
          !presentation && !freeform && !tableCard && !captionless && data.kind !== "note" && "nodrag",
          !freeform && !isBoardChartCard(data) && "nowheel",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {data.kind === "table" &&
          data.visualTable &&
          cardViewport.mount &&
          (data.view === "chart" ? (
            <BoardChartOverviewContext.Provider value={cardViewport.overview}>
              <Chart
                result={null}
                visualTable={data.visualTable}
                table={source.table}
                visibleColumns={data.visibleColumns}
                spec={data.chart}
                gradientEnd={actions.frameSurfaces?.has(id) ? undefined : actions.slideGradientEnd}
                presentationBackground={
                  presentation
                    ? (actions.frameSurfaces?.get(id) ??
                      actions.slideBackground ??
                      "#ffffff")
                    : undefined
                }
                waitingForMetadata={false}
              />
            </BoardChartOverviewContext.Provider>
          ) : (
            <Suspense
              fallback={
                <div className="board-loading" role="status">
                  Загрузка таблицы…
                </div>
              }
            >
              <BoardVisualTable
                key={`${actions.boardId}:${id}`}
                spec={data.visualTable}
                table={source.table}
                visibleColumns={data.visibleColumns}
                onInspectSettings={
                  inlineEditable && actions.inspectTableSettings
                    ? (section, columnId) =>
                        actions.inspectTableSettings?.(id, section, columnId)
                    : undefined
                }
                editable={inlineEditable}
                formattingActive={formattingActive}
                allowReaderSort={!!data.linkedTableId}
                presentationBackground={
                  presentation
                    ? (actions.frameSurfaces?.get(id) ??
                      actions.slideBackground ??
                      "#ffffff")
                    : undefined
                }
                onChange={
                  inlineEditable
                    ? (visualTable) => actions.update(id, { visualTable })
                    : undefined
                }
                onTableChange={
                  inlineEditable
                    ? (table, visualTable) =>
                        actions.update(id, {
                          table,
                          ...(visualTable && { visualTable }),
                        })
                    : undefined
                }
              />
            </Suspense>
          ))}
        {data.kind === "notebook-output" && (
          <>
            {editable &&
              data.outputs.length === 1 &&
              data.outputs[0].type === "table" &&
              actions.convertNotebookTable && (
                <button
                  type="button"
                  className="button small nodrag"
                  onClick={() => actions.convertNotebookTable?.(id)}
                >
                  Преобразовать в таблицу
                </button>
              )}
            <OutputList title={data.title} items={data.outputs} />
          </>
        )}
        {data.kind === "result" && data.resultSetId && cardViewport.mount && (
          <BoardChartOverviewContext.Provider value={cardViewport.overview}>
            <ArtifactResult
              key={`${actions.boardId}:${id}`}
              id={id}
              data={source}
              inlineEditable={inlineEditable}
              formattingActive={formattingActive}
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
            block={{ ...textTarget, ink: noteText ?? (presentation ? colors?.text : "#382f16") }}
            textStyle={data.textStyle}
            textRuns={source.textRuns}
            measureOnMount={cardViewport.mount}
            readOnly={!canEditText}
            active={textEditingActive}
            onChange={(patch) => actions.update(id, patch)}
            onHistory={actions.textHistory}
            onFinishEditing={() => setEditingText(false)}
          />
        )}
        {data.kind === "shape" && (
          <ShapeContent
            key={`${actions.boardId}:${id}`}
            width={rectangle.width}
            height={rectangle.height}
            text={data.text ?? ""}
            shape={data.shape}
            ink={textTarget.ink}
            block={textTarget}
            editable={textEditingActive}
            onChange={(patch) => actions.update(id, patch)}
            onFinishEditing={() => setEditingText(false)}
            onHistory={actions.textHistory}
          />
        )}
        {data.kind === "text" && (
          <TextBlockContent
            key={`${actions.boardId}:${id}`}
            block={textTarget}
            text={data.text ?? ""}
            textStyle={data.textStyle}
            textRuns={source.textRuns}
            editable={canEditText}
            active={textEditingActive}
            onChange={textDraft?.onChange ?? ((patch) => actions.update(id, patch))}
            onFinishEditing={() => {
              setEditingText(false);
              textDraft?.discard();
            }}
            onHistory={textDraft ? undefined : actions.textHistory}
          />
        )}
        {markdownCard && (
          <BoardMarkdownEditor
            key={`${actions.boardId}:${id}`}
            id={id}
            selected={!!selected}
            allowObjectLinks
            value={data.text ?? ""}
            deferEditor={!cardViewport.mount}
            readOnly={!inlineEditable}
            onChange={(text) => actions.update(id, { text })}
          />
        )}
        {presentation && data.kind === "markdown" && (
          <MarkdownEditor
            key={`${actions.boardId}:${id}`}
            allowObjectLinks={actions.inspectPresentationCharts ? "only" : true}
            value={data.text ?? ""}
            deferEditor={!cardViewport.mount}
            readOnly={!(inlineEditable || textEditingActive)}
            onChange={(text) => actions.update(id, { text })}
          />
        )}
      </div>
    </article>
  );
  const card = cardHeading || actions.editable || (!presentation && frame) ? (
    <BoardChartFillContext.Provider value={canvasChart ? setAutoFill : null}>
      <BoardCardMenu
        id={id}
        data={source}
        actions={actions}
        slideText={canEditSlideText}
      >
        {article}
      </BoardCardMenu>
    </BoardChartFillContext.Provider>
  ) : (
    article
  );
  // Keep the result subtree mounted when a card switches between table and chart.
  if (cardHeading)
    return (
      <ChartWarningScope key={`${actions.boardId}:${id}`}>
        {card}
      </ChartWarningScope>
    );
  if (!tableStyle) return card;
  return (
    <SlideTableFrame
      data={source}
      zoom={zoom}
      height={rectangle.height}
      top={rectangle.y}
      style={tableStyle}
      selected={!!selected && editable}
      editor={editable}
      playback={!!actions.inspectPresentationCharts}
      update={(patch) => actions.update(id, patch)}
      fit={(size) => actions.fitTableHeight?.(id, size)}
      split={actions.splitTable && ((pages) => actions.splitTable?.(id, pages))}
    >
      {card}
    </SlideTableFrame>
  );
}

// Shape controls and slide table pagination consume geometry.
export default memo(
  ArtifactNode,
  (previous, next) =>
    previous.id === next.id &&
    previous.data === next.data &&
    previous.selected === next.selected &&
    ((next.data.kind !== "shape" && !isBoardTableCard(next.data)) ||
      (previous.width === next.width &&
        previous.height === next.height &&
        previous.positionAbsoluteX === next.positionAbsoluteX &&
        previous.positionAbsoluteY === next.positionAbsoluteY)),
);
