import { OutputList } from "../jupyter/NotebookOutputs";
import { canvasTextEditEvent } from "./canvas-text-edit";
import { caretAtClick } from "./text-editor-selection";
import { boardCardPaint, BoardCardHeading, BoardNodeTitle } from "./BoardPanCard";
import { PRESENTATION_HEIGHT } from "../../shared/presentation";
import { paddingCss } from "../../shared/board-padding";
import { textBlockMinimum } from "./text-block-layout";
import FrameCaption from "./FrameCaption";
import ImageContent from "./ImageContent";
import DrawingStroke from "./DrawingStroke";
import FunctionPlot from "./FunctionPlot";
import BoardContentPreview from "./BoardContentPreview";
import BoardTablePreview from "./BoardTablePreview";
import {
  memo,
  use,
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
  useStoreApi,
  useUpdateNodeInternals,
  type ReactFlowState,
  type OnResizeStart,
  type OnResize,
  type OnResizeEnd,
  type NodeProps,
  type Node,
} from "@xyflow/react";
import {
  Code,
  ChartBar,
  Funnel,
  SlidersHorizontal,
} from "@phosphor-icons/react";
import type { BoardHandleSide, BoardNodeData, ShapeKind } from "../../shared/types";
import { resolveBoardDataColors } from "../../shared/board-role-colors";
import { BoardActions, BoardSelectionIds, cardPlacementTrigger } from "./board-actions";
import {
  boardCardLabel,
  hasBoardCardHeading,
  isBoardTableCard,
  isBoardChartCard,
} from "../../shared/board-card-heading";
import BoardCardMenu from "./BoardCardMenu";
import { preserveTableTextMenu } from "./board-table-menu";
import { deferTableColumnFit } from "./board-table-column-sizing";
import { bindCanvasDividers } from "./table-column-resize";
import { measureBoardTableContent, measureBoardTableFit, measureTableColumnsForResize, measureTableWidthToFit } from "./table-content-size";
import ResultView, { BoardVisualTable, Chart } from "./ResultView";
import { BoardChartFillContext, BoardChartOverviewContext, CanvasCameraContext } from "./board-chart-overview";
import { ChartWarningScope } from "./ChartDataWarning";
import { useCanvasCardViewport } from "./useCanvasCardViewport";
import { AgentWorkIndicator, workStyle } from "../agents/AgentWorkIndicator";
import MarkdownEditor from "./MarkdownEditor";
import BoardMarkdownEditor from "./BoardMarkdownEditor";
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
import { shapeHandlePosition } from "./shape-geometry";
import LineTransformControls from "./LineTransformControls";
const handlePositions = {
  top: Position.Top,
  right: Position.Right,
  bottom: Position.Bottom,
  left: Position.Left,
};

function handleStyle(type: ShapeKind | undefined, side: BoardHandleSide, rotation: number): CSSProperties | undefined {
  if (!type && !rotation) return;
  const { x, y } = shapeHandlePosition(type, side);
  const hidden = type === "line" ? { visibility: "hidden", pointerEvents: "none" } as const : undefined;
  if (rotation !== 0) return {
    left: x + "%", top: y + "%", right: "auto", bottom: "auto",
    transform: "translate(-50%, -50%)",
    ...hidden,
  };
  if (hidden) return hidden;
  if (side === "left" || side === "right") {
    const inset = side === "left" ? x : 100 - x;
    if (inset || y !== 50) return {
      ...(inset && { [side]: inset + "%" }),
      ...(y !== 50 && { top: y + "%" }),
    };
  } else if (x !== 50 || (side === "bottom" && y !== 100)) {
    return {
      ...(x !== 50 && { left: x + "%" }),
      ...(side === "bottom" && y !== 100 && { bottom: 100 - y + "%" }),
    };
  }
}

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
const noSides = () => "";

// Connection maps are rebuilt when XYFlow publishes a new edge list. Panning
// and zooming publish the camera many times without changing those edges.
function selectAttachedSides(id: string) {
  let edges: ReactFlowState["edges"] | undefined;
  let sides = "";
  return (state: ReactFlowState) => {
    if (state.edges === edges) return sides;
    edges = state.edges;
    const links = state.connectionLookup?.get(id);
    sides = "";
    if (links) {
      const used = new Set<string>();
      for (const edge of links.values()) {
        if (edge.source === id) used.add(edge.sourceHandle ?? "right");
        if (edge.target === id) used.add(edge.targetHandle ?? "left");
      }
      sides = [...used].join(",");
    }
    return sides;
  };
}

// XYFlow observes size, but adding a handle doesn't resize its node. A new
// connection may activate every target in one commit. Measure them in one
// store update instead of asking XYFlow to query the canvas once per target.
type Measure = ReactFlowState["updateNodeInternals"];
const pendingHandles = new WeakMap<Measure, Parameters<Measure>[0]>();
function measureHandles(measure: Measure, id: string, nodeElement: HTMLDivElement) {
  let batch = pendingHandles.get(measure);
  if (!batch) {
    const updates: Parameters<Measure>[0] = new Map();
    batch = updates;
    pendingHandles.set(measure, updates);
    queueMicrotask(() => {
      pendingHandles.delete(measure);
      for (const [key, update] of updates)
        if (!update.nodeElement.isConnected) updates.delete(key);
      if (updates.size) measure(updates, { triggerFitView: false });
    });
  }
  batch.set(id, { id, nodeElement, force: true });
}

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
  multipleSelection,
  width,
  height,
  positionAbsoluteX,
  positionAbsoluteY,
}: NodeProps<ArtifactFlowNode> & { multipleSelection: boolean }) {
  const actions = useContext(BoardActions);
  const slideHeight = actions.slideSize?.height ?? PRESENTATION_HEIGHT;
  // Only the paint layer sees concrete colors. Editors must keep references
  // intact when they change text, resize rows, reorder columns or move shapes.
  const data = useMemo(() => actions.roleColors
    ? resolveBoardDataColors(source, actions.roleColors) as typeof source
    : source, [source, actions.roleColors]);
  const editable = actions.editable && (actions.canEditNode?.(id) ?? true);
  const presentation = actions.presentation === true;
  const inspectable =
    actions.inspectPresentationCharts && isBoardChartCard(data);
  const [autoFill, setAutoFill] = useState<string>();
  const {
    style, attributes, frame, shapeFrame, rotation, transformKind, noteText,
    freeform, headerless, cardHeading, captionless, markdownCard, canvasChart, tableCard, tableNode,
  } = boardCardPaint(data, presentation, autoFill);
  const growTable = tableNode && data.visualTable && !data.visualTable.sourceResultSetId &&
    data.table?.wrap !== false;
  const freeformMinimum = data.kind === "text" ? textBlockMinimum(data) : data.kind === "drawing" ? 1 : 40;
  const slideTableActive = presentation && editable && selected && tableNode;
  // A linked table edits its view via the inspector. Cell/formula edits belong to the source.
  const inlineEditable = editable && !data.linkedTableId && (!presentation || slideTableActive);
  const singleSelection = !!selected && !multipleSelection;
  const formattingActive = singleSelection && inlineEditable;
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
    selected: singleSelection && editable,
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
  const textEditClick = useRef<globalThis.MouseEvent | null>(null);
  const noteSelectedOnPress = useRef(false);
  useLayoutEffect(() => {
    if (!textEditingActive) return;
    const editor = content.current?.querySelector<HTMLElement>('textarea,[contenteditable="true"]');
    editor?.focus({ preventScroll: true });
    const click = textEditClick.current;
    textEditClick.current = null;
    if (editor && click) {
      const caret = caretAtClick(editor, click);
      editor.ownerDocument.getSelection()?.collapse(
        caret?.node ?? editor, caret?.offset ?? editor.childNodes.length,
      );
    }
    // Fit existing labels when editing starts, without rewriting a board on open.
    if (!textDraft && (data.kind === "text" || data.kind === "shape") && editor?.parentElement &&
        (editor.scrollHeight > editor.parentElement.clientHeight ||
         editor.scrollWidth > editor.parentElement.clientWidth))
      actions.update(id, {});
  }, [textEditingActive]);
  useLayoutEffect(() => {
    const entry = content.current;
    if (!canEditText || !entry) return;
    const start = () => setEditingText(true);
    if (actions.pendingTextEdit?.current === id) {
      actions.pendingTextEdit.current = null;
      start();
    }
    entry.addEventListener(canvasTextEditEvent, start);
    return () => entry.removeEventListener(canvasTextEditEvent, start);
  }, [canEditText, id, actions.pendingTextEdit]);
  const updateNodeInternals = useUpdateNodeInternals();
  const shapeType = data.kind === "shape" ? data.shape?.type : undefined;
  const canConnect = editable && shapeType !== "line";
  const camera = useContext(CanvasCameraContext);
  const flowStore = useStoreApi();
  const connectionSource = useStore(selectConnectionSource);
  const sidesForNode = useMemo(() => selectAttachedSides(id), [id]);
  const attachedSides = useStore(camera || (singleSelection && canConnect) ? sidesForNode : noSides);
  const { oppositeNode } = useContext(BoardEndpointDrag);
  let connectionRole: "source" | "target" | undefined;
  if (!presentation && canConnect) {
    if (oppositeNode !== undefined) {
      if (oppositeNode !== id) connectionRole = "target";
    } else if (connectionSource) {
      connectionRole = connectionSource === id ? "source" : "target";
    } else if (singleSelection) {
      connectionRole = "source";
    }
  }
  const handles = camera && !singleSelection && !connectionRole ? attachedSides : "all";
  const previousHandles = useRef(handles);
  useLayoutEffect(() => {
    const previous = previousHandles.current;
    previousHandles.current = handles;
    if (previous === handles || previous === "all" || !handles) return;
    const element = content.current?.closest<HTMLDivElement>(".react-flow__node");
    if (element) measureHandles(flowStore.getState().updateNodeInternals, id, element);
  }, [handles, flowStore, id]);
  const pendingTableFit = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const article = content.current?.parentElement;
    const begin = actions.startTableDivider;
    if (!tableNode || !formattingActive || !article || !begin) return;
    return bindCanvasDividers(article, columnId => {
      const columns = measureTableColumnsForResize(article);
      if (columns) return begin(id, columnId, article.offsetWidth, columns);
    });
  }, [actions.startTableDivider, id, tableNode, formattingActive]);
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
  const nodeLabel = boardCardLabel(data);
  const tablePadding = tableCard ? data.tablePadding : tableStyle?.padding;
  // An unlabelled shape already has its full SVG in the preview. Keep that
  // geometry mounted across camera moves and multi-selection, without
  // observing hundreds of empty text editors in a composite drawing.
  const passiveShape = !!camera && data.kind === "shape" && shapeType !== "line" &&
    !data.text && !singleSelection && !textEditingActive;
  const surface = presentation || data.kind === "frame" || passiveShape ? undefined
    : canvasChart ? "chart" : tableCard ? "table"
    : markdownCard ? "editor" : data.kind === "note" ? "note"
    : data.kind === "notebook-output" || cardHeading ? "output" : "artwork";
  const cardViewport = useCanvasCardViewport(
    content,
    surface,
    singleSelection || textEditingActive || !!textDraft,
    `${actions.boardId}:${id}`,
    actions.visible !== false,
  );
  // A passive line only needs the scale for its transparent hit area. Share
  // the canvas unit instead of rendering every line on every zoom frame.
  const previewLine = shapeType === "line" && cardViewport.preview;
  const needsZoom = (editable && (singleSelection || !!connectionRole || !!textDraft || (presentation && tableNode))) ||
    (shapeType === "line" && !previewLine) || !!work;
  const zoom = useStore(needsZoom ? selectZoom : unitZoom);
  const rectangle = {
    x: positionAbsoluteX + (shapeFrame?.x ?? 0),
    y: positionAbsoluteY + (shapeFrame?.y ?? 0),
    width: shapeFrame?.width ?? width ?? 480,
    height: shapeFrame?.height ?? height ?? 300,
  };
  // The flow wrapper alternates between fractional model bounds and rounded
  // DOM measurements. Only changes to the actual shape can move its anchors.
  const anchorGeometry = `${shapeType}:${rotation}:${rectangle.width}:${rectangle.height}`;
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
      const style = article?.parentElement?.style;
      const minWidth = tableNode && style?.getPropertyValue("--board-table-content-width");
      const minHeight = minWidth && style?.getPropertyValue("--board-table-wrapped-height");
      const sides = {
        left: control.classList.contains("left"),
        right: control.classList.contains("right"),
        top: control.classList.contains("top"),
        bottom: control.classList.contains("bottom"),
      };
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
        sides,
        raw,
        size,
        minWidth ? parseFloat(minWidth) : undefined,
        minHeight ? parseFloat(minHeight) : undefined,
        tableResize.current && (sides.left || sides.right) && (!tableResize.current.corner || minWidth)
          ? measureTableColumnsForResize(tableResize.current.article)
          : undefined,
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
      if (event.shiftKey || event.metaKey || event.altKey || multipleSelection) return;
      // XYFlow may select the note on mousedown, before this click arrives.
      if (!presentation && !(event.detail ? noteSelectedOnPress.current : selected)) return;
    } else event.stopPropagation();
    if (textEditingActive) return;
    // Hit-test the mounted editor, since the preview is replaced on entry.
    // Markdown handles its own selection in CodeMirror.
    if (data.kind !== "markdown") textEditClick.current = event.nativeEvent;
    setEditingText(true);
  }
  function fitTableOnDoubleClick(event: MouseEvent<HTMLElement>) {
    if (event.button !== 0 || event.ctrlKey || !(event.target instanceof Element)) return;
    // Both bottom corners keep their existing height shortcut.
    const bottom = event.target.closest(".board-resize-line.bottom, .board-resize-handle.bottom, .react-flow__handle-bottom");
    if (!bottom && !event.target.closest(".board-resize-line.right, .board-resize-handle.right, .react-flow__handle-right")) return;
    event.preventDefault();
    event.stopPropagation();
    pendingTableFit.current?.abort();
    if (!bottom) {
      pendingTableFit.current = null;
      const width = measureTableWidthToFit(event.currentTarget);
      if (width !== undefined) actions.fitTableWidth?.(id, width);
      return;
    }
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
  const showResizer = singleSelection && editable &&
    rotation === 0 && shapeType !== "line" &&
    !(frame?.childIds.length && frame.layout !== "free");
  const article = (
    <article
      ref={cardHeading || previewLine ? camera?.bindActionScale : undefined}
      className={`board-artifact board-artifact-${data.kind}${presentation ? " presentation-artifact" : ""}${selected ? " board-artifact-selected" : ""}${work ? " agent-work-active" : ""}`}
      aria-label={hasBoardCardHeading(data) ? nodeLabel : data.title || undefined}
      onPointerDownCapture={data.kind === "note" ? () => {
        noteSelectedOnPress.current = singleSelection;
      } : undefined}
      onClick={data.kind === "note" ? editText : undefined}
      onDoubleClick={data.kind === "note" ? editText : undefined}
      onDoubleClickCapture={tableNode && selected && editable ? fitTableOnDoubleClick : undefined}
      {...attributes}
      data-table-grow-limit={growTable
        ? presentation ? Math.max(0, Math.floor(slideHeight - positionAbsoluteY)) : TABLE_RESIZE_MAXIMUM
        : undefined}
      data-text-draft={textDraft ? true : undefined}
      data-show-resizer={showResizer || undefined}
      data-chart-overview={cardViewport.overview || undefined}
      data-board-overview={cardViewport.preview || passiveShape || undefined}
      // An inert ancestor suppresses both pointer and keyboard activation of
      // the Markdown source links, even when their CSS restores pointer events.
      inert={actions.inspectPresentationCharts && !inspectable && !tableNode && data.kind !== "markdown"}
      data-agent-worker={work?.worker?.id}
      style={
        {
          "--board-resize-unit": previewLine ? "var(--board-action-unit, 1px)" : `${1 / zoom}px`,
          ...workStyle(work),
          ...style,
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
        minWidth={tableNode ? 1 : data.kind === "markdown" ? 240 : headerless || canvasChart ? freeformMinimum : 280}
        minHeight={tableNode ? 1 : data.kind === "markdown" ? 140 : headerless || canvasChart ? freeformMinimum : 180}
        isVisible={showResizer}
        lineClassName="board-resize-line"
        handleClassName="board-resize-handle"
        autoScale={false}
        onResizeStart={resizeStart}
        onResize={resize}
        onResizeEnd={resizeEnd}
      />
      {singleSelection &&
        editable &&
        transformKind &&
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
            kind={transformKind}
            minimum={freeformMinimum}
            rotation={rotation}
            zoom={zoom}
            rectangle={rectangle}
            onStart={() => actions.shapeTransformStart!(id)}
            onChange={(patch) => actions.shapeTransform!(id, patch)}
            onEnd={(cancelled) => actions.shapeTransformEnd!(id, cancelled)}
          />
        ))}
      {/* Idle dense cards only need anchors occupied by existing arrows. */}
      {boardHandleOptions.map(({ value, label }) => (handles === "all" || handles.includes(value)) && (
        <Handle
          key={value}
          id={value}
          type="source"
          position={handlePositions[rotatedHandleSide(value, rotation)]}
          style={handleStyle(shapeType, value, rotation)}
          data-connection-role={connectionRole}
          data-attached={(selected && attachedSides.includes(value)) || undefined}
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
      {tableCard && editable &&
        (actions.createLinkedChart || actions.createFilteredTable) && (
        <BoardSelectionIds.Consumer>
          {ids => (!ids || ids.size < 2) && (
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
        </BoardSelectionIds.Consumer>
      )}
      {work && (presentation || headerless || captionless) && (
        <div className="board-node-agent-indicator">
          <AgentWorkIndicator work={work} compact={!work.worker} />
        </div>
      )}
      {frame && actions.editable && (
        <FrameCaption key={JSON.stringify([actions.boardId, id, data.title, editable])}
          title={data.title} rename={editable ? title => actions.update(id, { title }) : undefined} />
      )}
      {cardHeading && !captionless && (
        <BoardCardHeading data={data} onDoubleClick={() => actions.inspect(id, true)}>
          <AgentWorkIndicator work={work} compact={!work?.worker} />
        </BoardCardHeading>
      )}
      {!presentation && !headerless && !cardHeading && (
        <header className="board-node-header">
          <AgentWorkIndicator work={work} compact={!work?.worker} />
          <BoardNodeTitle data={data} />
          {!markdownCard && <span className="board-node-toolbar nodrag nopan">
            <button
              title="Свойства блока"
              aria-label={`Свойства: ${nodeLabel}`}
              onClick={() => actions.inspect(id)}
            >
              <SlidersHorizontal size={16} aria-hidden="true" />
            </button>
            {data.source && (
              <button
                title="Открыть исходный SQL"
                aria-label="Открыть исходный SQL"
                onClick={() => actions.openSource(id)}
              >
                <Code size={16} aria-hidden="true" />
              </button>
            )}
          </span>}
        </header>
      )}
      <div
        ref={content}
        data-chart-view={data.view === "chart" || data.view === "custom" ? data.view : undefined}
        data-retained-preview={cardViewport.retained || undefined}
        data-slide-table={slideTableActive || undefined}
        style={tablePadding !== undefined ? {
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
          !presentation && !headerless && !markdownCard && !tableCard && !captionless && "nodrag",
          !cardViewport.preview && !freeform && !isBoardChartCard(data) && "nowheel",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {(cardViewport.preview || passiveShape) && (tableCard ? (
          <BoardTablePreview data={data} width={rectangle.width} height={rectangle.height} />
        ) : (
          <BoardContentPreview
            data={data}
            width={rectangle.width}
            height={rectangle.height}
            ink={data.kind === "note" ? noteText ?? "#211d1a" : textTarget.ink}
          />
        ))}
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
        {data.kind === "notebook-output" && cardViewport.mount && (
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
        {!cardViewport.preview && data.kind === "drawing" && <DrawingStroke stroke={data.drawing} />}
        {!cardViewport.preview && data.kind === "function-plot" && (
          <FunctionPlot spec={data.functionPlot} width={rectangle.width} height={rectangle.height} ink={textTarget.ink} />
        )}
        {!cardViewport.preview && data.kind === "image" && data.image && (
          <ImageContent
            key={data.image.id}
            image={data.image}
            title={data.title}
            size={rectangle}
          />
        )}
        {!cardViewport.preview && data.kind === "note" && (
          <StickyNoteEditor
            value={data.text ?? ""}
            size={presentation ? undefined : rectangle}
            block={{ ...textTarget, ink: noteText ?? (presentation ? colors?.text : "#211d1a") }}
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
        {!cardViewport.preview && !passiveShape && data.kind === "shape" && (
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
        {!cardViewport.preview && data.kind === "text" && (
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
        {markdownCard && (!cardViewport.preview || cardViewport.retained) && (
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
  const card = cardHeading || actions.editable ? (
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
      slideHeight={slideHeight}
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

// Rotated nodes need their current origin to resize along local axes.
const ArtifactBody = memo(
  ArtifactNode,
  (previous, next) =>
    previous.id === next.id &&
    previous.data === next.data &&
    previous.multipleSelection === next.multipleSelection &&
    previous.selected === next.selected &&
    ((next.data.kind !== "note" && next.data.kind !== "image") ||
      (previous.width === next.width && previous.height === next.height)) &&
    ((!next.data.shapeFrame && next.data.kind !== "shape" && !isBoardTableCard(next.data)) ||
      ((!!next.data.shapeFrame || (previous.width === next.width && previous.height === next.height)) &&
        previous.positionAbsoluteX === next.positionAbsoluteX &&
        previous.positionAbsoluteY === next.positionAbsoluteY)),
);

// XYFlow still selects the real nodes for keyboard commands and group drags.
// Read the committed selection only on selected wrappers. XYFlow may still
// pass the old selected flag for one render when a group is cleared. Avoid
// activating a single-card editor on every former member in that render.
export default function ArtifactSelection(props: NodeProps<ArtifactFlowNode>) {
  const ids = props.selected ? use(BoardSelectionIds) : null;
  const multiple = !!ids && ids.size > 1;
  const { presentation } = useContext(BoardActions);
  const selected = props.selected && (!ids || ids.has(props.id)) && (presentation || !multiple);
  return <ArtifactBody {...props} selected={!!selected}
    multipleSelection={multiple && !!presentation} />;
}
