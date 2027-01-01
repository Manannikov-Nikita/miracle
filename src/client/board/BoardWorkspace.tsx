import { colorScheme, useAnimationsEnabled, useAppearance, useBoardBackground } from "../appearance";
import { useRoleColors } from "../colors/role-colors";
import { useProjectSettings } from "../project-settings";
import { resolveBoardDocumentColors } from "../../shared/board-role-colors";
import { projectRoles } from "../../shared/color-roles";
import { ColorEditContext, colorHistoryShortcut } from "../colors/color-edit";
import { boardSurface, chartSurfaceColors } from "./chart-surface";
import { unavailableBoardFonts } from "../local-fonts";
import { useTimedDelete } from "../components/DeleteUndo";
import { chartNodes, chartPosition, compactChart, dependents, detachChart, hiddenSource, isChartSource, resolveChart } from "../../shared/linked-charts";
import { boardValuesEqual } from "../../shared/board-merge";
import { moveBoardLayers, moveEdgeLayer, type LayerMove } from "./board-layers";
import { parseAgentObjectLink } from "../../shared/agent-object-link";
import { openAgentObjectLink } from "../agents/AgentWindowBridge";
import { convertLegacyNotebookTable } from "../../shared/notebook-snapshot";
import {
  NOTEBOOK_OUTPUT_MIME,
  readOutputDrag,
  saveDroppedOutput,
  type DroppedOutput,
} from "../jupyter/output";
import { requestCanvasTextEdit } from "./canvas-text-edit";
import { fitShapeText, fitTextBlock, resizeTextBlock, textBlockMinimum } from "./text-block-layout";
import {
  startFrameDrag, frameGestureIds, wrapInFrame, updateFrameNode,
} from "./frame-tools";
import CanvasDragOverlay from "./CanvasDragOverlay";
import BoardGuide from "./BoardGuide";
import DrawingTools from "./DrawingTools";
import CanvasComments from "../comments/CanvasComments";
import FrameTools from "./FrameTools";
import SlideTools from "./SlideTools";
import ImageTools, { type ImagePreview } from "./ImageTools";
import type { TableSettingsTarget } from "./TableSettings";
import { withBoardResultView } from "./board-result-view";
import CanvasToolPreview from "./CanvasToolPreview";
import CardPlacement, { linkedChartSize } from "./CardPlacement";
import type { StartCardPlacement } from "./board-actions";
import {
  canDrawTool,
  createToolNode,
  type CanvasTool,
  type CanvasPoint,
  type ShapeDrawing,
  type ShapeTool,
} from "./canvas-tools";
import { drawShape } from "./draw-shape";
import { canvasToolShortcut, isToolShortcutTarget, toolShortcutAttributes } from "./tool-shortcuts";
import { useToolDrag, type ToolDragPoint } from "./useToolDrag";
import {
  clipboardImageFiles,
  uploadBoardImage,
  validateImageFiles,
} from "./image-upload";
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ReactFlowProvider,
  Controls,
  ControlButton,
  ConnectionMode,
  MiniMap,
  ViewportPortal,
  useReactFlow,
  useStoreApi,
  getNodesBounds,
  getViewportForBounds,
  type NodeChange,
  type EdgeChange,
  type Connection as FlowConnection,
  type ResizeParams,
} from "@xyflow/react";
import { BoardDocumentDialog, type BoardDialogAction } from "./BoardDocumentDialog";
import { createCanvasDocument } from "./create-canvas-document";
import { boardSummary } from "../board-collection";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  CornersOut,
  PresentationChart,
  DownloadSimple,
  ProjectorScreen,
  FileMd,
  FrameCorners,
  Note,
  PencilSimpleLine,
  ChatCircleText,
  Plus,
  SlidersHorizontal,
  TextT,
  Table,
  Toolbox,
  WaveSine,
} from "@phosphor-icons/react";
import "@xyflow/react/dist/style.css";
import type {
  Board,
  BoardDocument,
  BoardKind,
  BoardSummary,
  PresentationSlide,
  BoardEdge,
  BoardNode,
  BoardNodeData,
  BoardArtifactEdit,
  QuerySource,
  ResultSet,
} from "../../shared/types";
import { api } from "../api";
import {
  boardCardLabel,
  isBoardChartCard,
  isBoardTableCard,
  hasBoardCardHeading,
} from "../../shared/board-card-heading";
import {
  copyFrameNode,
  frameSelectionIds,
  frameChildSurfaces,
  reconcileFrameNodes,
} from "../../shared/board-frames";
import { DEFAULT_RESULT_SIZE } from "../../shared/chart-size";
import {
  readCanvasSearchText,
  type CanvasSearchTarget,
} from "../../shared/canvas-search-text";
import { resolveSearchMatch } from "../../shared/workspace-search";
import {
  useCanvasWorkspace,
  type CanvasDestination,
  type CanvasHandle,
} from "../canvas-workspace";
import {
  PRESENTATION_MAX_SLIDES,
  presentationSize,
  presentationBackground,
} from "../../shared/presentation";
import { useProjectSync } from "../agents/ProjectSync";
import { useAgentWorkLocks } from "../agents/useAgentWork";
import {
  boardWork,
  nodeWork,
  slideDeletionWork,
  slideWork,
} from "./agent-work";
import { normalizeRotation, rotatedResize } from "./shape-rotation";
import type { ShapeTransformPatch } from "./ShapeTransformControls";
import ArtifactNode, { type ArtifactFlowNode } from "./ArtifactNode";
import { BoardActions } from "./board-actions";
import Inspector from "./Inspector";
import SelectionInspector from "./SelectionInspector";
import { applySelectionStyle, hasSelectionStyle, type SelectionStyle } from "./selection-style";
import ShapePicker from "./ShapePicker";
import { presentationColors } from "./presentation-colors";
import { splitSlideTable } from "./split-slide-table";
import type { SlideTablePage } from "./slide-table-layout";
import { convertShapeToConnector, shapeConnector } from "./shape-connector";
import BoardFlow from "./BoardFlow";
import BoardDots from "./BoardDots";
import BoardMiniMap from "./BoardMiniMap";
import { isDenseCanvas } from "./board-chart-overview";
import BoardEdgeView, {
  type BoardFlowEdge,
  type BoardEdgeGeometryPatch,
} from "./BoardEdgeView";
import { edgeBendPoint } from "./edge-appearance";
import { documentEdgeGeometry } from "./edge-geometry";
import {
  edgeGeometryKey,
  relatedSourceNodeIds,
  withSourceHighlight,
  toBoardFlow,
  type BoardCanvasNode,
} from "./edge-flow";
import { createResultNode, emptyDocument, removeNode } from "./model";
import { useBoard } from "./useBoard";
import { readBoardViewport, saveBoardViewport } from "./viewport";
import { visibleSnapNodes } from "./board-window";
import {
  applyBoardNodeChanges,
  tableHeaderDragSelector,
  toArtifactFlowNode,
  updateTableMeasurements,
  visibleTableSize,
  withTableSize,
  type TableMeasurements,
} from "./flow-nodes";
import { getNodeVisualBounds, supportsDataRotation } from "./shape-geometry";
import { boardHandleSide } from "./connection-sides";
import {
  alignBoardNodes,
  snapBoardNodes,
  type AlignmentAction,
  type AlignmentGuide,
} from "./alignment";
import { AlignmentGuides } from "./AlignmentGuides";
import GroupToolbar from "./GroupToolbar";
import { GroupResize, MarqueeOutlines } from "./GroupResize";
import { startGroupMove, type GroupMove } from "./group-move";
import {
  assignGroup, copyGroupEdge, groupDragChanges, groupSelectionIds, marqueeSelection,
  moveGroupEdges, selectionEdges,
} from "./board-groups";
import {
  limitTableResize,
  snapResizedNode,
  TABLE_RESIZE_MAXIMUM,
  tableResizeMaximum,
  type ResizeSides,
  type ResizeSize,
} from "./resize-snapping";
import { tableEdgeResize, type DisplayedTableColumn } from "./table-edge-resize";
import { preserveResizeAspect } from "./resize-aspect";
import {
  copyBoardSelection,
  createBoardFragment,
  type BoardFragment,
  nativeBoardClipboardTarget,
  pasteBoardFragment,
  readBoardClipboard,
} from "./clipboard";
import { loadDefaultPresentationGrid } from "../presentation-grid-preferences";
import { PresentationGridOverlay } from "./PresentationGrid";
import { placePresentationNodes, slideGridSettings } from "./presentation-grid";
import PresentationSlides from "./PresentationSlides";
import PresentationShow, {
  requestPresentationFullscreen,
  exitPresentationFullscreen,
  openPresentationPresenter,
} from "./PresentationShow";
import {
  addPresentationSlide,
  constrainSlideViewport,
  duplicatePresentationSlide,
  fitPresentationSlide,
  insertTemplateSlide,
  presentationSlideContent,
  removePresentationSlide,
  presentationPanExtent,
  slideSideGutter,
  validateCanvasCapacity,
  validateCanvasInsertion,
} from "./presentation-model";
import "./board.css";
export { createResultNode } from "./model";
export interface BoardWorkspaceProps {
  workspaceId: string;
  documentId?: string;
  onOpenDocument?: (document: BoardSummary, append?: boolean) => void;
  onDocumentChange?: (document: BoardSummary) => void;
  onDocumentsChanged?: (documents: BoardSummary[]) => void;
  onDocumentDeleted?: (kind: BoardKind, id: string) => void;
  incomingResult?: ResultSet | null;
  onIncomingConsumed?: () => void;
  kind?: BoardKind;
  active?: boolean;
  visible?: boolean;
  onActivate?: () => void;
  onDiscussSelection?: () => void;
  onOpenSource: (source: QuerySource, title: string, target: import("../../shared/agents").BoardSqlSource) => void;
  onNotify: (message: string, tone?: "error" | "success" | "info") => void;
}
function downloadDraft(filename: string, value: unknown) {
  const blob = new Blob([JSON.stringify(value, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const nodeTypes = { artifact: ArtifactNode, "edge-anchor": () => null };
const edgeTypes = { board: BoardEdgeView };
// Documents store explicit sizes, while transient React Flow measurements are not persisted.
const boardFitOptions = { padding: 0.15, includeHiddenNodes: true };
function canvasFocusTarget(target: EventTarget | null): target is Element {
  return (
    target instanceof Element &&
    !target.closest(
      "a[href],button,input,select,textarea,[contenteditable=true],[role=textbox],.cm-editor,.monaco-editor,.board-sql-table,.canvas-format-bar,.image-tools-layer,.board-practice",
    )
  );
}
function createTextDraft(point: CanvasPoint, slide?: PresentationSlide): BoardNode {
  const node = createToolNode({ kind: "text" }, point, {
    id: crypto.randomUUID(),
    slideId: slide?.id,
    textColor: slide && presentationColors(slide.background).text,
  });
  node.data.text = "";
  const slideSize = presentationSize(slide);
  const draft = fitTextBlock(node, { center: point, slideSize });
  // Place the caret at the click, allowing for the first line at slide edges.
  const lineHeight = (node.data.textStyle?.fontSize ?? 32) * 1.25;
  const position = { x: point.x, y: point.y - lineHeight / 2 };
  if (slide) {
    position.x = Math.min(position.x, slideSize.width - (draft.width ?? node.width));
    position.y = Math.max(0, Math.min(position.y, slideSize.height - (draft.height ?? node.height)));
  }
  return { ...draft, position };
}
function Workspace({
  workspaceId,
  incomingResult,
  onIncomingConsumed,
  onOpenSource,
  onNotify,
  documentId,
  onOpenDocument,
  onDocumentChange,
  onDocumentsChanged,
  onDocumentDeleted,
  kind = "board",
  active = true,
  visible = true,
  onActivate,
  onDiscussSelection,
}: BoardWorkspaceProps) {
  const theme = useAppearance();
  const animations = useAnimationsEnabled();
  const scheme = colorScheme(theme);
  const notifyRef = useRef(onNotify);
  notifyRef.current = onNotify;
  const notify = useCallback(
    (message: string, tone?: "error" | "success" | "info") =>
      notifyRef.current(message, tone),
    [],
  );
  const workspaceRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const groupAnchor = useRef<HTMLDivElement>(null);
  const registry = useCanvasWorkspace();
  const store = useBoard(workspaceId, notify, kind, false, documentId);
  const tabCallbacks = useRef({
    onOpenDocument,
    onDocumentChange,
    onDocumentsChanged,
    onDocumentDeleted,
  });
  tabCallbacks.current = {
    onOpenDocument,
    onDocumentChange,
    onDocumentsChanged,
    onDocumentDeleted,
  };
  const { board, editable, change, flushDraft } = store;
  // Probe only names authored in the opened document. A drag must not
  // recheck the operating system or enumerate its fonts.
  useEffect(() => {
    const current = store.current.current;
    if (!active || !visible || !current || current.id !== board?.id || store.missing) return;
    let activeCheck = true;
    void unavailableBoardFonts(current.document.nodes).then((missing) => {
      if (!activeCheck || !missing.length) return;
      const names = missing.slice(0, 3).map((name) => `«${name}»`).join(", ");
      const message = missing.length === 1
        ? `Шрифт ${names} недоступен.`
        : `Недоступны шрифты ${names}${missing.length > 3 ? " и другие" : ""}.`;
      notify(`${message} Используется запасной шрифт. Переносы строк могут отличаться.`, "info");
    });
    return () => { activeCheck = false; };
  }, [store.current, store.missing, board?.id, active, visible, notify]);
  const textHistory = useRef({ undo: store.undo, redo: store.redo });
  textHistory.current = { undo: store.undo, redo: store.redo };
  useEffect(() => {
    if (board && !store.missing && (!documentId || board.id === documentId))
      tabCallbacks.current.onDocumentChange?.(boardSummary(board));
  }, [board?.id, board?.name, documentId, kind, store.missing]);
  useEffect(() => {
    if (store.removed && documentId)
      tabCallbacks.current.onDocumentDeleted?.(kind, documentId);
  }, [store.removed, documentId, kind]);
  useEffect(() => {
    if (!store.loading && (store.list.length || store.ready))
      tabCallbacks.current.onDocumentsChanged?.(
        store.list,
      );
  }, [store.list, store.loading, store.ready, kind]);
  const openCreated = (created: Board) => {
    tabCallbacks.current.onOpenDocument?.(boardSummary(created));
    return created;
  };
  const emptyCollection = store.ready && !board && !store.list.some(item => !item.isTemplate);
  const agentLocks = useAgentWorkLocks();
  const workIndex = store.getWorkIndex(board);
  const presentation = kind === "presentation";
  const personalBackground = useBoardBackground();
  const roleColors = useRoleColors();
  const overrides = useProjectSettings().settings?.colorRoles;
  const customRoles = projectRoles(theme, overrides);
  const boardBackground = customRoles.background ?? personalBackground;
  const canvasBackground = presentation ? undefined : boardBackground;
  const customInk = canvasBackground && chartSurfaceColors(canvasBackground);
  const canvasColors = !presentation && (customInk || customRoles.text || customRoles.muted ||
    customRoles.border || customRoles.accent)
    ? {
        text: roleColors.text,
        muted: roleColors.muted,
        grid: customRoles.border ?? (customInk ? customInk.grid : roleColors.border),
        accent: customRoles.accent ?? (customInk ? customInk.accent : roleColors.accent),
      }
    : undefined;
  const canvasInk = roleColors.text;
  const canvasDots = (
    <BoardDots
      presentation={presentation}
      color={!presentation && theme === "blueprint"
        ? `color-mix(in srgb, ${canvasInk} 55%, transparent)`
        : canvasColors?.grid ?? "var(--board-border)"}
    />
  );
  const [slideSelections, setSlideSelections] = useState<
    Record<string, string>
  >({});
  const slide =
    board?.document.slides?.find(
      (slide) => slide.id === slideSelections[board.id],
    ) ?? board?.document.slides?.[0];
  const slideId = slide?.id;
  const slideSize = useMemo(() => presentationSize(slide), [slide?.width, slide?.height]);
  const slideSnapFrame = useMemo(() => ({
    x: 0, y: 0, right: slideSize.width, bottom: slideSize.height,
  }), [slideSize]);
  const slidePanExtent = useMemo(() => presentationPanExtent(slideSize), [slideSize]);
  const [selectedSlideBody, setSelectedSlideBody] = useState<string>();
  const [canvasMode, setCanvasMode] = useState<"drawing" | "comment">();
  const slideMetadataEditable = !!(
    board && slide && editable && !store.conflict &&
    !slideWork(agentLocks, board.id, slide.id)
  );
  const activeRef = useRef(active);
  activeRef.current = active;
  const slideRef = useRef(slideId);
  slideRef.current = slideId;
  const selectSlide = (id: string) => {
    const current = store.current.current;
    if (!current) return;
    setSelectedSlideBody(undefined);
    slideRef.current = id;
    setSlideSelections((values) => ({ ...values, [current.id]: id }));
  };
  const cameraId = board && (slideId ? `${board.id}:${slideId}` : board.id);
  const emptyBoard = !!board && !board.document.edges.length &&
    !board.document.nodes.some(node => !node.data.sourceOnly);
  // Choose the camera once per canvas or slide; incoming revisions leave it in place.
  const initialViewport = useMemo(() => {
    if (!cameraId) return;
    const saved = readBoardViewport(workspaceId, cameraId);
    if (saved || presentation) return saved;
    return board?.document.viewport ?? (emptyBoard ? { x: 0, y: 0, zoom: 1 } : undefined);
  }, [workspaceId, cameraId]);
  const [resizePreview, setResizePreview] = useState<BoardDocument | null>(null);
  const [imagePreview, setImagePreview] = useState<ImagePreview | null>(null);
  const [cropRequest, setCropRequest] = useState<string>();
  // A double-click can select the image and mount its tools in the same render.
  useEffect(() => {
    if (cropRequest) setCropRequest(undefined);
  }, [cropRequest]);
  const [tableMeasurements, setTableMeasurements] = useState<TableMeasurements>();
  const tables = tableMeasurements?.scope === cameraId ? tableMeasurements : undefined;
  const displayedDocument = useMemo(() => {
    const doc = resizePreview ?? board?.document;
    if (!doc || !imagePreview) return doc;
    const { source, next } = imagePreview;
    return { ...doc, nodes: doc.nodes.map(node => node === source ? next : node) };
  }, [board?.document, resizePreview, imagePreview]);
  const visibleContent = useMemo(
    () =>
      displayedDocument
        ? slideId
          ? presentationSlideContent(displayedDocument, slideId)
          : { ...displayedDocument, nodes: displayedDocument.nodes.filter(n => !n.data.sourceOnly) }
        : null,
    [displayedDocument, slideId],
  );
  // A loose endpoint stores world coordinates. Moving or removing its group
  // would write to the arrow even if its own editor is locked.
  const pinnedGroups = useMemo(() => {
    const pinned = new Set<string>();
    if (workIndex?.edges.size) {
      for (const edge of visibleContent?.edges ?? [])
        if (edge.groupId && workIndex.edges.has(edge.id)) pinned.add(edge.groupId);
    }
    return pinned;
  }, [workIndex, visibleContent?.edges]);
  const [previewNodes, setPreviewNodes] = useState<BoardNode[] | null>(null);
  const imageUploadPending = useRef(false);
  const [shapePickerOpen, setShapePickerOpen] = useState(false);
  const [selectedShapeTool, setSelectedShapeTool] = useState<ShapeTool>("rounded-rectangle");
  const [show, setShow] = useState<{
    boardId: string;
    slideId: string;
    trigger: HTMLElement;
    fullscreenRequest: Promise<boolean>;
    presenterWindow?: Window;
  } | null>(null);
  const closeShow = useCallback(() => setShow(null), []);
  const showPending = useRef(false);
  const [startingShow, setStartingShow] = useState(false);
  const [exporting, setExporting] = useState(false);
  const canStartShow =
    !startingShow &&
    !store.loading &&
    !store.conflict &&
    board?.document.slides?.some((item) => !item.skipped);
  const flow = useReactFlow<BoardCanvasNode, BoardFlowEdge>();
  const flowStore = useStoreApi();
  const transferDrag = useRef<{
    boardId: string;
    cancelled: boolean;
    ids: Set<string>;
    origin: { left: number; top: number };
    viewport: ReturnType<typeof flow.getViewport>;
  } | null>(null);
  const flowId = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [selectedEdge, setSelectedEdgeId] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState<BoardNode | null>(null);
  useEffect(() => {
    setTextDraft(null);
  }, [cameraId, active, editable, store.conflict]);
  const marqueeStart = useRef<CanvasPoint | null>(null);
  // XYFlow temporarily mutates its internal selection on pointer moves.
  // Clear that transient state before committing the final, grouped result.
  const finishMarquee = useCallback(() => {
    const start = marqueeStart.current;
    if (start && !presentation) {
      const state = flowStore.getState();
      state.unselectNodesAndEdges({ nodes: [...state.nodeLookup.values()], edges: [] });
      if (state.userSelectionRect)
        flowStore.setState({ userSelectionActive: false, userSelectionRect: null });
    }
    marqueeStart.current = null;
    return start;
  }, [flowStore, presentation]);
  useEffect(() => () => { marqueeStart.current = null; }, [cameraId, active]);
  const looseArrows = useRef(new Set<string>());
  const highlightSources = visible && !presentation && !selectedEdge && selectedIds.size > 0;
  const renderedBoard = useMemo(
    () =>
      board
        ? (() => {
            const rendered = toBoardFlow(
              {
                ...board.document,
                ...visibleContent,
                nodes: chartNodes((previewNodes ?? visibleContent!.nodes).filter(n => !n.data.sourceOnly), displayedDocument!.nodes),
              },
              selectedIds,
            );
            // Keep the editor mounted under the same id when its first text
            // turns the temporary flow node into a saved board object.
            if (textDraft && textDraft.slideId === slideId) {
              rendered.nodes.push({
                ...toArtifactFlowNode(textDraft, null),
                draggable: false,
                selectable: false,
                connectable: false,
              });
            }
            const related = highlightSources ? relatedSourceNodeIds(rendered.nodes) : undefined;
            return {
              ...rendered,
              nodes: rendered.nodes.map((item) => {
                const source = related?.has(item.id)
                  ? withSourceHighlight(item)
                  : item;
                const size = source.type === "artifact" && visibleTableSize(source, tables?.heights, tables?.widths);
                const original = size
                  ? { ...source, measured: { ...source.measured, ...size } }
                  : source;
                const displayed =
                  previewNodes && transferDrag.current?.ids.has(original.id)
                    ? { ...original, style: { ...original.style, opacity: 0 } }
                    : original;
                const node =
                  presentation && original.type === "artifact"
                    ? {
                        ...displayed,
                        dragHandle:
                          original.selected && isBoardTableCard(original.data)
                            ? tableHeaderDragSelector + ", thead"
                            : ".presentation-artifact",
                      }
                    : displayed;
                return node.type === "artifact" &&
                  workIndex?.nodes.has(node.id)
                  ? {
                      ...node,
                      draggable: false,
                      connectable: false,
                      deletable: false,
                    }
                  : node.type === "artifact" && workIndex?.protectedNodes.has(node.id)
                    ? { ...node, deletable: false }
                    : node;
              }),
            };
          })()
        : { nodes: [], edges: [] },
    [
      board?.document,
      visibleContent,
      tables,
      previewNodes,
      textDraft,
      slideId,
      selectedIds,
      highlightSources,
      workIndex,
      presentation,
    ],
  );
  const windowed = !presentation && isDenseCanvas(renderedBoard.nodes);
  const fitBoard = () => {
    // On an empty canvas XYFlow queues fitView until the first insert, then
    // unexpectedly recentres and zooms the object away from its drop point.
    if (emptyBoard || !renderedBoard.nodes.length) return;
    const canvas = canvasRef.current;
    if (!windowed || !canvas) return void flow.fitView(boardFitOptions);
    // The full model also contains loose arrow endpoints and distant cards.
    const bounds = getNodesBounds(renderedBoard.nodes);
    void flow.setViewport(getViewportForBounds(
      bounds, canvas.clientWidth, canvas.clientHeight, 0.15, 2, boardFitOptions.padding,
    ));
  };
  const selectionRef = useRef<ReadonlySet<string>>(selectedIds);
  const selectedEdgeRef = useRef<{
    boardId: string;
    slideId?: string;
    id: string;
  } | null>(null);
  const setSelectedEdge = useCallback(
    (id: string | null) => {
      const boardId = store.current.current?.id;
      selectedEdgeRef.current =
        id && boardId ? { boardId, slideId: slideRef.current, id } : null;
      setSelectedEdgeId(id);
    },
    [store.current],
  );
  const projectSync = useProjectSync();
  const readContext = useCallback(() => {
    if (!activeRef.current || store.isMissing()) return {};
    const current = store.current.current;
    if (!current) return {};
    const selection = selectedEdgeRef.current;
    const edge =
      selection?.boardId === current.id &&
      selection.slideId === slideRef.current
        ? current.document.edges.find(
            (edge) =>
              edge.id === selection.id &&
              edge.slideId === selection.slideId,
          )
        : undefined;
    const arrows = edge ? [edge] : selectionEdges(
      current.document.nodes,
      current.document.edges.filter(item => item.slideId === slideRef.current),
      selectionRef.current,
    );
    return {
      boardId: current.id,
      ...(slideRef.current ? { slideId: slideRef.current } : {}),
      boardNodes:
        current.document.nodes
          .filter(
            (node) =>
              node.slideId === slideRef.current &&
              selectionRef.current.has(node.id),
          )
          .map((node) => ({
            id: node.id,
            title: boardCardLabel(node.data),
          })),
      ...(arrows.length
        ? {
            boardEdges: arrows.slice(0, 50).map(item => ({
              id: item.id, label: item.label?.trim() || "Стрелка",
            })),
          }
        : {}),
    };
  }, [store.current, store.isMissing]);
  const lastContext = useRef<ReturnType<typeof readContext> | null>(null);
  useEffect(
    () =>
      projectSync?.register(`canvas-context:${documentId ?? kind}`, {
        context: readContext,
        // useBoard registers the board's pending writes separately.
        flush: async () => {},
      }),
    [projectSync, readContext, kind, documentId],
  );
  useEffect(() => {
    if (!projectSync) return;
    // A drag changes coordinates but usually leaves the agent selection intact.
    const context = readContext();
    if (boardValuesEqual(lastContext.current, context)) return;
    lastContext.current = context;
    projectSync.contextChanged();
  }, [
    projectSync,
    readContext,
    selectedIds,
    selectedEdge,
    board?.id,
    board?.document.nodes,
    board?.document.edges,
    slideId,
    active,
    store.missing,
  ]);
  const selectNodes = useCallback((ids: ReadonlySet<string>) => {
    looseArrows.current.clear();
    const nodes = store.current.current?.document.nodes.filter(
      node => node.slideId === slideRef.current,
    ) ?? [];
    const selection = groupSelectionIds(nodes, ids);
    const previous = selectionRef.current;
    // XYFlow may emit both a selection change and a click on the same node.
    // Keep an explicitly opened inspector and avoid rebuilding its flow nodes.
    if (selection.size === previous.size && [...selection].every(id => previous.has(id))) return;
    selectionRef.current = selection;
    setSelectedIds(selection);
    if (selection.size > 1 || nodes.some(node =>
        (node.data.kind === "text" || node.data.kind === "shape" || node.data.kind === "note" ||
          node.data.kind === "image" || node.data.kind === "drawing" || node.data.kind === "frame") && selection.has(node.id))) {
      setInspecting(false);
    }
  }, [store.current]);
  const selectEdge = useCallback((id: string) => {
    setSelectedEdge(id);
    setSelected(null);
    selectNodes(new Set());
    setInspecting(false);
  }, [setSelectedEdge, selectNodes]);
  const [guides, setGuides] = useState<AlignmentGuide[]>([]);
  const movingIds = useRef<ReadonlySet<string> | null>(null);
  const movePreview = useRef<((move: GroupMove | null) => void) | null>(null);
  const groupMove = useRef<ReturnType<typeof startGroupMove> | null>(null);
  const cancelledGroupMove = useRef(false);
  const clearGroupMove = useCallback(() => {
    if (groupMove.current) movePreview.current?.(null);
    groupMove.current = null;
  }, []);
  const temporaryDrag = useRef<{
    ids: ReadonlySet<string>;
    positions: Map<string, CanvasPoint>;
  } | null>(null);
  const frameDrag = useRef<ReturnType<typeof startFrameDrag>>(undefined);
  const altPressed = useRef(false);
  const shiftPressed = useRef(false);
  const duplicateDrag = useRef<{
    boardId: string;
    ids: Map<string, string>;
    sourceSelection: string[];
    edgeIds: Set<string>;
    cancelled: boolean;
  } | null>(null);
  const [nodeDrag, setNodeDrag] = useState<"move" | "copy" | "resize" | null>(null);
  const lastPaste = useRef<{
    copyId: string;
    boardId: string;
    slideId?: string;
    nextIndex: number;
  } | null>(null);
  const snapCancelled = useRef(false);
  const suppressDragClick = useRef(false);
  const pendingTextEdit = useRef<string | null>(null);
  const noteEditorPress = useRef<Element | null>(null);
  const inactiveTablePress = useRef<{ id: string; grid: HTMLElement | null } | null>(null);
  const clearTableSelection = useRef<(() => void) | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [tableTarget, setTableTarget] = useState<
    TableSettingsTarget & { nodeId: string }
  >();
  const searchNavigation = useRef<{
    controller: AbortController;
    dispose(): void;
  } | null>(null);
  const [searchReveal, setSearchReveal] = useState<{
    target: CanvasSearchTarget;
    signal: AbortSignal;
    selectionSequence: number;
    slideId?: string;
    acknowledge?(error?: Error): void;
    dispose(): void;
  } | null>(null);
  const hasSelection =
    board?.document.nodes.some((node) => selectedIds.has(node.id)) ||
    board?.document.edges.some((edge) => edge.id === selectedEdge);
  const [editingEdge, setEditingEdge] = useState<string | null>(null);
  useEffect(() => {
    if (editingEdge !== selectedEdge) setEditingEdge(null);
  }, [editingEdge, selectedEdge]);
  const [metadata, setMetadata] = useState<Record<string, ResultSet>>({});
  const [gridCapabilities, setGridCapabilities] = useState<
    Record<string, boolean>
  >({});
  const recordSourceCapability = useCallback(
    (id: string, supported: boolean) => {
      setGridCapabilities((previous) =>
        previous[id] === supported
          ? previous
          : { ...previous, [id]: supported },
      );
    },
    [],
  );
  const conflictRef = useRef(store.conflict);
  conflictRef.current = store.conflict;
  const [dialog, setDialog] = useState<BoardDialogAction | null>(null);
  const dialogTrigger = useRef<HTMLElement | null>(null);
  const exportTrigger = useRef<HTMLButtonElement>(null);
  const gesture = useRef<BoardDocument | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const restoreDragViewport = useCallback(
    (viewport: ReturnType<typeof flow.getViewport>) => {
      const current = flow.getViewport();
      if (
        current.x !== viewport.x ||
        current.y !== viewport.y ||
        current.zoom !== viewport.zoom
      )
        void flow.setViewport(viewport);
    },
    [flow],
  );
  const gestureNodes = useRef(new Set<string>());
  const gestureEdges = useRef(new Set<string>());
  const resizing = useRef<{
    boardId: string;
    id: string;
    sides: ResizeSides;
    start: ResizeParams;
    raw: ResizeParams;
    moved: boolean;
    ellipse: boolean;
    proportionalCorner: boolean;
    lockedAspect: boolean;
    canPreserveAspect: boolean;
    minimum?: { width: number; height: number };
    table?: {
      manual: boolean;
      edge?: ReturnType<typeof tableEdgeResize>;
      originalWidth?: number;
      minimumWidth: number;
      originalHeight?: number;
      minimumHeight: number;
      originalFill?: boolean;
      visibleHeight: number;
      maximum: ResizeSize;
    };
    proportional: boolean;
  } | null>(null);
  const editableRef = useRef(editable);
  editableRef.current = editable;
  // Loading another SQL result must not reinstall XYFlow's active resize handler.
  const resizeSources = useRef({ metadata, gridCapabilities });
  resizeSources.current = { metadata, gridCapabilities };
  const startTableDivider = useCallback((
    id: string, columnId: string, startWidth: number, columns: readonly DisplayedTableColumn[],
  ) => {
    const source = store.current.current?.document;
    const node = source?.nodes.find(item => item.id === id);
    if (!source || !node || !isBoardTableCard(node.data) || node.data.linkedTableId ||
        node.slideId !== slideRef.current || gesture.current || conflictRef.current ||
        !editableRef.current || !store.canEditNode(id)) return;
    const { metadata, gridCapabilities } = resizeSources.current;
    const resultId = node.data.resultSetId ?? "";
    const edge = tableEdgeResize(node, startWidth, { columnId }, columns,
      metadata[resultId], gridCapabilities[resultId]);
    if (!edge || startWidth > TABLE_RESIZE_MAXIMUM) return;
    // Both the card and the cells follow the same delta. Only pointer-up
    // writes to the document, so one undo also restores automatic widths.
    const resized = (delta: number) => {
      const width = startWidth + delta;
      const data = edge.apply(node.data, width);
      return {
        ...source,
        nodes: source.nodes.map(item => item === node ? { ...node, width, data } : item),
      };
    };
    const valid = () => store.current.current?.document === source && editableRef.current &&
      !conflictRef.current && node.slideId === slideRef.current && store.canEditNode(id);
    return {
      minDelta: edge.minimumWidth - startWidth,
      maxDelta: edge.maximumWidth - startWidth,
      preview(delta: number) {
        setResizePreview(delta && valid() ? resized(delta) : null);
      },
      finish(delta: number) {
        setResizePreview(null);
        if (delta && valid()) change(resized(delta));
      },
    };
  }, [store.current, store.canEditNode, change]);
  const resizeStart = useCallback(
    (
      id: string,
      sides: ResizeSides,
      raw: ResizeParams,
      tableSize?: ResizeSize,
      tableMinimumWidth = 0,
      tableMinimumHeight = 0,
      tableColumns?: readonly DisplayedTableColumn[],
    ) => {
      const current = store.current.current;
      if (!editableRef.current || !current || !store.canEditNode(id)) return;
      const node = current.document.nodes.find((item) => item.id === id);
      const ellipse = node?.data.kind === "shape" && node.data.shape?.type === "ellipse";
      const frame = node?.data.kind === "frame" ? node.data.frame : undefined;
      const corner =
        Boolean(sides.left) !== Boolean(sides.right) &&
        Boolean(sides.top) !== Boolean(sides.bottom);
      let edge: ReturnType<typeof tableEdgeResize>;
      if (node && tableColumns && (sides.left || sides.right) && isBoardTableCard(node.data)) {
        const { metadata, gridCapabilities } = resizeSources.current;
        const source = node.data.linkedTableId
          ? resolveChart(node, current.document.nodes.find(item => item.id === node.data.linkedTableId))
          : node;
        const resultId = source.data.resultSetId ?? "";
        edge = tableEdgeResize(
          source, raw.width, corner ? "corner" : sides.left ? "left" : "right", tableColumns,
          metadata[resultId], gridCapabilities[resultId],
        );
      }
      resizing.current = {
        boardId: current.id,
        id,
        sides,
        start: { ...raw },
        raw,
        moved: false,
        ellipse,
        proportionalCorner: corner && (node?.data.kind === "note" || node?.data.kind === "image" || node?.data.kind === "drawing"),
        lockedAspect: !!frame?.lockAspectRatio,
        canPreserveAspect: ellipse ||
          corner &&
          (node?.data.kind === "frame" ||
            node?.data.kind === "function-plot" ||
            node?.data.kind === "shape" ||
            (!!node &&
              (isBoardChartCard(node.data) || node.data.view === "custom"))),
        minimum: node?.data.kind === "drawing" ? { width: 1, height: 1 } :
          node?.data.kind === "shape" || node?.data.kind === "image" || node?.data.kind === "note" ||
          node?.data.kind === "function-plot" || frame ||
          (node && !node.slideId && isBoardChartCard(node.data))
            ? { width: 40, height: 40 }
            : undefined,
        table:
          node && isBoardTableCard(node.data)
            ? {
                manual: node.data.kind === "table" && !node.data.visualTable?.sourceResultSetId,
                edge,
                originalWidth: node.width,
                minimumWidth: edge?.minimumWidth ?? tableMinimumWidth,
                originalHeight: node.height,
                minimumHeight: tableMinimumHeight,
                originalFill: node.data.tableFillHeight,
                visibleHeight: Math.max(
                  tableMinimumHeight,
                  Math.min(raw.height, tableSize?.height ?? Infinity),
                ),
                maximum: tableResizeMaximum(tableSize),
              }
            : undefined,
        proportional: false,
      };
      // Keep the format bar mounted and tracking the card while hidden.
      if (node?.data.kind === "note" || node?.data.kind === "image" || frame || resizing.current.table) setNodeDrag("resize");
      gesture.current = current.document;
      gestureNodes.current = new Set([id]);
      gestureEdges.current.clear();
      movingIds.current = null;
      snapCancelled.current = false;
      setGuides([]);
    },
    [store.current, store.canEditNode],
  );
  const resize = useCallback(
    (id: string, raw: ResizeParams, moved: boolean, tableSize?: ResizeSize) => {
      if (!moved) setNodeDrag(drag => drag === "resize" ? null : drag);
      const active = resizing.current;
      if (
        !editableRef.current ||
        !store.canEditNode(id) ||
        !active ||
        active.id !== id ||
        active.boardId !== store.current.current?.id
      )
        return;
      active.raw = raw;
      active.moved ||= moved;
      if (active.table && tableSize)
        active.table.maximum = tableResizeMaximum(tableSize);
      // Latch the modifier for each actual movement, not mouseup: releasing
      // Shift just before the pointer must not undo the displayed proportion.
      if (moved)
        active.proportional = active.lockedAspect || (active.proportionalCorner
          ? !shiftPressed.current
          : active.canPreserveAspect && shiftPressed.current);
      // onResizeEnd precedes XYFlow's final dimensions change. Keep the raw
      // rectangle until onNodesChange consumes it, so release cannot revert it.
    },
    [store.current],
  );
  const fitTableSize = useCallback(
    (id: string, axis: "width" | "height", measured: number) => {
      const current = store.current.current;
      if (
        !editableRef.current ||
        conflictRef.current ||
        !current ||
        !store.canEditNode(id) ||
        !Number.isFinite(measured) ||
        measured <= 0
      )
        return;
      const node = current.document.nodes.find((item) => item.id === id);
      if (
        !node ||
        node.slideId !== slideRef.current ||
        !isBoardTableCard(node.data)
      )
        return;
      const sizeLimit = presentationSize(current.document.slides?.find(s => s.id === node.slideId));
      const limit = axis === "width"
        ? sizeLimit.width - node.position.x
        : sizeLimit.height - node.position.y;
      const size = Math.min(measured, TABLE_RESIZE_MAXIMUM, node.slideId ? Math.max(1, limit) : Infinity);
      const fitted = { ...node, [axis]: size };
      if (axis === "width") {
        if (size <= (node.width ?? 0)) return;
      } else {
        if (size === node.height && !node.data.tableFillHeight) return;
        fitted.data = { ...node.data };
        delete fitted.data.tableFillHeight;
      }
      change({
        ...current.document,
        nodes: current.document.nodes.map((item) => item === node ? fitted : item),
      });
      workspaceRef.current?.focus({ preventScroll: true });
    },
    [change, store.canEditNode, store.current],
  );
  const shapeGesture = useRef<{
    boardId: string;
    slideId?: string;
    node: BoardNode;
    rotation: boolean;
    direction: boolean;
    rectangle: boolean;
    sides?: ResizeSides;
  } | null>(null);
  const shapeTransformStart = useCallback(
    (id: string) => {
      const current = store.current.current;
      if (
        !editableRef.current ||
        !current ||
        gesture.current ||
        !store.canEditNode(id) ||
        conflictRef.current
      )
        return false;
      const node = current.document.nodes.find((item) => item.id === id);
      if (
        !node ||
        !(supportsDataRotation(node.data.kind) ||
          (node.data.kind === "shape" && node.data.shape)) ||
        node.slideId !== slideRef.current
      )
        return false;
      shapeGesture.current = {
        boardId: current.id,
        slideId: slideRef.current,
        node,
        rotation: false,
        direction: false,
        rectangle: false,
      };
      gesture.current = current.document;
      gestureNodes.current = new Set([id]);
      gestureEdges.current.clear();
      movingIds.current = null;
      setGuides([]);
      return true;
    },
    [store.current, store.canEditNode],
  );
  const shapeTransform = useCallback(
    (id: string, patch: ShapeTransformPatch) => {
      const active = shapeGesture.current;
      const current = store.current.current;
      if (
        !active ||
        active.node.id !== id ||
        active.boardId !== current?.id ||
        active.slideId !== slideRef.current ||
        !gesture.current ||
        !editableRef.current ||
        !store.canEditNode(id) ||
        conflictRef.current
      )
        return;
      const node = current.document.nodes.find((item) => item.id === id);
      if (!node || node.data.kind !== active.node.data.kind) return;
      const text = node.data.kind === "text";
      const next = { ...node };
      if (patch.rotation !== undefined && Number.isFinite(patch.rotation)) {
        active.rotation = true;
        const rotation = normalizeRotation(patch.rotation);
        next.data = node.data.kind === "shape"
          ? { ...node.data, shape: { ...node.data.shape!, rotation } }
          : { ...node.data, rotation };
      }
      if (
        node.data.kind === "shape" && node.data.shape?.type === "line" &&
        patch.lineDirection !== undefined
      ) {
        active.direction = true;
        next.data = {
          ...next.data,
          shape: { ...next.data.shape!, lineDirection: patch.lineDirection },
        };
      }
      if (patch.rectangle) {
        const { x, y, width, height } = patch.rectangle;
        const minimum = text ? textBlockMinimum(node.data) : 40;
        if (
          [x, y, width, height].every(Number.isFinite) &&
          Math.abs(x) <= 1_000_000 &&
          Math.abs(y) <= 1_000_000 &&
          width >= minimum &&
          height >= minimum &&
          width <= 10_000 &&
          height <= 10_000
        ) {
          active.rectangle = true;
          active.sides = patch.sides;
          next.position = { x, y };
          next.width = width;
          next.height = height;
        }
      }
      change(
        {
          ...current.document,
          nodes: current.document.nodes.map((item) =>
            item.id === id ? next : item,
          ),
        },
        false,
        { deferDraft: true },
      );
    },
    [change, store.current, store.canEditNode],
  );
  const shapeTransformEnd = useCallback(
    (id: string, cancelled: boolean) => {
      const active = shapeGesture.current;
      if (!active || active.node.id !== id) return;
      shapeGesture.current = null;
      const before = gesture.current;
      gesture.current = null;
      gestureNodes.current.clear();
      gestureEdges.current.clear();
      const current = store.current.current;
      if (
        !before ||
        active.boardId !== current?.id ||
        active.slideId !== slideRef.current ||
        !store.canEditNode(id) ||
        !editableRef.current ||
        conflictRef.current
      )
        return;
      // Both cancellation and undo restore only this gesture's fields. Preserve
      // edits to other nodes and to other properties of this same shape.
      const restored = {
        ...current.document,
        nodes: current.document.nodes.map((node) => {
          if (node.id !== id || node.data.kind !== active.node.data.kind)
            return node;
          const next = { ...node };
          if (active.rectangle) {
            next.position = active.node.position;
            next.width = active.node.width;
            next.height = active.node.height;
          }
          if (supportsDataRotation(node.data.kind) && active.rotation) {
            next.data = { ...node.data };
            if (active.node.data.rotation === undefined) delete next.data.rotation;
            else next.data.rotation = active.node.data.rotation;
          } else if (node.data.shape && (active.rotation || active.direction)) {
            const shape = { ...node.data.shape };
            if (active.rotation) {
              if (active.node.data.shape?.rotation === undefined)
                delete shape.rotation;
              else shape.rotation = active.node.data.shape.rotation;
            }
            if (active.direction) {
              if (active.node.data.shape?.lineDirection === undefined)
                delete shape.lineDirection;
              else shape.lineDirection = active.node.data.shape.lineDirection;
            }
            next.data = { ...node.data, shape };
          }
          return next;
        }),
      };
      if (cancelled) change(restored, false);
      else {
        const resized = active.rectangle && current.document.nodes.find(node => node.id === id);
        if (resized && resized.data.kind !== "image") {
          const fitted = resized.data.kind === "text"
            ? resizeTextBlock(resized, active.sides, slideSize)
            : fitShapeText(resized, active.sides, slideSize);
          if (fitted !== resized) change({
            ...current.document,
            nodes: current.document.nodes.map(node => node === resized ? fitted : node),
          }, false);
        }
        store.recordHistory(restored);
      }
      flushDraft();
      setGuides([]);
    },
    [change, flushDraft, store.current, store.canEditNode, store.recordHistory, slideSize],
  );
  const cancelDuplicateDrag = useCallback(() => {
    const active = duplicateDrag.current;
    const current = store.current.current;
    if (!active || active.cancelled || current?.id !== active.boardId) return;
    // XYFlow still owns the pointer gesture and may emit more changes after
    // Escape/blur. Keep the cancelled mapping until its final event or restart.
    active.cancelled = true;
    const copiedIds = new Set(active.ids.values());
    change(
      {
        ...current.document,
        nodes: current.document.nodes.filter((node) => !copiedIds.has(node.id)),
        edges: current.document.edges.filter(
          (edge) => !active.edgeIds.has(edge.id),
        ),
      },
      false,
    );
    selectNodes(new Set(active.sourceSelection));
    setSelected(active.sourceSelection[0] ?? null);
    gesture.current = null;
    movingIds.current = null;
    setNodeDrag(null);
  }, [change, store.current]);
  useEffect(() => {
    if (
      !board ||
      !gesture.current ||
      (!boardWork(agentLocks, board.id) &&
        ![...gestureNodes.current].some((id) => nodeWork(agentLocks, board.id, id)))
    )
      return;
    gesture.current = null;
    resizing.current = null;
    movingIds.current = null;
    temporaryDrag.current = null;
    if (groupMove.current) cancelledGroupMove.current = true;
    clearGroupMove();
    gestureNodes.current.clear();
    gestureEdges.current.clear();
    setNodeDrag(null);
    setGuides([]);
  }, [agentLocks, board?.id]);
  const processing = useRef(false);
  const mounted = useRef(true);
  // XYFlow emits position changes before its drag callbacks. Capture modifiers
  // before those changes, including mouseup, to keep the final snap consistent.
  useEffect(() => {
    if (!active) return;
    const modifier = (event: MouseEvent | PointerEvent | KeyboardEvent) => {
      if ("clientX" in event)
        pointer.current = { x: event.clientX, y: event.clientY };
      // XYFlow may skip drag stop if the dragged node disappears.
      if (event.type === "mouseup" || event.type === "pointerup") setNodeDrag(null);
      altPressed.current = event.altKey;
      shiftPressed.current = event.shiftKey;
      if (event.altKey) setGuides([]);
    };
    const cancel = () => {
      finishMarquee();
      const state = flowStore.getState();
      if (!presentation && state.connection.inProgress) state.cancelConnection();
      altPressed.current = false;
      shiftPressed.current = false;
      snapCancelled.current = true;
      temporaryDrag.current = null;
      if (groupMove.current) {
        // D3 can still send motion and mouseup after Escape or focus loss.
        cancelledGroupMove.current = true;
        movingIds.current = null;
        gesture.current = null;
      }
      clearGroupMove();
      setNodeDrag(null);
      cancelDuplicateDrag();
      if (transferDrag.current) {
        transferDrag.current.cancelled = true;
        restoreDragViewport(transferDrag.current.viewport);
        setPreviewNodes(null);
      }
      flushDraft();
      setGuides([]);
    };
    const keyDown = (event: KeyboardEvent) => {
      modifier(event);
      if (event.key !== "Escape") return;
      if (!presentation && flowStore.getState().connection.inProgress) {
        event.preventDefault();
        event.stopPropagation();
      }
      cancel();
    };
    window.addEventListener("mousedown", modifier, true);
    window.addEventListener("mousemove", modifier, true);
    window.addEventListener("mouseup", modifier, true);
    window.addEventListener("pointermove", modifier, true);
    window.addEventListener("pointerup", modifier, true);
    window.addEventListener("keydown", keyDown, true);
    window.addEventListener("keyup", modifier, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("mousedown", modifier, true);
      window.removeEventListener("mousemove", modifier, true);
      window.removeEventListener("mouseup", modifier, true);
      window.removeEventListener("pointermove", modifier, true);
      window.removeEventListener("pointerup", modifier, true);
      window.removeEventListener("keydown", keyDown, true);
      window.removeEventListener("keyup", modifier, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("blur", cancel);
    };
  }, [active, cancelDuplicateDrag, finishMarquee, flowStore, flushDraft, presentation, restoreDragViewport]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      searchNavigation.current?.controller.abort();
      searchNavigation.current?.dispose();
    };
  }, []);
  const lastFittedSlide = useRef<ReturnType<
    typeof fitPresentationSlide
  > | null>(null);
  const fitSlide = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !canvas.clientWidth || !canvas.clientHeight) return;
    const fitted = fitPresentationSlide(canvas.clientWidth, canvas.clientHeight, slideSideGutter, slideSize);
    lastFittedSlide.current = fitted;
    return flow.setViewport(fitted);
  }, [flow, slideSize]);
  const lastSlideLayout = useRef<{ id: string; width: number; height: number } | null>(null);
  const previousCamera = useRef<string | null>(null);
  const rememberedSelections = useRef(
    new Map<
      string,
      { ids: ReadonlySet<string>; primary: string | null; edge: string | null }
    >(),
  );
  useEffect(() => {
    if (presentation && previousCamera.current)
      rememberedSelections.current.set(previousCamera.current, {
        ids: selectionRef.current,
        primary: selected,
        edge: selectedEdge,
      });
    previousCamera.current = cameraId ?? null;
    cancelledGroupMove.current = false;
    const remembered = cameraId
      ? rememberedSelections.current.get(cameraId)
      : undefined;
    setSelected(remembered?.primary ?? null);
    selectNodes(remembered?.ids ?? new Set());
    setSelectedEdge(remembered?.edge ?? null);
    setGuides([]);
    gesture.current = null;
    resizing.current = null;
    movingIds.current = null;
    temporaryDrag.current = null;
    clearGroupMove();
    duplicateDrag.current = null;
    transferDrag.current = null;
    setPreviewNodes(null);
    setNodeDrag(null);
    snapCancelled.current = false;
    setInspecting(false);
    setEditingEdge(null);
    if (initialViewport) void flow.setViewport(initialViewport);
    else if (board && !presentation) {
      const canvas = canvasRef.current;
      if (!canvas) return;
      let fitted = false;
      let observer: ResizeObserver | undefined;
      const fitWhenVisible = () => {
        if (fitted || !canvas.clientWidth || !canvas.clientHeight) return;
        fitted = true;
        observer?.disconnect();
        fitBoard();
      };
      const frame = requestAnimationFrame(() => {
        fitWhenVisible();
        if (!fitted && typeof ResizeObserver !== "undefined") {
          observer = new ResizeObserver(fitWhenVisible);
          observer.observe(canvas);
        }
      });
      return () => {
        cancelAnimationFrame(frame);
        observer?.disconnect();
      };
    }
  }, [workspaceId, cameraId]);
  useEffect(() => {
    if (!presentation || !slideId) return;
    lastFittedSlide.current = null;
    const previousLayout = lastSlideLayout.current;
    const resized = previousLayout && previousLayout.id === cameraId &&
      (slideSize.width !== previousLayout.width || slideSize.height !== previousLayout.height);
    lastSlideLayout.current = cameraId ? { id: cameraId, ...slideSize } : null;
    let firstMeasurement = true;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const fitWhenVisible = () => {
      if (!canvas.clientWidth || !canvas.clientHeight) return;
      const current = flow.getViewport();
      const previous = lastFittedSlide.current;
      let fit = false;
      if (firstMeasurement) {
        firstMeasurement = false;
        if (resized || !initialViewport) fit = true;
        else {
          // A wider thumbnail strip can clip a saved width fit. Only refit
          // views that still match the side gutter and vertical centering.
          const { x, y, zoom } = initialViewport;
          const centeredY = (canvas.clientHeight - slideSize.height * zoom) / 2;
          fit = Math.abs(x - slideSideGutter) <= 0.01 && Math.abs(y - centeredY) <= 2;
        }
      } else if (previous) {
        fit = Math.abs(previous.x - current.x) <= 1 &&
          Math.abs(previous.y - current.y) <= 1 &&
          Math.abs(previous.zoom - current.zoom) <= 0.001;
      }
      if (fit) {
        fitSlide();
      } else {
        const next = constrainSlideViewport(current, canvas.clientWidth, canvas.clientHeight, slideSize);
        if (Math.abs(next.x - current.x) > 0.5 || Math.abs(next.y - current.y) > 0.5)
          void flow.setViewport(next);
      }
    };
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(fitWhenVisible);
    observer?.observe(canvas);
    const frame = requestAnimationFrame(fitWhenVisible);
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [cameraId, fitSlide]);
  useEffect(() => {
    const available = new Set(visibleContent?.nodes.map((node) => node.id));
    const ids = groupSelectionIds(visibleContent?.nodes ?? [], new Set(
      [...selectionRef.current].filter((id) => available.has(id)),
    ));
    if (ids.size !== selectionRef.current.size || [...ids].some(id => !selectionRef.current.has(id))) {
      selectNodes(ids);
      setSelected((primary) =>
        primary && ids.has(primary) ? primary : ([...ids].at(-1) ?? null),
      );
    }
    const edge = selectedEdgeRef.current;
    if (edge && !visibleContent?.edges.some((item) => item.id === edge.id))
      setSelectedEdge(null);
  }, [visibleContent]);
  useEffect(() => {
    if (!searchReveal) return;
    const {
      target,
      signal,
      selectionSequence,
      slideId: requestedSlide,
      acknowledge,
    } = searchReveal;
    let frame = 0;
    let applying = false;
    let disposed = false;
    const finish = (error?: Error) => {
      if (disposed) return;
      setSearchReveal((current) => (current === searchReveal ? null : current));
      searchReveal.dispose();
      acknowledge?.(error);
    };
    const blocked = () => Array.from(document.querySelectorAll(
      'dialog[open],[role="dialog"]:not([data-state="closed"]),[role="alertdialog"]:not([data-state="closed"])',
    )).some((dialog) => !dialog.closest("[hidden],[inert]"));
    const reveal = () => {
      frame = 0;
      if (applying) return;
      if (
        signal.aborted ||
        store.current.current?.id !== target.id ||
        store.selectionSequence() !== selectionSequence
      ) {
        finish(new Error("Переход к объекту отменён."));
        return;
      }
      if (acknowledge && blocked()) {
        finish(new Error("Закройте диалог, чтобы показать объект."));
        return;
      }
      // The opening dialog must relinquish focus before the canvas takes it.
      // Camera/slide restoration runs above this effect, then the next frame
      // applies the search destination after the formerly hidden panel is sized.
      if (
        board?.id !== target.id ||
        requestedSlide !== slideId ||
        !visibleCanvasBounds() ||
        document.querySelector(
          '[role="dialog"][aria-modal="true"][data-state="open"]',
        )
      )
        return;
      applying = true;
      setInspecting(false);
      setEditingEdge(null);
      const current = store.current.current;
      const node = target.nodeId
        ? current.document.nodes.find((item) => item.id === target.nodeId)
        : undefined;
      const edge = target.edgeId
        ? current.document.edges.find((item) => item.id === target.edgeId)
        : undefined;
      const object = node ?? edge;
      if (acknowledge && ((target.nodeId && !node) || (target.edgeId && !edge) ||
          (presentation && object && object.slideId !== requestedSlide))) {
        finish(new Error("Выбранный объект изменился или больше не доступен."));
        return;
      }
      setSelected(node?.id ?? null);
      selectNodes(new Set(node ? [node.id] : []));
      setSelectedEdge(edge?.id ?? null);
      let camera: Promise<boolean> | undefined;
      if (node && (acknowledge || windowed)) {
        // fitView queues a move until React Flow measures its nodes. An exact
        // request can be cancelled in the meantime, so move the camera directly.
        const bounds = canvasRef.current!.getBoundingClientRect();
        const { x, y, right, bottom } = getNodeVisualBounds(withTableSize(node, tables));
        const viewport = getViewportForBounds(
          { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) },
          bounds.width, bounds.height, presentation ? 0.01 : 0.15, 1, boardFitOptions.padding,
        );
        camera = flow.setViewport(viewport);
      } else if (node) {
        void flow.fitView({
          ...boardFitOptions,
          nodes: [{ id: node.id }],
          maxZoom: 1,
          duration: 0,
        });
      } else if (edge) {
        const converted = toBoardFlow(current.document, new Set());
        const renderedEdge = converted.edges.find(
          (item) => item.edge.id === edge.id,
        );
        const endpoints = converted.nodes.filter(
          (item) =>
            item.id === renderedEdge?.source ||
            item.id === renderedEdge?.target,
        );
        const points = endpoints.flatMap((item) => [
          item.position,
          {
            x: item.position.x + (item.width ?? 1),
            y: item.position.y + (item.height ?? 1),
          },
        ]);
        if (edge.bend && edge.appearance?.path !== "straight") {
          const geometry = documentEdgeGeometry(edge, current.document.nodes);
          if (geometry) points.push(edgeBendPoint(geometry, edge.appearance, edge.bend));
        }
        if (points.length) {
          const left = Math.min(...points.map((point) => point.x));
          const top = Math.min(...points.map((point) => point.y));
          camera = flow.fitBounds(
            {
              x: left,
              y: top,
              width: Math.max(
                1,
                Math.max(...points.map((point) => point.x)) - left,
              ),
              height: Math.max(
                1,
                Math.max(...points.map((point) => point.y)) - top,
              ),
            },
            { padding: 0.2, duration: 0 },
          );
        }
      } else if (requestedSlide) camera = fitSlide();
      if (acknowledge) {
        void Promise.resolve(camera).then((applied) => {
          if (disposed) return;
          if (!applied || signal.aborted || blocked() || !visibleCanvasBounds() ||
              store.current.current?.id !== target.id || store.selectionSequence() !== selectionSequence ||
              slideRef.current !== requestedSlide || (target.nodeId && !selectionRef.current.has(target.nodeId)) ||
              (target.edgeId && selectedEdgeRef.current?.id !== target.edgeId)) {
            finish(new Error("Не удалось показать выбранный объект."));
            return;
          }
          workspaceRef.current?.focus({ preventScroll: true });
          finish();
        }, (error) => finish(error instanceof Error ? error : new Error("Не удалось переместить камеру.")));
        return;
      }
      if (!signal.aborted) workspaceRef.current?.focus({ preventScroll: true });
      finish();
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(reveal);
    };
    const resize =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(schedule);
    if (canvasRef.current) resize?.observe(canvasRef.current);
    const dialogs = new MutationObserver(schedule);
    dialogs.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["inert", "hidden", "data-state"],
    });
    signal.addEventListener("abort", schedule, { once: true });
    schedule();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      resize?.disconnect();
      dialogs.disconnect();
      signal.removeEventListener("abort", schedule);
    };
  }, [searchReveal, cameraId, board?.id, slideId]);
  const startShow = async (trigger: HTMLElement, presenter = false) => {
    const target = store.current.current;
    const id = slideRef.current;
    if (
      !target ||
      !id ||
      showPending.current ||
      !target.document.slides?.some((item) => !item.skipped)
    )
      return;
    const presenterWindow = presenter ? openPresentationPresenter() : null;
    if (presenter && !presenterWindow) {
      notify("Разрешите всплывающие окна для режима ведущего.", "error");
      return;
    }
    showPending.current = true;
    setStartingShow(true);
    const fullscreenRequest = requestPresentationFullscreen();
    try {
      await store.flush();
      const current = store.current.current;
      if (
        current?.id !== target.id ||
        !current.document.slides?.some((slide) => slide.id === id)
      )
        throw new Error("Слайд изменился перед показом. Выберите его снова.");
      setShow({
        boardId: target.id,
        slideId: id,
        trigger,
        fullscreenRequest,
        presenterWindow: presenterWindow ?? undefined,
      });
    } catch (error) {
      presenterWindow?.close();
      void exitPresentationFullscreen(fullscreenRequest);
      notify((error as Error).message, "error");
    } finally {
      showPending.current = false;
      setStartingShow(false);
    }
  };
  const exportDeck = async (format: "html" | "pdf" | "png") => {
    const current = store.current.current;
    const id = slideRef.current;
    if (!current || !id || exporting) return;
    const printWindow =
      format === "pdf"
        ? window.open("", "_blank", "popup,width=1000,height=700")
        : null;
    if (format === "pdf" && !printWindow) {
      notify("Разрешите всплывающие окна для печати в PDF.", "error");
      return;
    }
    setExporting(true);
    try {
      // PPTX is paused. Restore "pptx" in the format union and export menu together.
      // if (format === "pptx") {
      //   const { exportPresentationPowerPoint } = await import("./presentation-powerpoint");
      //   await exportPresentationPowerPoint(current);
      //   return;
      // }
      const { exportRenderedPresentation } =
        await import("./presentation-export");
      await exportRenderedPresentation(
        { ...current, document: resolveBoardDocumentColors(current.document, roleColors) },
        id,
        format,
        printWindow ?? undefined,
      );
    } catch (error) {
      printWindow?.close();
      notify((error as Error).message, "error");
    } finally {
      setExporting(false);
    }
  };
  const slideMutation = (
    transform: (document: BoardDocument) => {
      document: BoardDocument;
      selection?: string;
    },
  ) => {
    const current = store.current.current;
    if (!current || !editable || store.conflict) return;
    try {
      const result = transform(current.document);
      change(result.document);
      const accepted = store.current.current?.document;
      if (
        result.selection &&
        accepted !== current.document &&
        accepted?.slides?.some((slide) => slide.id === result.selection)
      )
        selectSlide(result.selection);
    } catch (error) {
      notify((error as Error).message, "error");
    }
  };
  const updateSlide = (
    id: string,
    patch: Partial<
      Pick<
        PresentationSlide,
        | "title"
        | "background"
        | "backgroundGradient"
        | "width"
        | "height"
        | "lockAspectRatio"
        | "grid"
        | "speakerNotes"
        | "skipped"
      >
    >,
  ) =>
    slideMutation((document) => ({
      document: {
        ...document,
        slides: document.slides?.map((slide) =>
          slide.id === id ? { ...slide, ...patch } : slide,
        ),
      },
    }));
  const reorderSlide = (from: string, to: string) =>
    slideMutation((document) => {
      const slides = [...(document.slides ?? [])];
      const a = slides.findIndex((slide) => slide.id === from);
      const b = slides.findIndex((slide) => slide.id === to);
      if (a < 0 || b < 0 || a === b) return { document };
      const [slide] = slides.splice(a, 1);
      slides.splice(b, 0, slide);
      return { document: { ...document, slides } };
    });
  const pendingGrid = useRef<ReturnType<typeof loadDefaultPresentationGrid> | null>(null);
  const createSlide = async (sourceId?: string) => {
    if (sourceId) {
      slideMutation(document => {
        const result = duplicatePresentationSlide(document, sourceId);
        return { document: result.document, selection: result.slide.id };
      });
      return;
    }
    const target = store.current.current?.id;
    const sequence = store.selectionSequence();
    if (!target || !editable || conflictRef.current) return;
    try {
      // Concurrent insertions share the read, then each transforms the latest document.
      const grid = await (pendingGrid.current ??= loadDefaultPresentationGrid()
        .finally(() => { pendingGrid.current = null; }));
      if (!mounted.current || store.current.current?.id !== target ||
          store.selectionSequence() !== sequence || conflictRef.current) return;
      slideMutation(document => {
        const result = addPresentationSlide(document, grid, slideRef.current);
        return { document: result.document, selection: result.slide.id };
      });
    } catch (error) {
      if (mounted.current && store.current.current?.id === target) notify((error as Error).message, "error");
    }
  };
  const deleteSlide = (id: string) =>
    slideMutation((document) => {
      const index =
        document.slides?.findIndex((slide) => slide.id === id) ?? -1;
      if (index < 0 || !document.slides || document.slides.length <= 1) return { document };
      const current = store.current.current;
      if (!current || slideDeletionWork(agentLocks, current.id, id, document)) {
        throw new Error("Слайд сейчас недоступен для удаления.");
      }
      const result = removePresentationSlide(document, id);
      const slides = result.slides!;
      return {
        document: result,
        selection:
          slideRef.current === id
            ? slides[Math.min(index, slides.length - 1)].id
            : undefined,
      };
    });
  const canvasBounds = () => canvasRef.current?.getBoundingClientRect();
  const visibleCanvasBounds = () => {
    if (workspaceRef.current?.closest("[hidden], [inert]")) return undefined;
    const bounds = canvasBounds();
    return bounds && bounds.width > 0 && bounds.height > 0 ? bounds : undefined;
  };
  const canvasCenter = () => {
    const bounds = canvasBounds();
    return bounds
      ? flow.screenToFlowPosition({
          x: bounds.left + bounds.width / 2,
          y: bounds.top + bounds.height / 2,
        })
      : { x: 0, y: 0 };
  };
  const insertionSlide = (
    document: BoardDocument,
    destination: CanvasDestination | null,
  ) => {
    if (!presentation) return undefined;
    const id = destination ? destination.slideId : document.slides?.[0]?.id;
    if (!id || !document.slides?.some((slide) => slide.id === id))
      throw new Error("Слайд для вставки удалён.");
    return id;
  };
  const selectInserted = (
    ids: ReadonlySet<string>,
    destination: CanvasDestination | null,
    boardId: string,
  ) => {
    if (
      store.current.current?.id !== boardId ||
      (destination && destination.slideId !== slideRef.current)
    )
      return;
    const primary = [...ids][0] ?? null;
    const targetCamera = destination?.slideId
      ? `${boardId}:${destination.slideId}`
      : boardId;
    if (presentation && targetCamera !== previousCamera.current) {
      rememberedSelections.current.set(targetCamera, {
        ids,
        primary,
        edge: null,
      });
      return;
    }
    selectNodes(ids);
    setSelected(primary);
    setSelectedEdge(null);
    setInspecting(false);
  };
  const insertNotebookOutput = async (
    output: DroppedOutput,
    point: CanvasPoint,
  ) => {
    if (!store.ready) throw new Error("Дождитесь загрузки доски.");
    if (conflictRef.current)
      throw new Error("Сначала разрешите конфликт версий.");
    const destination = registryHandle.current!.destination();
    const sequence = store.selectionSequence();
    const nodes = await saveDroppedOutput(output, point);
    if (!mounted.current) return;
    if (
      !editableRef.current ||
      (!destination && sequence !== store.selectionSequence())
    )
      throw new Error(
        "Доска изменилась во время переноса. Перетащите вывод ещё раз.",
      );
    const updated = await store.applyTo(
      destination?.boardId ?? null,
      (target) => {
        const document = {
          ...target.document,
          nodes: [...target.document.nodes, ...nodes],
        };
        validateCanvasInsertion(document);
        return document;
      },
    );
    if (mounted.current)
      selectInserted(updated.ids, destination, updated.boardId);
  };
  const insertCanvasResult = async (
    result: ResultSet,
    destination: CanvasDestination | null,
    position?: { x: number; y: number },
    actionId?: string,
  ) => {
    if (!editable || (destination && destination.kind !== kind))
      throw new Error("Выбранная панель недоступна для записи.");
    const center = canvasCenter();
    const updated = await store.applyTo(
      destination?.boardId ?? null,
      (target) => {
        const id = insertionSlide(target.document, destination);
        const targetSlide = target.document.slides?.find(s => s.id === id);
        const targetSize = presentationSize(targetSlide);
        const centerPoint = id
          ? {
              x: (targetSize.width - DEFAULT_RESULT_SIZE.width) / 2,
              y: (targetSize.height - DEFAULT_RESULT_SIZE.height) / 2,
            }
          : destination
            ? center
            : { x: 80, y: 80 };
        const node = createResultNode(result, position ?? centerPoint);
        node.slideId = id;
        const document = {
          ...target.document,
          nodes: [
            ...target.document.nodes,
            ...placePresentationNodes([node], targetSlide?.grid, targetSize),
          ],
        };
        validateCanvasInsertion(document);
        return document;
      },
      actionId,
    );
    setMetadata((values) => ({ ...values, [result.id]: result }));
    selectInserted(updated.ids, destination, updated.boardId);
  };
  const insertCanvasFragment = async (
    fragment: BoardFragment,
    destination: CanvasDestination | null,
    position?: { x: number; y: number },
    actionId?: string,
  ) => {
    if (!editable || (destination && destination.kind !== kind))
      throw new Error("Выбранная панель недоступна для записи.");
    if (fragment.workspaceId !== workspaceId)
      throw new Error("Нельзя вставить блоки из другого проекта.");
    const center = presentation
      ? { x: slideSize.width / 2, y: slideSize.height / 2 }
      : canvasCenter();
    const originalSlide = slideRef.current;
    const selectionSequence = store.selectionSequence();
    const selectionUnchanged = () =>
      store.selectionSequence() === selectionSequence &&
      slideRef.current === originalSlide;
    const updated = await store.applyTo(
      destination?.boardId ?? null,
      (target) => {
        const pasted = pasteBoardFragment(
          fragment,
          target,
          position ?? center,
          0,
          {
            slideId: insertionSlide(target.document, destination),
            placement: position ? "pointer" : "center",
          },
        );
        return pasted.document;
      },
      actionId,
    );
    if (
      presentation &&
      destination?.slideId &&
      !position &&
      selectionUnchanged()
    ) {
      let expectedSequence = selectionSequence;
      if (store.current.current?.id !== updated.boardId) {
        try {
          await store.flush();
          if (selectionUnchanged()) {
            const opening = store.select(updated.boardId);
            expectedSequence = store.selectionSequence();
            await opening;
          }
        } catch (error) {
          notify((error as Error).message, "info");
        }
      }
      if (
        store.current.current?.id === updated.boardId &&
        store.selectionSequence() === expectedSequence &&
        store.current.current.document.slides?.some(
          (item) => item.id === destination.slideId,
        )
      ) {
        selectSlide(destination.slideId);
        store.recordInsertion(updated);
      }
    }
    selectInserted(updated.ids, destination, updated.boardId);
  };
  const registryHandle = useRef<CanvasHandle | null>(null);
  const openSearchResult = async (
    requested: CanvasSearchTarget,
    options: { signal?: AbortSignal; exact?: boolean } = {},
  ) => {
    searchNavigation.current?.controller.abort();
    searchNavigation.current?.dispose();
    const controller = new AbortController();
    const signal = options.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    const deadline = options.exact ? setTimeout(() => {
      controller.abort(new Error("Не удалось показать объект в отведённое время."));
    }, 8000) : undefined;
    const cancelOnInteraction = (event: Event) => {
      const element = event.target instanceof Element ? event.target : null;
      if (!element?.closest('[role="dialog"]')) controller.abort();
    };
    const dispose = () => {
      clearTimeout(deadline);
      window.removeEventListener("pointerdown", cancelOnInteraction, true);
      window.removeEventListener("keydown", cancelOnInteraction, true);
      if (searchNavigation.current?.controller === controller)
        searchNavigation.current = null;
    };
    searchNavigation.current = { controller, dispose };
    window.addEventListener("pointerdown", cancelOnInteraction, true);
    window.addEventListener("keydown", cancelOnInteraction, true);
    const initialSequence = store.selectionSequence();
    const check = (sequence: number) => {
      signal.throwIfAborted();
      if (!mounted.current || store.selectionSequence() !== sequence)
        throw new DOMException("Переход отменён", "AbortError");
    };
    try {
      check(initialSequence);
      if (
        requested.kind !== kind ||
        (documentId && requested.id !== documentId)
      )
        throw new Error("Документ принадлежит другой панели.");
      const open = store.current.current;
      const saved = options.exact && open?.id === requested.id ? open : await api<Board>(
        `/api/boards/${encodeURIComponent(requested.id)}`,
        { signal },
      );
      check(initialSequence);
      if ((saved.document.kind ?? "board") !== kind)
        throw new Error("Документ принадлежит другой панели.");
      let expectedSequence = initialSequence;
      if (store.current.current?.id !== requested.id) {
        await store.flush();
        check(initialSequence);
        const loading = store.select(requested.id, { signal });
        expectedSequence = store.selectionSequence();
        await loading;
        check(expectedSequence);
      } else {
        // Apply the fresh saved revision through the same merge used by SSE;
        // do not replace an open draft or reset its history by reselecting it.
        if (saved !== open) store.receive(saved);
      }
      const current = store.current.current;
      if (!current || current.id !== requested.id)
        throw new Error(
          "Не удалось открыть найденный документ. Попробуйте снова.",
        );
      const node = requested.nodeId
        ? current.document.nodes.find((item) => item.id === requested.nodeId)
        : undefined;
      const edge = requested.edgeId
        ? current.document.edges.find((item) => item.id === requested.edgeId)
        : undefined;
      const requestedSlide =
        node?.slideId ?? edge?.slideId ?? requested.slideId;
      const destinationSlide = current.document.slides?.find(
        (item) => item.id === requestedSlide,
      )?.id;
      const savedText = readCanvasSearchText(saved, requested);
      const currentText = readCanvasSearchText(current, requested);
      const missing =
        (requested.nodeId && !node) ||
        (requested.edgeId && !edge) ||
        (requestedSlide && !destinationSlide) ||
        (requested.match &&
          (savedText === undefined ||
            !resolveSearchMatch(savedText, requested.match) ||
            currentText === undefined ||
            !resolveSearchMatch(currentText, requested.match)));
      if (options.exact && (missing || (requested.slideId && requested.slideId !== requestedSlide)))
        throw new Error("Выбранный объект больше не доступен на этой доске или слайде.");
      const target = missing
        ? { kind: requested.kind, id: requested.id, revision: current.revision }
        : requested;
      if (missing)
        notify(
          "Документ изменился: найденное совпадение больше недоступно. Открыт сам документ.",
          "info",
        );
      const fallbackSlide =
        current.document.slides?.find((item) => item.id === slideRef.current)
          ?.id ?? current.document.slides?.[0]?.id;
      const targetSlide = missing
        ? fallbackSlide
        : (destinationSlide ?? fallbackSlide);
      if (targetSlide) selectSlide(targetSlide);
      check(expectedSequence);
      const request = {
        target,
        signal,
        selectionSequence: expectedSequence,
        slideId: targetSlide,
        dispose,
      };
      if (options.exact) {
        await new Promise<void>((resolve, reject) => {
          const abort = () => reject(signal.reason);
          signal.addEventListener("abort", abort, { once: true });
          setSearchReveal({ ...request, acknowledge(error) {
            signal.removeEventListener("abort", abort);
            if (error) reject(error);
            else resolve();
          } });
        });
      } else setSearchReveal(request);
    } catch (error) {
      dispose();
      throw error;
    }
  };
  const tabSaveState = store.conflict ? "conflict" : store.saving ? "saving" : store.hasChanges ? "dirty" : "clean";
  registryHandle.current = {
    currentDocument: () => store.current.current?.document,
    tabSaveState: () => store.isMissing() ? "recovery" : tabSaveState,
    requestRecoveryClose: (trigger) => {
      if (store.isMissing()) openDialog("copy", trigger);
    },
    save: store.save,
    flush: store.flush,
    openSearchResult,
    acceptsToolPoint: (point) => {
      const target = document.elementFromPoint?.(point.x, point.y);
      return (
        !target ||
        (!!canvasRef.current?.contains(target) &&
          !target.closest(
            ".board-tools-dock,.board-inspector,.canvas-format-bar,.react-flow__controls,.react-flow__minimap,[role=dialog],[role=menu]",
          ))
      );
    },
    toolAppearance: () => ({
      zoom: flow.getZoom(),
      presentation,
      background: slide?.background ?? canvasBackground ?? boardSurface(theme),
    }),
    previewTool: (drag) => previewTool(drag),
    createTool: (...args) => insertTool(...args),
    destination: () => {
      const current = store.current.current;
      return current && !store.isMissing()
        ? { kind, boardId: current.id, slideId: slideRef.current }
        : null;
    },
    ready: () => store.ready,
    loading: () => store.loading,
    visible: () => !!visibleCanvasBounds(),
    insertResult: (result, destination, actionId) =>
      insertCanvasResult(result, destination, undefined, actionId),
    insertFragment: insertCanvasFragment,
    presentationSlides: () => store.current.current?.document.slides,
    thumbnailSlideAt: ({ x, y }) => {
      const item = document.elementFromPoint?.(x, y)
        ?.closest<HTMLElement>(".presentation-slide-item[data-slide-id]");
      if (!item || !workspaceRef.current?.contains(item)) return;
      const id = item.dataset.slideId;
      return store.current.current?.document.slides?.find(slide => slide.id === id)?.id;
    },
    containsPoint: ({ x, y }) => {
      const bounds = visibleCanvasBounds();
      const strip = document.elementFromPoint?.(x, y)?.closest(".presentation-slide-switcher[data-compact]");
      if (strip && workspaceRef.current?.contains(strip)) return false;
      return (
        !!bounds &&
        x >= bounds.left &&
        x <= bounds.right &&
        y >= bounds.top &&
        y <= bounds.bottom
      );
    },
    screenToCanvas: (point) => flow.screenToFlowPosition(point),
  };
  useEffect(
    () =>
      registry?.register(
        kind,
        {
          currentDocument: () => registryHandle.current!.currentDocument!(),
          tabSaveState: () => registryHandle.current!.tabSaveState!(),
          requestRecoveryClose: (trigger) =>
            registryHandle.current!.requestRecoveryClose?.(trigger),
          save: () => registryHandle.current!.save!(),
          flush: () => registryHandle.current!.flush!(),
          openSearchResult: (...args) =>
            registryHandle.current!.openSearchResult!(...args),
          acceptsToolPoint: (point) =>
            registryHandle.current!.acceptsToolPoint!(point),
          toolAppearance: () => registryHandle.current!.toolAppearance!(),
          previewTool: (drag) => registryHandle.current!.previewTool!(drag),
          createTool: (...args) => registryHandle.current!.createTool!(...args),
          destination: () => registryHandle.current!.destination(),
          ready: () => registryHandle.current!.ready!(),
          loading: () => registryHandle.current!.loading!(),
          active: () => activeRef.current,
          visible: () => registryHandle.current!.visible!(),
          insertResult: (...args) =>
            registryHandle.current!.insertResult(...args),
          insertFragment: (...args) =>
            registryHandle.current!.insertFragment(...args),
          containsPoint: (point) =>
            registryHandle.current!.containsPoint(point),
          presentationSlides: () => registryHandle.current!.presentationSlides?.(),
          thumbnailSlideAt: (point) =>
            registryHandle.current!.thumbnailSlideAt?.(point),
          screenToCanvas: (point) =>
            registryHandle.current!.screenToCanvas(point),
        },
        documentId,
      ),
    [registry, kind, documentId],
  );
  useEffect(() => {
    registry?.changed();
  }, [registry, store.ready, store.loading, active, board?.id, tabSaveState, store.missing]);
  const addResult = useCallback(
    async (result: ResultSet, position?: { x: number; y: number }) => {
      if (!editable) return;
      if (presentation) {
        await insertCanvasResult(
          result,
          registryHandle.current!.destination(),
          position,
        );
        return;
      }
      const existing = store.current.current;
      if (!existing) {
        const document = emptyDocument();
        document.nodes.push(createResultNode(result));
        openCreated(await store.create("Новая доска", document));
        return;
      }
      validateCanvasCapacity(existing.document, 1);
      const point =
        position ??
        flow.screenToFlowPosition({
          x: window.innerWidth * 0.68,
          y: window.innerHeight * 0.35,
        });
      const node = createResultNode(result, point);
      change({
        ...existing.document,
        nodes: [...existing.document.nodes, node],
      });
      setMetadata((values) => ({ ...values, [result.id]: result }));
      setSelected(node.id);
      selectNodes(new Set([node.id]));
    },
    [editable, change, flow, store.create, presentation, insertCanvasResult],
  );
  useEffect(() => {
    if (!incomingResult || store.loading || processing.current) return;
    if (!editable) {
      onIncomingConsumed?.();
      notify("У наблюдателя нет прав на изменение доски.", "info");
      return;
    }
    processing.current = true;
    void addResult(incomingResult)
      .catch((e) => notify(e.message, "error"))
      .finally(() => {
        processing.current = false;
        onIncomingConsumed?.();
      });
  }, [incomingResult, store.loading, editable]);
  const update = useCallback(
    (id: string, patch: BoardArtifactEdit) => {
      const current = store.current.current;
      if (current && store.canEditNode(id))
        change({
          ...current.document,
          nodes: current.document.nodes.map((n) =>
            n.id === id
              ? compactChart(fitTextBlock({ ...n, data: { ...n.data, ...patch } }, { slideSize }))
              : n,
          ),
        }, true, { editedTextId: "text" in patch || "textRuns" in patch || "textStyle" in patch || "shape" in patch ? id : undefined });
    },
    [change, slideSize],
  );
  const convertNotebookTable = useCallback(
    (id: string) => {
      const current = store.current.current;
      if (
        !current ||
        !editableRef.current ||
        conflictRef.current ||
        !store.canEditNode(id)
      )
        return;
      try {
        const document = {
          ...current.document,
          nodes: current.document.nodes.map((node) =>
            node.id === id ? convertLegacyNotebookTable(node) : node,
          ),
        };
        validateCanvasInsertion(document);
        change(document);
      } catch (error) {
        notify((error as Error).message, "error");
      }
    },
    [store.current, store.canEditNode, change, notify],
  );
  const duplicate = useCallback(
    (id: string) => {
      const current = store.current.current;
      const slideId = slideRef.current;
      if (
        !current ||
        (current.document.kind === "presentation" && !slideId) ||
        !editableRef.current ||
        conflictRef.current ||
        !store.canEditNode(id)
      )
        return;
      try {
        const fragment = createBoardFragment(
          current,
          workspaceId,
          new Set([id]),
          slideId,
        );
        if (!fragment) return;
        const pasted = pasteBoardFragment(
          fragment,
          current,
          { x: 0, y: 0 },
          0,
          { slideId },
        );
        change(pasted.document);
        selectNodes(pasted.ids);
        setSelected([...pasted.ids][0] ?? null);
        setSelectedEdge(null);
      } catch (error) {
        notify((error as Error).message, "error");
      }
    },
    [store.current, store.canEditNode, workspaceId, change, notify],
  );
  type FamilyRemoval = { boardId: string; ids: Set<string>; charts: string[] };
  const { start: scheduleFamily, find: pendingFamily } =
    useTimedDelete<FamilyRemoval>(board?.id, removeFamily);
  const askFamilyRemoval = useCallback(
    (current: NonNullable<typeof store.current.current>, ids: Set<string>) => {
      if (!ids.size) return false;
      const charts = dependents(current.document.nodes, ids).map(n => n.id);
      if (!charts.length) return false;
      const target = current.document.nodes.find(node => ids.has(node.id));
      const key = ids.size === 1 ? target!.id : JSON.stringify([...ids].sort());
      const label = ids.size === 1 ? target?.data.title || "Исходная таблица" : "Блоков · " + ids.size;
      scheduleFamily(key, label, { boardId: current.id, ids, charts },
        "Удалить и связанные графики (" + charts.length + ")");
      return true;
    },
    [scheduleFamily],
  );
  function removeFamily({ boardId, ids, charts }: FamilyRemoval, includeCharts: boolean) {
    const current = store.current.current;
    if (!current || current.id !== boardId) return;
    const keep = !includeCharts;
    const links = dependents(current.document.nodes, ids);
    const removed = new Set(keep ? ids : [...ids, ...charts]);
    if (
      !editableRef.current || conflictRef.current ||
      links.length !== charts.length ||
      links.some((n) => !charts.includes(n.id)) ||
      [...removed].some((id) => !store.canRemoveNode(id))
    ) {
      notify(
        "Состав или доступность блоков изменились. Повторите удаление.",
        "error",
      );
      return;
    }
    let document = current.document;
    const owners = new Set(links.map((n) => n.data.linkedTableId));
    const sources = current.document.nodes.filter((n) => owners.has(n.id));
    for (const id of removed) document = removeNode(document, id);
    if (keep)
      document = {
        ...document,
        nodes: [...document.nodes, ...sources.map(hiddenSource)],
      };
    change(document);
    if ([...selectionRef.current].some(id => removed.has(id)))
      selectNodes(new Set([...selectionRef.current].filter(id => !removed.has(id))));
    setSelected(id => id && removed.has(id) ? null : id);
  }
  const remove = useCallback(
    (id: string): "pending" | void => {
      const current = store.current.current;
      if (!current || !editableRef.current || conflictRef.current || !store.canRemoveNode(id)) return;
      if (askFamilyRemoval(current, new Set([id]))) return "pending";
      change(removeNode(current.document, id));
      setSelected(current => current === id ? null : current);
      selectNodes(
        new Set([...selectionRef.current].filter((value) => value !== id)),
      );
    },
    [change, askFamilyRemoval],
  );
  const convertShape = (id: string) => {
    const current = store.current.current;
    const node = current?.document.nodes.find((item) => item.id === id);
    if (
      !current || current.id !== board?.id || !node || node.slideId !== slideId ||
      !editableRef.current || conflictRef.current || !store.canRemoveNode(id)
    ) return;
    try {
      const edgeId = crypto.randomUUID();
      const document = convertShapeToConnector(current.document, node, edgeId);
      validateCanvasInsertion(document);
      change(document);
      selectEdge(edgeId);
      workspaceRef.current?.focus({ preventScroll: true });
    } catch (error) {
      notify((error as Error).message, "error");
    }
  };
  const toolTemplate = useRef<{ tool: CanvasTool; node: BoardNode } | null>(null);
  const toolPointer = useRef<Parameters<NonNullable<CanvasHandle["previewTool"]>>[0]>(null);
  const [toolPreview, setToolPreview] = useState<{
    point: CanvasPoint;
    node: BoardNode;
    guides: AlignmentGuide[];
    drawing: boolean;
  } | "aim" | null>(null);
  const snapCandidates = (nodes: BoardNode[], moving?: ReadonlySet<string>) =>
    presentation ? nodes : visibleSnapNodes(nodes, flowStore.getState(), tables, moving);
  // Both preview and placement run in the receiving pane. Measure auto-sized
  // text once and keep the same node geometry until the tool leaves the pane.
  const placeTool = (tool: CanvasTool, center: CanvasPoint, snap: boolean, drawing?: ShapeDrawing) => {
    let template = toolTemplate.current;
    if (template?.tool !== tool || template.node.slideId !== slideId) {
      const origin = { x: 0, y: 0 };
      const node = createToolNode(tool, origin, {
        id: crypto.randomUUID(),
        slideId,
        textColor: slide && presentationColors(slide.background).text,
      });
      template = toolTemplate.current = { tool, node: fitTextBlock(node, { center: origin, slideSize }) };
    }
    const targets = () => snapCandidates(visibleContent?.nodes ?? []);
    const grid = slide?.grid;
    const frame = presentation ? slideSnapFrame : undefined;
    if (drawing) {
      const { start, shift } = drawing;
      const node = drawShape(template.node, start, center, shift);
      // Lines and connectors use the pointer to position their painted tips.
      if (!snap || node.data.shape?.type === "line") return { node, guides: [] };
      // Anchor the press point even when the pointer crosses it mid-stroke.
      const left = center.x < start.x;
      const top = center.y < start.y;
      const result = snapResizedNode(
        [...targets().map(target => withTableSize(target, tables)), node],
        node.id,
        { left, right: !left, top, bottom: !top, proportional: shift },
        flow.getZoom(),
        frame,
        grid,
        { width: 10_000, height: 10_000 },
      );
      return { node: result.nodes.at(-1)!, guides: result.guides };
    }
    const node = {
      ...template.node,
      position: {
        x: center.x + template.node.position.x,
        y: center.y + template.node.position.y,
      },
    };
    // Fit a slide's content area before using the same snap radius and
    // competing object, spacing and grid guides as a regular move.
    const [sized] = placePresentationNodes([node], grid && { ...grid, visible: false }, slideSize);
    if (!snap) return { node: sized, guides: [] };
    const result = snapBoardNodes(
      [...targets(), sized],
      new Set([node.id]),
      flow.getZoom(),
      frame,
      grid,
      tables,
    );
    return { node: result.nodes.at(-1)!, guides: result.guides };
  };
  const previewTool: NonNullable<CanvasHandle["previewTool"]> = (drag) => {
    toolPointer.current = drag;
    if (!drag) {
      toolTemplate.current = null;
      setToolPreview(null);
      return;
    }
    if (drag.drawing === "aim") {
      setToolPreview("aim");
      return;
    }
    const center = flow.screenToFlowPosition(drag.point);
    const { node, guides } = placeTool(drag.tool, center, drag.snap, drag.drawing);
    const zoom = flow.getZoom();
    setToolPreview({
      node, guides, drawing: !!drag.drawing,
      point: {
        x: drag.point.x + (node.position.x + node.width! / 2 - center.x) * zoom,
        y: drag.point.y + (node.position.y + node.height! / 2 - center.y) * zoom,
      },
    });
  };
  const addShape = (type: ShapeTool, placedNode?: BoardNode, drawn = false) => {
    const current = store.current.current;
    if (
      !current ||
      current.id !== board?.id ||
      !editableRef.current ||
      conflictRef.current
    )
      return;
    const placed = placedNode ?? placePresentationNodes([
      createToolNode(
        { kind: "shape", shape: type },
        slideId ? { x: slideSize.width / 2, y: slideSize.height / 2 } : canvasCenter(),
        { id: crypto.randomUUID(), slideId },
      ),
    ], slide?.grid, slideSize)[0];
    try {
      const document = type === "connector"
        ? {
            ...current.document,
            edges: [...current.document.edges, shapeConnector(placed, placed.id, drawn ? "draw" : "insert")],
          }
        : { ...current.document, nodes: [...current.document.nodes, placed] };
      validateCanvasInsertion(document);
      change(document);
    } catch (error) {
      notify((error as Error).message, "error");
      return;
    }
    if (type === "connector") {
      selectEdge(placed.id);
      return;
    }
    if (placedNode && type !== "line") pendingTextEdit.current = placed.id;
    setSelected(placed.id);
    selectNodes(new Set([placed.id]));
    setSelectedEdge(null);
    setInspecting(false);
  };
  const addImages = async (files: File[], point?: { x: number; y: number }) => {
    const captured = store.current.current;
    const capturedSlide = slideRef.current;
    const sequence = store.selectionSequence();
    if (
      !files.length ||
      !captured ||
      !editableRef.current ||
      conflictRef.current ||
      imageUploadPending.current
    )
      return;
    imageUploadPending.current = true;
    try {
      validateImageFiles(files);
      validateCanvasCapacity(captured.document, files.length);
      const bounds = canvasRef.current?.getBoundingClientRect();
      const center =
        point ??
        (capturedSlide
          ? { x: slideSize.width / 2, y: slideSize.height / 2 }
          : bounds
            ? flow.screenToFlowPosition({
                x: bounds.left + bounds.width / 2,
                y: bounds.top + bounds.height / 2,
              })
            : { x: 0, y: 0 });
      const uploaded = [];
      for (const file of files) uploaded.push(await uploadBoardImage(file));
      const current = store.current.current;
      if (!mounted.current) return;
      if (
        current?.id !== captured.id ||
        store.selectionSequence() !== sequence ||
        slideRef.current !== capturedSlide ||
        !editableRef.current ||
        conflictRef.current
      )
        throw new Error(
          "Документ изменился во время загрузки. Добавьте изображения ещё раз.",
        );
      const images: BoardNode[] = uploaded.map(
        ({ image, width, height }, index) => ({
          id: crypto.randomUUID(),
          type: "artifact",
          slideId: capturedSlide,
          width,
          height,
          position: {
            x: center.x - width / 2 + index * 24,
            y: center.y - height / 2 + index * 24,
          },
          data: { kind: "image", title: image.name, image },
        }),
      );
      const grid = current.document.slides?.find(
        (slide) => slide.id === capturedSlide,
      )?.grid;
      const nodes = placePresentationNodes(images, grid, slideSize);
      const document = {
        ...current.document,
        nodes: [...current.document.nodes, ...nodes],
      };
      validateCanvasInsertion(document);
      change(document);
      selectNodes(new Set(nodes.map((node) => node.id)));
      setSelected(nodes[0].id);
      setSelectedEdge(null);
      setInspecting(false);
      workspaceRef.current?.focus({ preventScroll: true });
    } catch (error) {
      if (mounted.current) notify((error as Error).message, "error");
    } finally {
      imageUploadPending.current = false;
    }
  };
  const addText = (
    kind: "note" | "markdown" | "text" | "table" | "frame" | "function-plot",
    placedNode?: BoardNode,
    editNote = kind === "note" && !placedNode,
  ) => {
    const current = store.current.current;
    if (
      !current ||
      current.id !== board?.id ||
      !editableRef.current ||
      conflictRef.current
    )
      return;
    const plainText = kind === "text";
    const placeFromCorner =
      !placedNode && !slideId && (kind === "note" || kind === "markdown");
    const anchor =
      placedNode?.position ??
      (slideId
        ? { x: slideSize.width / 2, y: slideSize.height / 2 }
        : placeFromCorner
          ? flow.screenToFlowPosition({
              x: window.innerWidth * 0.65,
              y: window.innerHeight * 0.35,
            })
          : canvasCenter());
    const node = placedNode ?? fitTextBlock(
      createToolNode({ kind }, anchor, {
        id: crypto.randomUUID(),
        slideId,
        textColor: slide && presentationColors(slide.background).text,
      }),
      { center: anchor, slideSize },
    );
    if (placeFromCorner) node.position = anchor;
    const nodes =
      kind === "frame" && !placedNode && selectionRef.current.size
        ? wrapInFrame(current.document.nodes, node, selectionRef.current, tables?.heights, tables?.widths)
        : [
            ...current.document.nodes,
            ...(placedNode ? [placedNode] : placePresentationNodes([node], slide?.grid, slideSize)),
          ];
    const document = { ...current.document, nodes };
    try {
      validateCanvasInsertion(document);
      change(document, true, { editedTextId: plainText ? node.id : undefined });
    } catch (error) {
      notify((error as Error).message, "error");
      return;
    }
    if (editNote) pendingTextEdit.current = node.id;
    setSelected(node.id);
    selectNodes(new Set([node.id]));
    if (kind === "function-plot") {
      setSelectedEdge(null);
      setInspecting(true);
    } else if (plainText || kind === "frame") {
      setSelectedEdge(null);
      setInspecting(false);
      if (kind === "frame" && !placedNode)
        workspaceRef.current?.focus({ preventScroll: true });
    }
  };
  const insertTool = (
    tool: CanvasTool,
    destination: CanvasDestination,
    point: CanvasPoint,
    snap = true,
    drawing?: ShapeDrawing,
  ) => {
    const current = store.current.current;
    if (
      !current ||
      current.id !== destination.boardId ||
      slideRef.current !== destination.slideId ||
      !store.ready ||
      !editableRef.current ||
      conflictRef.current
    )
      return;
    const { node } = placeTool(tool, point, snap, drawing);
    toolTemplate.current = null;
    if (tool.kind === "shape") addShape(tool.shape, node, !!drawing);
    else addText(tool.kind, node, tool.kind === "note" && !!tool.editOnPlace);
    if (
      store.current.current?.document.nodes.length !== current.document.nodes.length ||
      store.current.current?.document.edges.length !== current.document.edges.length
    ) {
      onActivate?.();
      workspaceRef.current?.focus({ preventScroll: true });
    }
  };
  const previewTarget = useRef<CanvasHandle | undefined>(undefined);
  const drawing = useRef<{
    target: CanvasHandle;
    destination: CanvasDestination;
    press: CanvasPoint;
    start: CanvasPoint;
  } | null>(null);
  const toolTarget = (point: CanvasPoint) => {
    const local = registryHandle.current!;
    const target = registry ? registry.toolTarget(point)
      : local.containsPoint(point) && local.acceptsToolPoint?.(point) !== false ? local : undefined;
    // A stroke belongs to the pane and slide where it started, even if the
    // pointer crosses a divider or the active tab changes during the drag.
    const active = drawing.current;
    if (!active || !target) return target;
    const destination = target.destination();
    if ((!registry || target === active.target) &&
        destination?.boardId === active.destination.boardId &&
        destination.slideId === active.destination.slideId) return target;
  };
  const drawingAt = (point: ToolDragPoint): ShapeDrawing | undefined => {
    const active = drawing.current;
    if (!active || Math.hypot(point.x - active.press.x, point.y - active.press.y) < 3)
      return;
    return { start: active.start, shift: !!point.shiftKey };
  };
  const toolDrag = useToolDrag<CanvasTool>({
    disabled: !editable || !visible || !!store.conflict || !!dialog || !!show,
    resetKey: `${board?.id}:${slideId}`,
    onStart: () => {
      setCanvasMode(undefined);
      setShapePickerOpen(false);
    },
    onCancelPick: () => setShapePickerOpen(false),
    canPlace: (point) => !!toolTarget(point),
    startDrawing: (tool, press) => {
      if (!canDrawTool(tool)) return false;
      const target = toolTarget(press);
      const destination = target?.destination();
      if (!target || !destination) return false;
      drawing.current = { target, destination, press, start: target.screenToCanvas(press) };
      return true;
    },
    onMove: (tool, point, picked) => {
      const target = toolTarget(point);
      if (target !== previewTarget.current && (registry || !target))
        (previewTarget.current ?? registryHandle.current)?.previewTool?.(null);
      previewTarget.current = target;
      if (!target && picked) return;
      const aim = picked && tool.kind === "shape" && (tool.shape === "line" || tool.shape === "connector");
      (target ?? registryHandle.current)?.previewTool?.({
        tool, point, snap: !!target && !point.altKey,
        drawing: drawingAt(point) ?? (aim ? "aim" : undefined),
      });
    },
    onEnd: () => {
      drawing.current = null;
      (previewTarget.current ?? registryHandle.current)?.previewTool?.(null);
      previewTarget.current = undefined;
    },
    onDrop: (tool, point) => {
      if (drawing.current) {
        const target = toolTarget(point);
        const stroke = drawingAt(point);
        target?.createTool?.(
          tool, drawing.current.destination,
          stroke ? target.screenToCanvas(point) : drawing.current.start,
          !point.altKey, stroke,
        );
      } else if (registry) registry.createToolAt(tool, point, !point.altKey);
      else {
        const handle = toolTarget(point);
        const destination = handle?.destination();
        if (handle && destination)
          handle.createTool?.(tool, destination, handle.screenToCanvas(point), !point.altKey);
      }
    },
  });
  const chooseTool = (tool: CanvasTool, placeOnCanvas: boolean, initialPoint?: ToolDragPoint) => {
    setCanvasMode(undefined);
    // Enter on a focused button still inserts directly. Letter shortcuts and
    // clicks pick a tool unless a selection already defines the frame.
    if (placeOnCanvas && !(tool.kind === "frame" && selectionRef.current.size)) {
      toolDrag.pick(tool.kind === "note" ? { kind: "note", editOnPlace: true } : tool, initialPoint);
    } else if (tool.kind === "shape") addShape(tool.shape);
    else addText(tool.kind);
  };
  useEffect(() => {
    if (!active) toolDrag.cancelPick();
  }, [active, toolDrag.cancelPick]);
  useEffect(() => {
    setCanvasMode(undefined);
  }, [cameraId, active, visible, editable, show, dialog, store.conflict]);
  const pickToolByKey = useEffectEvent((event: KeyboardEvent) => {
    const tool = canvasToolShortcut(event);
    const comment = !event.defaultPrevented && !event.repeat && !event.isComposing && event.keyCode !== 229 &&
      !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
      (event.code && event.code !== "Unidentified" ? event.code === "KeyC" : /^[cс]$/iu.test(event.key));
    const workspace = workspaceRef.current;
    if ((!tool && !comment) || !workspace || !active || !visible || (!editable && !comment) || !board || !store.ready ||
        store.conflict || show || dialog || shapePickerOpen) return;
    if (editingEdge || textDraft || imagePreview || resizePreview || nodeDrag || gesture.current ||
        transferDrag.current || marqueeStart.current || flowStore.getState().connection.inProgress ||
        !isToolShortcutTarget(workspace, event.target)) return;
    if (!toolDrag.cancelPick()) return;
    event.preventDefault();
    event.stopPropagation();
    if (comment || !tool) {
      toggleCanvasMode("comment");
      return;
    }
    if (tool.kind === "shape") setSelectedShapeTool(tool.shape);
    workspace.focus({ preventScroll: true });
    chooseTool(tool, true, pointer.current);
  });
  const toolButton = (kind: Exclude<CanvasTool["kind"], "shape">) => ({
    ...toolShortcutAttributes(kind),
    "aria-pressed": toolDrag.picked?.kind === kind,
    onPointerDown: (event: React.PointerEvent) => toolDrag.begin(event, { kind }),
    onClick: (event: React.MouseEvent) => {
      if (!toolDrag.suppressClick(event)) chooseTool({ kind }, event.detail > 0);
    },
  });
  const onNodesChange = (incoming: NodeChange<BoardCanvasNode>[]) => {
    if (!presentation && marqueeStart.current) {
      // The pane already draws the live rectangle. Avoid rebuilding the
      // workspace, group bounds, inspector and handles on every pointermove.
      incoming = incoming.filter(item => item.type !== "select");
      if (!incoming.length) return;
    }
    const current = store.current.current;
    if (!current || current.id !== board?.id) return;
    if (cancelledGroupMove.current) {
      incoming = incoming.filter(item => item.type !== "position" || item.dragging === undefined);
      if (!incoming.length) return;
    }
    // A validated selection can reuse its initial geometry until release.
    // Mixed batches and membership changes take the full change path below.
    const cached = groupMove.current;
    if (cached && cached.ids === selectedIds && cached.tables === tables && movePreview.current &&
        current.document === gesture.current && editable && !selectionLocked &&
        incoming.every(item => item.type === "position")) {
      const preview = cached.preview(incoming, flowStore.getState(), !altPressed.current && !snapCancelled.current);
      if (preview) {
        movePreview.current(preview);
        return;
      }
    }
    const slideNodes = current.document.nodes.filter(
      (node) => node.slideId === slideId,
    );
    const nodeIds = new Map(slideNodes.map((node) => [node.id, node.groupId]));
    const changes = incoming.filter(
      (item) =>
        item.type !== "add" && item.type !== "replace" && nodeIds.has(item.id) &&
        (item.type === "select" || item.type === "dimensions" ||
          !pinnedGroups.has(nodeIds.get(item.id) ?? "")),
    ) as NodeChange<ArtifactFlowNode>[];
    if (cameraId && changes.some(c => c.type === "dimensions" && c.resizing === undefined))
      setTableMeasurements(previous =>
        updateTableMeasurements(previous, cameraId, slideNodes, changes),
      );
    const selectionChanges = changes.filter(
      (c) =>
        c.type === "select" ||
        (c.type === "remove" && store.canRemoveNode(c.id)),
    );
    if (selectionChanges.length) {
      const ids = new Set(selectionRef.current);
      const deselected = new Set<string>();
      for (const item of selectionChanges) {
        if (item.type === "select" && !item.selected) deselected.add(item.id);
        else if (item.type === "remove") ids.delete(item.id);
      }
      for (const id of groupSelectionIds(slideNodes, deselected)) ids.delete(id);
      for (const item of selectionChanges)
        if (item.type === "select" && item.selected) ids.add(item.id);
      selectNodes(ids);
      setSelected((primary) =>
        primary && ids.has(primary) ? primary : ([...ids].at(-1) ?? null),
      );
      if (ids.size) setSelectedEdge(null);
    }
    if (!editable) return;
    let meaningful = changes.filter(
      (c) =>
        c.type !== "select" &&
        !(c.type === "dimensions" && c.resizing === undefined) &&
        "id" in c &&
        store.canEditNode(c.id),
    );
    if (!meaningful.length) return;
    const directChanges = resizing.current
      ? meaningful
      : groupDragChanges(slideNodes, meaningful, store.canEditNode);
    if (!directChanges.length) return;
    if (!resizing.current) {
      if (!gesture.current && !transferDrag.current)
        frameDrag.current = startFrameDrag(slideNodes, directChanges, tables?.heights, tables?.widths);
      meaningful = frameDrag.current?.(directChanges) ?? directChanges;
      if (meaningful !== directChanges && meaningful.some(item => item.type === "position" &&
        (!store.canEditNode(item.id) || pinnedGroups.has(nodeIds.get(item.id) ?? "")))) return;
    }
    const positions = meaningful.flatMap((item) =>
      item.type === "position" && item.dragging !== undefined ? [item] : [],
    );
    const draggingAcross = positions.some((item) => item.dragging);
    if (
      !presentation &&
      draggingAcross &&
      !transferDrag.current &&
      !gesture.current &&
      !altPressed.current &&
      !resizing.current &&
      registry?.hasVisiblePresentation()
    )
      transferDrag.current = {
        boardId: current.id,
        cancelled: false,
        ids: frameSelectionIds(
          slideNodes,
          new Set(positions.map((item) => item.id)),
        ),
        origin: canvasRef.current?.getBoundingClientRect() ?? {
          left: 0,
          top: 0,
        },
        viewport: flow.getViewport(),
      };
    const transfer = transferDrag.current;
    if (transfer?.boardId === current.id && positions.length) {
      const finished = positions.some((item) => item.dragging === false);
      const point = pointer.current;
      const outOfPane =
        finished && !registryHandle.current?.containsPoint(point);
      if (finished) {
        transferDrag.current = null;
        setPreviewNodes(null);
        setGuides([]);
        if (transfer.cancelled || outOfPane)
          restoreDragViewport(transfer.viewport);
      }
      if (transfer.cancelled) return;
      if (outOfPane && registry) {
        const fragment = createBoardFragment(current, workspaceId, transfer.ids);
        if (fragment)
          void registry
            .drop(fragment, point)
            .catch((error) => notify(error.message, "error"));
        return;
      }
      if (outOfPane) return;
      let nodes = reconcileFrameNodes(
        slideNodes,
        applyBoardNodeChanges(positions, slideNodes),
      );
      if (!altPressed.current && !snapCancelled.current) {
        const snapped = snapBoardNodes(snapCandidates(nodes, transfer.ids), transfer.ids, flow.getZoom(), undefined, undefined, tables);
        const moved = new Map(snapped.nodes.map(node => [node.id, node]));
        nodes = nodes.map(node => moved.get(node.id) ?? node);
        if (!finished) setGuides(snapped.guides);
      }
      if (finished) {
        change({ ...current.document, nodes });
      } else setPreviewNodes(nodes);
      return;
    }
    const ongoing = meaningful.some(
      (c) =>
        (c.type === "position" && c.dragging) ||
        (c.type === "dimensions" && c.resizing),
    );
    const completed = meaningful.some(
      (c) =>
        (c.type === "position" && c.dragging === false) ||
        (c.type === "dimensions" && c.resizing === false),
    );
    if (ongoing && !gesture.current) {
      gesture.current = current.document;
      gestureNodes.current.clear();
      gestureEdges.current.clear();
    }
    if (gesture.current)
      for (const item of meaningful)
        if ("id" in item) gestureNodes.current.add(item.id);
    let dragging = meaningful.flatMap((c) =>
      c.type === "position" && c.dragging === true ? [c.id] : [],
    );
    const hasDragMovement = meaningful.some((item) => {
      if (item.type !== "position" || !item.dragging || !item.position)
        return false;
      const node = current.document.nodes.find((node) => node.id === item.id);
      const frame = node && getNodeVisualBounds(node);
      return (
        frame && (frame.x !== item.position.x || frame.y !== item.position.y)
      );
    });
    let workingDocument = current.document;
    if (
      !movingIds.current &&
      !duplicateDrag.current &&
      !resizing.current &&
      altPressed.current &&
      dragging.length &&
      hasDragMovement
    ) {
      // XYFlow keeps the original drag IDs for the complete gesture. Redirect
      // their position changes to copies rather than replacing original IDs.
      const members = new Set(dragging);
      const sourceSelection = directChanges.flatMap(c => c.type === "position" && c.dragging ? [c.id] : []);
      const ids = new Map([...members].map((id) => [id, crypto.randomUUID()]));
      const groupIds = new Map<string, string>();
      const copies = current.document.nodes
        .filter((node) => ids.has(node.id))
        .map((node) => copyFrameNode(node, ids, groupIds));
      const edges = selectionEdges(slideNodes, current.document.edges, members)
        .map(edge => copyGroupEdge(edge, ids, groupIds));
      for (const id of ids.values()) gestureNodes.current.add(id);
      for (const edge of edges) gestureEdges.current.add(edge.id);
      duplicateDrag.current = {
        boardId: current.id,
        ids,
        sourceSelection,
        edgeIds: new Set(edges.map((edge) => edge.id)),
        cancelled: false,
      };
      workingDocument = {
        ...current.document,
        nodes: [...current.document.nodes, ...copies],
        edges: [...current.document.edges, ...edges],
      };
      try {
        if (presentation || copies.some((node) => node.data.kind === "frame"))
          validateCanvasInsertion(workingDocument);
        else validateCanvasCapacity(workingDocument);
      } catch (error) {
        duplicateDrag.current.cancelled = true;
        gesture.current = null;
        notify((error as Error).message, "error");
        return;
      }
      const selectedCopies = sourceSelection.map((id) => ids.get(id)!);
      selectNodes(new Set(selectedCopies));
      setSelected(selectedCopies[0] ?? null);
      setSelectedEdge(null);
      setNodeDrag("copy");
    }
    const duplication = duplicateDrag.current;
    if (duplication?.boardId === current.id) {
      if (duplication.cancelled) {
        meaningful = meaningful.filter(
          (item) => item.type !== "position" || !duplication.ids.has(item.id),
        );
        gesture.current = null;
        if (completed) duplicateDrag.current = null;
        if (!meaningful.length) return;
      } else {
        meaningful = meaningful.map((item) =>
          item.type === "position" && duplication.ids.has(item.id)
            ? { ...item, id: duplication.ids.get(item.id)! }
            : item,
        );
        dragging = dragging.map((id) => duplication.ids.get(id) ?? id);
      }
    }
    if (dragging.length && (hasDragMovement || movingIds.current)) {
      if (!movingIds.current) snapCancelled.current = false;
      movingIds.current = new Set(dragging);
    }
    // Keep rigid moves local to the canvas. On release the original change
    // list goes through the normal snap, history and persistence path once.
    if (!presentation && multipleSelection && movingIds.current && !selectionLocked &&
        gesture.current === current.document && !duplication && !frameDrag.current && !resizing.current &&
        positions.length === meaningful.length && dragging.length === selectedIds.size &&
        movePreview.current) {
      const move = startGroupMove(slideNodes, selectedIds, tables);
      const preview = move.preview(positions, flowStore.getState(), !altPressed.current && !snapCancelled.current);
      if (preview) {
        groupMove.current = move;
        movePreview.current(preview);
        return;
      }
    }
    clearGroupMove();
    let next = applyBoardNodeChanges(meaningful, workingDocument.nodes);
    const activeResize = resizing.current;
    const resizeChanges =
      activeResize?.boardId === current.id &&
      meaningful.some(
        (c) => c.type === "dimensions" && c.id === activeResize.id,
      );
    if (activeResize && resizeChanges && activeResize.moved) {
      // Manual columns share spare space. Capping the card at their natural
      // width would pull an already wider edge back on the first pointer move.
      const table = activeResize.table;
      const maximum = table && {
        ...table.maximum,
        width: table.edge && !table.edge.corner ? table.edge.maximumWidth
          : presentation ? Infinity
          : table.manual ? TABLE_RESIZE_MAXIMUM
          : Math.max(table.maximum.width, table.minimumWidth, table.edge ? activeResize.start.width : 0),
      };
      const tableResize = maximum
        ? limitTableResize(
            activeResize.raw,
            activeResize.start,
            activeResize.sides,
            maximum,
            table?.visibleHeight,
            table?.minimumWidth,
            table?.minimumHeight,
          )
        : undefined;
      const rectangle = activeResize.proportional && activeResize.ellipse
        ? rotatedResize(activeResize.start, 0, activeResize.sides, {
            x: (activeResize.raw.width - activeResize.start.width) * (activeResize.sides.left ? -1 : 1),
            y: (activeResize.raw.height - activeResize.start.height) * (activeResize.sides.top ? -1 : 1),
          }, 40, "circle")
        : activeResize.proportional
        ? preserveResizeAspect(
            activeResize.raw,
            activeResize.start,
            activeResize.sides,
            activeResize.minimum,
            activeResize.lockedAspect ? "locked" : activeResize.proportionalCorner ? "movement" : "extent",
          )
        : (tableResize?.rectangle ?? activeResize.raw);
      // Raw callbacks contain the full rectangle; individual XYFlow changes
      // omit unchanged coordinates and final changes omit setAttributes.
      next = next.map((node) =>
        node.id === activeResize.id
          ? {
              ...node,
              position: { x: rectangle.x, y: rectangle.y },
              width: rectangle.width,
              height: rectangle.height,
            }
          : node,
      );
      if (
        (!activeResize.proportional || activeResize.proportionalCorner || activeResize.lockedAspect) &&
        !altPressed.current &&
        !snapCancelled.current
      ) {
        const snapped = snapResizedNode(
          snapCandidates(next, new Set([activeResize.id])).filter(node => node.slideId === slideId)
            .map(node => node.id === activeResize.id ? node : withTableSize(node, tables)),
          activeResize.id,
          activeResize.proportional
            ? { ...activeResize.sides, proportional: true }
            : tableResize?.snapSides ?? activeResize.sides,
          flow.getZoom(),
          presentation ? slideSnapFrame : undefined,
          current.document.slides?.find((slide) => slide.id === slideId)?.grid,
          maximum,
          table?.visibleHeight,
          table?.minimumWidth,
          table?.minimumHeight,
        );
        const resized = snapped.nodes.find(node => node.id === activeResize.id);
        if (resized) next = next.map(node => node.id === resized.id ? resized : node);
        setGuides(completed ? [] : snapped.guides);
      } else setGuides([]);
      if (completed) {
        next = next.map((node) => {
          if (node.id !== activeResize.id) return node;
          if (node.data.kind === "shape") return fitShapeText(node, activeResize.sides, slideSize);
          return resizeTextBlock(node, activeResize.sides, slideSize);
        });
      }
      if (table) {
        const original = table.edge && gesture.current?.nodes.find(node => node.id === activeResize.id);
        // Keep authored sizes on axes whose painted edges did not move.
        next = next.map((node) => {
          if (node.id !== activeResize.id) return node;
          const width = node.width === activeResize.start.width ? table.originalWidth : node.width;
          const resized = node.height !== table.visibleHeight;
          const height = resized ? node.height : table.originalHeight;
          const fill = resized ? true : table.originalFill;
          const data = table.edge && original && node.width !== undefined
            ? table.edge.apply(original.data, node.width)
            : node.data;
          if (data === node.data && data.tableFillHeight === fill)
            return width === node.width && height === node.height ? node : { ...node, width, height };
          return {
            ...node,
            width,
            height,
            data: data.tableFillHeight === fill ? data : { ...data, tableFillHeight: fill },
          };
        });
      }
    }
    const dragPositions = meaningful.some(
      (c) => c.type === "position" && c.dragging !== undefined,
    );
    if (
      movingIds.current &&
      dragPositions &&
      !altPressed.current &&
      !snapCancelled.current
    ) {
      const moving = movingIds.current;
      const slideNodes = next.filter((node) => node.slideId === slideId);
      const snapped = snapBoardNodes(
        snapCandidates(slideNodes, moving),
        moving,
        flow.getZoom(),
        presentation ? slideSnapFrame : undefined,
        current.document.slides?.find((slide) => slide.id === slideId)?.grid,
        tables,
      );
      const visible = new Map(snapped.nodes.map((node) => [node.id, node]));
      next = next.map((node) => visible.get(node.id) ?? node);
      setGuides(completed ? [] : snapped.guides);
    } else if ((!resizeChanges && dragPositions) || completed) setGuides([]);
    const removed = new Set(
      meaningful.filter((c) => c.type === "remove").map((c) => c.id),
    );
    if (removed.size && askFamilyRemoval(current, removed)) return;
    const nodes = reconcileFrameNodes(workingDocument.nodes, next);
    const edges = moveGroupEdges(workingDocument.nodes, nodes, workingDocument.edges, gestureEdges.current, slideId);
    const document = {
      ...workingDocument,
      nodes,
      // The work index and card actions depend on the edge array's identity.
      edges: removed.size
        ? edges.filter(
            (e) =>
              (!e.source || !removed.has(e.source)) &&
              (!e.target || !removed.has(e.target)),
          )
        : edges,
    };
    if (gesture.current) {
      const original = new Map(
        workingDocument.nodes.map((node) => [node.id, node]),
      );
      for (const node of document.nodes)
        if (node !== original.get(node.id)) gestureNodes.current.add(node.id);
    }
    change(document, !gesture.current, {
      deferDraft: Boolean(gesture.current) && !completed,
    });
    if (completed) flushDraft();
    if (completed && gesture.current) {
      if (!boardValuesEqual(gesture.current, document))
        store.recordHistory(gesture.current, {
          nodeIds: [...gestureNodes.current],
          edgeIds: [...gestureEdges.current],
        });
      gesture.current = null;
    }
    if (completed && movingIds.current) movingIds.current = null;
    if (completed && duplicateDrag.current) {
      duplicateDrag.current = null;
      setNodeDrag(null);
    }
    if (completed && resizeChanges) resizing.current = null;
  };
  const startNodeDrag = () => {
    cancelledGroupMove.current = false;
    clearGroupMove();
    suppressDragClick.current = true;
    // A single saved group stays selected as a unit. Only a temporary
    // collection on the board is released after an actual pointer move.
    temporaryDrag.current = !presentation && multipleSelection && canGroup
      ? { ids: selectedIds, positions: new Map(selection.map(node => [node.id, node.position])) }
      : null;
    duplicateDrag.current = null;
    movingIds.current = null;
    snapCancelled.current = false;
    setNodeDrag(current => current ?? "move");
  };
  const finishNodeDrag = () => {
    cancelledGroupMove.current = false;
    clearGroupMove();
    const drag = temporaryDrag.current;
    temporaryDrag.current = null;
    // Option-drag selects the copies, and a cancelled or snapped-back drag
    // must not clear the original selection.
    if (drag && drag.ids === selectionRef.current && store.current.current?.document.nodes.some(node => {
      const start = drag.positions.get(node.id);
      return start && (start.x !== node.position.x || start.y !== node.position.y);
    })) {
      clearCanvasSelection();
      flowStore.setState({ nodesSelectionActive: false });
    }
    transferDrag.current = null;
    frameDrag.current = undefined;
    setPreviewNodes(null);
    movingIds.current = null;
    duplicateDrag.current = null;
    setNodeDrag(null);
    setGuides([]);
  };
  const multipleSelection = selectedIds.size > 1;
  const selection = useMemo(() => multipleSelection
    ? visibleContent?.nodes.filter(node => selectedIds.has(node.id)) ?? []
    : [], [multipleSelection, visibleContent, selectedIds]);
  const canUngroup = selection.some(node => node.groupId);
  const canGroup = !canUngroup || selection.some(node => node.groupId !== selection[0].groupId);
  const selectionLocked = !!store.conflict || selection.some(node =>
    !store.canEditNode(node.id) || (node.groupId && pinnedGroups.has(node.groupId)));
  // Picking up or dropping a selection only changes the gesture state.
  // Keep the frame geometry, routes and label callbacks stable across it.
  const { resizeIds, resizeMembers, arrows, arrowIds } = useMemo(() => {
    const nodes = visibleContent?.nodes ?? [];
    const resizeIds = multipleSelection
      ? frameGestureIds(nodes, selectedIds, tables?.heights, tables?.widths)
      : new Set<string>();
    const resizeMembers = multipleSelection
      ? nodes.filter(node => resizeIds.has(node.id)).map(node => withTableSize(node, tables))
      : [];
    const arrows = multipleSelection
      ? selectionEdges(resizeMembers, visibleContent?.edges ?? [], resizeIds)
      : [];
    return { resizeIds, resizeMembers, arrows, arrowIds: new Set(arrows.map(edge => edge.id)) };
  }, [visibleContent, multipleSelection, selectedIds, tables]);
  const groups = useMemo(() => new Map(visibleContent?.nodes.map(node => [node.id, node.groupId])),
    [visibleContent?.nodes]);
  const arrowGroup = useCallback((edge: BoardEdge) => {
    if (edge.groupId) return edge.groupId;
    const group = edge.source && groups.get(edge.source);
    return group && edge.target && group === groups.get(edge.target) ? group : undefined;
  }, [groups]);
  const canResize = editable && !selectionLocked && resizeMembers.length > 1 &&
    resizeMembers.every(node => store.canEditNode(node.id)) &&
    arrows.every(edge => store.canEditEdge(edge.id));
  const setGrouped = (group: boolean) => {
    const current = store.current.current;
    if (!editable || !current || current.document !== board?.document ||
        selection.length < 2 || selectionLocked || gesture.current || resizePreview ||
        !(group ? canGroup : canUngroup)) return;
    const groupId = group ? crypto.randomUUID() : undefined;
    change({
      ...current.document,
      nodes: assignGroup(current.document.nodes, selectedIds, groupId),
      edges: current.document.edges.map(edge => {
        if (edge.slideId !== slideId || !store.canEditEdge(edge.id) ||
            !(edge.sourcePoint || edge.targetPoint) ||
            !(arrowIds.has(edge.id) || (group && looseArrows.current.has(edge.id)))) return edge;
        const next = { ...edge };
        if (groupId) next.groupId = groupId;
        else delete next.groupId;
        return next;
      }),
    });
    looseArrows.current.clear();
    workspaceRef.current?.focus({ preventScroll: true });
  };
  const alignSelection = (action: AlignmentAction) => {
    const current = store.current.current;
    if (!current || !editable || selectionLocked || selectionRef.current.size < 2) return;
    const nodes = alignBoardNodes(
      current.document.nodes,
      new Set([...selectionRef.current].filter((id) => store.canEditNode(id))),
      action,
    );
    change({ ...current.document, nodes });
    setGuides([]);
  };
  const connect = (connection: FlowConnection | Omit<BoardEdge, "id">) => {
    const document = store.current.current?.document;
    if (
      !document ||
      !editable ||
      !connection.source ||
      !connection.target ||
      !store.canEditNode(connection.source) ||
      !store.canEditNode(connection.target) ||
      !document.nodes.some(
        (node) => node.id === connection.source && node.slideId === slideId,
      ) ||
      !document.nodes.some(
        (node) => node.id === connection.target && node.slideId === slideId,
      ) ||
      connection.source === connection.target
    )
      return;
    const connected = {
      ...document,
      edges: [
        ...document.edges,
        {
          id: crypto.randomUUID(),
          slideId,
          source: connection.source,
          target: connection.target,
          sourceHandle: boardHandleSide(connection.sourceHandle, "right"),
          targetHandle: boardHandleSide(connection.targetHandle, "left"),
          label: "label" in connection ? connection.label : undefined,
        },
      ],
    };
    try {
      if (presentation) validateCanvasInsertion(connected);
      else validateCanvasCapacity(connected);
      change(connected);
    } catch (error) {
      notify((error as Error).message, "error");
    }
  };
  const rawSelection = visibleContent?.nodes.find((n) => n.id === selected);
  const selectedNode = rawSelection?.data.linkedTableId
    ? resolveChart(rawSelection, displayedDocument?.nodes.find(n => n.id === rawSelection.data.linkedTableId))
    : rawSelection;
  const canInspectSelected = multipleSelection
    ? selection.length > 1 && selection.some(hasSelectionStyle)
    : !!selectedNode && selectedNode.data.kind !== "image" && selectedNode.data.kind !== "frame" &&
      selectedNode.data.kind !== "drawing" &&
      (presentation || selectedNode.data.kind !== "note");
  const toolNode = (selectedNode?.data.kind === "image" || selectedNode?.data.kind === "frame") && selectedIds.size === 1 &&
    selectedIds.has(selectedNode.id) && !selectedEdge && active && visible && editable &&
    !store.conflict && !store.loading && !show && !dialog && store.canEditNode(selectedNode.id)
    ? board?.document.nodes.find(node => node.id === selectedNode.id)
    : undefined;
  const selectedImage = toolNode?.data.kind === "image" ? toolNode : undefined;
  const selectedFrame = toolNode?.data.kind === "frame" ? toolNode : undefined;
  const commitToolEdit = ({ source, next }: { source: BoardNode; next: BoardNode }) => {
    const current = store.current.current;
    if (!current || current.id !== board?.id || slideRef.current !== source.slideId ||
        !editableRef.current || conflictRef.current || gesture.current || transferDrag.current ||
        !store.canEditNode(source.id) || selectionRef.current.size !== 1 ||
        !selectionRef.current.has(source.id)) return;
    const doc = current.document;
    const original = doc.nodes.find(node => node.id === source.id);
    if (!original || !boardValuesEqual(original, source)) return;
    if (source.data.kind === "frame") {
      change({ ...doc, nodes: updateFrameNode(doc.nodes, next, tables?.heights, tables?.widths) });
      return;
    }
    const updated = { ...doc, nodes: doc.nodes.map(node => node === original ? next : node) };
    try {
      validateCanvasInsertion(updated);
      change(updated);
    } catch (error) {
      notify((error as Error).message, "error");
    }
  };
  const layerMove = useCallback((kind: "node" | "edge", id: string, direction: LayerMove) => {
    const ids = selectionRef.current.has(id) ? selectionRef.current : new Set([id]);
    // The target may be right-clicked without a preceding selection. Recheck
    // the document and both sides of the swap when the menu command runs.
    const reorder = (): BoardDocument | undefined => {
      const current = store.current.current;
      if (!current || current.id !== board?.id || slideRef.current !== slideId ||
          !editableRef.current || conflictRef.current || gesture.current || transferDrag.current) return;
      const { document } = current;
      if (kind === "edge") {
        const edges = moveEdgeLayer(document.edges, slideId, id, direction);
        if (edges === document.edges ||
            edges.some((edge, i) => edge !== document.edges[i] && !store.canEditEdge(edge.id))) return;
        return { ...document, edges };
      }
      if (!document.nodes.some(node => node.slideId === slideId && node.id === id)) return;
      const nodes = moveBoardLayers(document.nodes, slideId, ids, direction);
      if (nodes === document.nodes ||
          nodes.some((node, i) => node !== document.nodes[i] && !store.canEditNode(node.id))) return;
      return { ...document, nodes };
    };
    if (!reorder()) return;
    return () => {
      const next = reorder();
      if (next) change(next);
    };
  }, [board?.id, slideId, store.current, store.canEditNode, store.canEditEdge, change]);
  const updateEdge = useCallback((
    boardId: string,
    id: string,
    patch: Partial<Pick<BoardEdge, "label" | "appearance">>,
  ) => {
    const current = store.current.current;
    if (
      !editableRef.current ||
      !current ||
      current.id !== boardId ||
      !store.canEditEdge(id)
    )
      return;
    change({
      ...current.document,
      edges: current.document.edges.map((edge) =>
        edge.id === id
          ? {
              ...edge,
              ...patch,
              ...(patch.label === "" ? { labelPosition: undefined, labelOffset: undefined } : {}),
              ...(patch.appearance
                ? {
                    appearance: { ...edge.appearance, ...patch.appearance },
                  }
                : {}),
            }
          : edge,
      ),
    });
  }, [store.current, store.canEditEdge, change]);
  const removeEdge = (boardId: string, id: string) => {
    const current = store.current.current;
    if (
      !editableRef.current ||
      !current ||
      current.id !== boardId ||
      !store.canEditEdge(id)
    )
      return;
    change({
      ...current.document,
      edges: current.document.edges.filter((edge) => edge.id !== id),
    });
    setSelectedEdge(null);
    setEditingEdge(null);
    workspaceRef.current?.focus({ preventScroll: true });
  };
  const updateEdgeGeometry = useCallback((
    boardId: string,
    id: string,
    patch: BoardEdgeGeometryPatch,
    expected?: BoardEdge,
  ) => {
    const current = store.current.current;
    if (
      !editableRef.current ||
      !current ||
      current.id !== boardId ||
      !store.canEditEdge(id)
    )
      return;
    const edge = current.document.edges.find((item) => item.id === id);
    if (
      !edge ||
      (expected && edgeGeometryKey(edge) !== edgeGeometryKey(expected))
    )
      return;
    const next = {
      ...edge,
      ...patch,
      ...(patch.appearance
        ? { appearance: { ...edge.appearance, ...patch.appearance } }
        : {}),
    };
    if ("source" in patch || "target" in patch) delete next.groupId;
    for (const end of ["source", "target"] as const) {
      const nodeId = patch[end];
      if (!nodeId) continue;
      const node = current.document.nodes.find((item) => item.id === nodeId);
      if (
        !node ||
        !store.canEditNode(nodeId) ||
        next.source === next.target ||
        (node.data.kind === "shape" && node.data.shape?.type === "line")
      ) return;
    }
    const nodeIds = new Set(current.document.nodes.map((node) => node.id));
    if (
      (next.source && !nodeIds.has(next.source)) ||
      (next.target && !nodeIds.has(next.target))
    )
      return;
    change({
      ...current.document,
      edges: current.document.edges.map((item) =>
        item.id === id ? next : item,
      ),
    });
  }, [store.current, store.canEditEdge, store.canEditNode, change]);
  const edgeBoardId = board?.id;
  const renderEdge = useCallback(
    ({ edge: e, source, target }: ReturnType<typeof toBoardFlow>["edges"][number]): BoardFlowEdge => ({
      ...e,
      source,
      target,
      ariaLabel: e.label ? `Стрелка: ${e.label}` : "Стрелка",
      sourceHandle: e.sourceHandle ?? "right",
      targetHandle: e.targetHandle ?? "left",
      selected: e.id === selectedEdge,
      type: "board",
      domAttributes: {
        onKeyDownCapture: (event) => {
          if (
            event.target !== event.currentTarget ||
            event.nativeEvent.isComposing ||
            (event.key !== "Enter" && event.key !== " ")
          )
            return;
          // An explicit keyboard selection must bypass the
          // marquee filter, even when a node is selected.
          event.preventDefault();
          event.stopPropagation();
          selectEdge(e.id);
        },
      },
      data: {
        edge: e,
        inSelection: arrowIds.has(e.id),
        crossesSelection: multipleSelection && !arrowIds.has(e.id) &&
          selectedIds.has(source) !== selectedIds.has(target),
        grouped: !!arrowGroup(e),
        gestureScope: `${workspaceId}:${cameraId}`,
        editable: editable && !workIndex?.edges.has(e.id),
        work: workIndex?.edges.get(e.id),
        editing: editingEdge === e.id,
        onSelect: () => selectEdge(e.id),
        onEdit: () => {
          if (!editable || !store.canEditEdge(e.id)) return;
          selectEdge(e.id);
          setEditingEdge(e.id);
        },
        onFinishEdit: () =>
          setEditingEdge((current) =>
            current === e.id ? null : current,
          ),
        onChange: (patch) => { if (edgeBoardId) updateEdge(edgeBoardId, e.id, patch); },
        onGeometryChange: (patch, expected) => {
          if (edgeBoardId) updateEdgeGeometry(edgeBoardId, e.id, patch, expected);
        },
        onClose: () => {
          setSelectedEdge(null);
          setEditingEdge(null);
          workspaceRef.current?.focus({ preventScroll: true });
        },
      },
    }),
    [selectedEdge, selectEdge, setSelectedEdge, arrowIds, multipleSelection, selectedIds, arrowGroup,
      workspaceId, cameraId, editable, workIndex, editingEdge, store.canEditEdge, edgeBoardId, updateEdge, updateEdgeGeometry],
  );
  const openDialog = (
    kind: NonNullable<typeof dialog>,
    trigger = document.activeElement as HTMLElement | null,
  ) => {
    dialogTrigger.current = trigger;
    setDialog(kind);
  };
  const openNodeSource = useCallback(
    (id: string) => {
      const current = store.current.current;
      if (!current) return;
      const node = current.document.nodes.find((n) => n.id === id);
      const source = node?.data.linkedTableId
        ? current.document.nodes.find(n => n.id === node.data.linkedTableId)
        : node;
      if (source?.data.source && source.data.resultSetId)
        onOpenSource(source.data.source, boardCardLabel(source.data), {
          kind, boardId: current.id, nodeId: source.id, resultSetId: source.data.resultSetId,
        });
    },
    [store.current, kind, onOpenSource],
  );
  const inspectNode = useCallback(
    (id: string, focusHeading = false) => {
      const node = store.current.current?.document.nodes.find(
        (n) => n.id === id,
      );
      if (!node || node.data.kind === "drawing" || node.data.kind === "image" || node.data.kind === "frame" ||
          (!presentation && node.data.kind === "note")) return;
      setTableTarget(undefined);
      setSelected(id);
      selectNodes(new Set([id]));
      setSelectedEdge(null);
      setInspecting(true);
      if (focusHeading)
        requestAnimationFrame(() => {
          workspaceRef.current
            ?.querySelector<HTMLInputElement>(
              ".board-card-heading-fields input",
            )
            ?.focus({ preventScroll: true });
        });
    },
    [store.current, presentation],
  );
  const goToCard = useCallback(
    (id: string) => {
      const current = store.current.current;
      const node = current?.document.nodes.find((n) => n.id === id);
      if (!current || !node) return;
      if (node.data.sourceOnly) {
        if (!editableRef.current || !store.canEditNode(id)) return;
        const { sourceOnly, ...data } = node.data;
        change({
          ...current.document,
          nodes: current.document.nodes.map((n) =>
            n === node ? { ...n, data } : n,
          ),
        });
      }
      inspectNode(id);
      const available = canvasRef.current?.clientWidth ?? 0;
      const sidebar = Math.min(358, available * 0.45);
      const zoom = Math.min(
        1,
        Math.max(0.45, flow.getZoom()),
        available
          ? Math.max(0.2, (available - sidebar - 48) / (node.width ?? 480))
          : 1,
      );
      void flow.setCenter(
        node.position.x + (node.width ?? 480) / 2 + sidebar / (2 * zoom),
        node.position.y + (node.height ?? 300) / 2,
        { zoom, duration: animations ? 220 : 0 },
      );
    },
    [store.current, store.canEditNode, flow, change, inspectNode, animations],
  );
  const placementRef = useRef<StartCardPlacement>(null);
  const startCardPlacement = useCallback<StartCardPlacement>(
    (id, kind, event) => placementRef.current?.(id, kind, event),
    [],
  );
  const createLinkedChart = useCallback(
    (id: string, position?: CanvasPoint) => {
      const current = store.current.current;
      if (
        !current ||
        presentation ||
        !editableRef.current ||
        !store.canEditNode(id)
      )
        return;
      const { nodes } = current.document;
      const original = nodes.find((n) => n.id === id);
      const owner = nodes.find(
        (n) => n.id === (original?.data.linkedTableId ?? id),
      );
      if (!original || !owner || !isChartSource(owner)) return;
      const initial = withBoardResultView(
        resolveChart(original, owner),
        "chart",
        metadata[owner.data.resultSetId ?? ""],
      );
      if (initial.data.view !== "chart") return;
      const chart = initial.data.chart;
      const { width, height } = linkedChartSize;
      const node: BoardNode = {
        id: crypto.randomUUID(),
        type: "artifact",
        width,
        height,
        position: position ?? chartPosition(original, nodes, width, height),
        data: {
          kind: "table",
          view: "chart",
          linkedTableId: owner.id,
          linkedView: original.data.linkedView,
          title:
            (owner.data.title || "График").slice(0, 480) +
            " · " +
            (nodes.filter((n) => n.data.linkedTableId === owner.id).length + 1),
          chart: chart
            ? { ...chart, analysis: chart.analysis ?? {} }
            : undefined,
        },
      };
      const document = { ...current.document, nodes: [...nodes, node] };
      try {
        validateCanvasInsertion(document);
        change(document);
        if (position) {
          selectInserted(new Set([node.id]), null, current.id);
          workspaceRef.current?.focus({ preventScroll: true });
        } else goToCard(node.id);
      } catch (error) {
        notify((error as Error).message, "error");
      }
    },
    [
      store.current,
      store.canEditNode,
      presentation,
      metadata,
      goToCard,
      change,
      notify,
    ],
  );
  const createFilteredTable = useCallback((id: string, position?: CanvasPoint) => {
    const current = store.current.current;
    if (!current || presentation || !editableRef.current || conflictRef.current ||
        !store.canEditNode(id)) return;
    const { nodes } = current.document;
    const original = nodes.find(n => n.id === id);
    if (!original || !isBoardTableCard(original.data)) return;
    const source = original.data.linkedTableId
      ? detachChart(resolveChart(original, nodes.find(n => n.id === original.data.linkedTableId)))
      : original;
    // Keep the result reference and the current layout. Each view owns its
    // filters, formulas and edits, including in an entirely manual table.
    const node: BoardNode = {
      id: crypto.randomUUID(),
      type: "artifact",
      width: source.width,
      height: source.height,
      position: position ?? chartPosition(source, nodes, source.width ?? 480, source.height ?? 300),
      data: {
        ...structuredClone(source.data),
        title: (source.data.title || "Таблица").slice(0, 480) + " · фильтры",
      },
    };
    const document = { ...current.document, nodes: [...nodes, node] };
    try {
      validateCanvasInsertion(document);
      change(document);
      if (position) inspectNode(node.id);
      else goToCard(node.id);
      setTableTarget({ nodeId: node.id, section: "data", addFilter: true });
    } catch (error) {
      notify((error as Error).message, "error");
    }
  }, [store.current, store.canEditNode, presentation, change, inspectNode, goToCard, notify]);
  const inspectTableSettings = useCallback(
    (id: string, section: "columns" | "data", columnId?: string) => {
      inspectNode(id);
      setTableTarget({ nodeId: id, section, columnId });
    },
    [inspectNode],
  );
  const switchView = useCallback(
    (id: string, view: "chart" | "table") => {
      const current = store.current.current;
      if (!current || !editableRef.current || !store.canEditNode(id)) return;
      const nodes = current.document.nodes;
      const original = nodes.find((item) => item.id === id);
      if (!original) return;
      const node = resolveChart(original, nodes.find(n => n.id === original.data.linkedTableId));
      const next = withBoardResultView(
        node,
        view,
        metadata[node.data.resultSetId ?? ""],
        presentation,
        slideSize,
      );
      if (next === node) return;
      change({
        ...current.document,
        nodes: current.document.nodes.map((item) =>
          item.id === id ? compactChart(next) : item,
        ),
      });
      if (!presentation) inspectNode(id);
    },
    [store.current, change, inspectNode, metadata, presentation, slideSize],
  );
  const recordMetadata = useCallback(
    (result: ResultSet) =>
      setMetadata((values) =>
        values[result.id] ? values : { ...values, [result.id]: result },
      ),
    [],
  );
  const splitTable = useCallback((id: string, pages: SlideTablePage[]) => {
    const current = store.current.current;
    if (!current || !editableRef.current || conflictRef.current ||
        !store.canEditNode(id) || boardWork(agentLocks, current.id)) return;
    if (!current.document.nodes.some(node => node.id === id && node.slideId === slideRef.current)) return;
    try {
      change(splitSlideTable(current.document, id, pages));
    } catch (error) {
      notify((error as Error).message, "error");
    }
  }, [store.current, store.canEditNode, agentLocks, change, notify]);
  const frameSurfaces = useMemo(
    () =>
      presentation
        ? frameChildSurfaces(visibleContent?.nodes ?? [], roleColors)
        : undefined,
    [presentation, visibleContent?.nodes, roleColors],
  );
  const selectionInk = (node: BoardNode) => {
    const surface = frameSurfaces?.get(node.id) ?? slide?.background;
    return surface ? presentationColors(surface).text : canvasInk;
  };
  const changeSelectionStyle = (edit: SelectionStyle) => {
    const current = store.current.current;
    if (!current || current.id !== board?.id || !editableRef.current || conflictRef.current ||
        selectionLocked || selection.length < 2 || selectionRef.current !== selectedIds ||
        slideRef.current !== slideId || resizePreview || gesture.current ||
        selection.some(node => !store.canEditNode(node.id))) return;
    const editedTextIds = new Set<string>();
    const nodes = current.document.nodes.map(node => {
      if (!selectedIds.has(node.id) || node.slideId !== slideId || node.data.sourceOnly) return node;
      const next = applySelectionStyle(node, edit, selectionInk(node), slideSize);
      if (next !== node && (node.data.kind === "text" || node.data.kind === "shape") &&
          edit.kind === "text" && (edit.patch.fontFamily || edit.patch.fontSize))
        editedTextIds.add(node.id);
      return next;
    });
    change({ ...current.document, nodes }, true, { editedTextIds });
  };
  const revealTableBottom = useCallback((bounds: DOMRect) => {
    const canvas = canvasRef.current;
    if (!canvas || !bounds.height) return;
    const area = canvas.getBoundingClientRect();
    const tools = canvas.querySelector(".board-tools")?.getBoundingClientRect();
    const bottom = tools && tools.width && tools.right > bounds.left && tools.left < bounds.right
      ? tools.top : area.bottom;
    const overflow = bounds.bottom + 12 - bottom;
    if (overflow <= 0 || !area.height) return;
    const view = flow.getViewport();
    void flow.setViewport({ ...view, y: view.y - overflow });
  }, [flow]);
  const actionContext = useMemo(
    () => ({
      visible,
      boardId: board?.id ?? "",
      editable,
      pendingTextEdit,
      clearTableSelection,
      revealTableBottom: presentation ? undefined : revealTableBottom,
      presentation,
      canvasBackground,
      canvasInk,
      roleColors,
      slideSize: presentation ? slideSize : undefined,
      slideBackground: slide?.background,
      slideGradientEnd: slide?.backgroundGradient?.endColor,
      frameSurfaces,
      canEditNode: store.canEditNode,
      canRemoveNode: store.canRemoveNode,
      layerMove,
      nodeWork: (id: string) => workIndex?.nodes.get(id),
      resizeStart,
      resize,
      startTableDivider,
      fitTableWidth: (id: string, width: number) => fitTableSize(id, "width", width),
      fitTableHeight: (id: string, height: number) => fitTableSize(id, "height", height),
      splitTable,
      shapeTransformStart,
      shapeTransform,
      shapeTransformEnd,
      update,
      textDraft: textDraft && {
        id: textDraft.id,
        onChange: (patch: Pick<BoardArtifactEdit, "text" | "textRuns" | "textStyle">) => {
          const node = fitTextBlock({ ...textDraft, data: { ...textDraft.data, ...patch } }, { slideSize });
          if (!node.data.text?.trim()) {
            setTextDraft(node);
            return;
          }
          setTextDraft(null);
          addText("text", node);
        },
        discard: () => setTextDraft(null),
      },
      textHistory: (redo: boolean) => (redo ? textHistory.current.redo() : textHistory.current.undo()),
      convertNotebookTable,
      remove,
      pendingRemoval: pendingFamily,
      duplicate,
      discuss:
        onDiscussSelection &&
        ((id: string) => {
          selectNodes(new Set([id]));
          setSelected(id);
          setSelectedEdge(null);
          onDiscussSelection();
        }),
      openSource: openNodeSource,
      inspect: inspectNode,
      createLinkedChart,
      createFilteredTable,
      startCardPlacement,
      inspectTableSettings,
      switchView,
      canSwitchView: (data: BoardNodeData) =>
        data.view === "chart" ||
        Boolean(data.visualTable || metadata[data.resultSetId ?? ""]),
      metadata: recordMetadata,
      sourceCapability: recordSourceCapability,
    }),
    [
      board?.id,
      workIndex,
      layerMove,
      visible,
      editable,
      revealTableBottom,
      presentation,
      canvasBackground,
      canvasInk,
      roleColors,
      slideSize,
      slide?.background,
      slide?.backgroundGradient?.endColor,
      frameSurfaces,
      resizeStart,
      resize,
      startTableDivider,
      fitTableSize,
      splitTable,
      shapeTransformStart,
      shapeTransform,
      shapeTransformEnd,
      update,
      textDraft,
      convertNotebookTable,
      remove,
      pendingFamily,
      duplicate,
      onDiscussSelection,
      openNodeSource,
      inspectNode,
      createLinkedChart,
      createFilteredTable,
      startCardPlacement,
      inspectTableSettings,
      recordMetadata,
      recordSourceCapability,
      switchView,
      metadata,
    ],
  );
  const saveState = store.state;
  const sourceLink = (target: EventTarget | null) =>
    target instanceof Element &&
    !target.closest("[data-text-editing=true], [inert]")
      ? target.closest<HTMLElement>(
          ".board-artifact-markdown .md-preview-link[data-miracle-object]",
        )
      : null;
  // The column heading and the mounted canvas are DOM siblings. After
  // switching tabs, the browser sends clipboard events to the tab button.
  const canvasClipboard = useEffectEvent((event: ClipboardEvent) => {
    const { target, clipboardData } = event;
    const workspace = workspaceRef.current;
    const current = store.current.current;
    if (
      event.defaultPrevented || !clipboardData || !active || !workspace ||
      !current || show || dialog || !(target instanceof Element) ||
      workspace.closest("[hidden],[inert]") || nativeBoardClipboardTarget(target)
    ) return;
    if (!workspace.contains(target)) {
      const pane = workspace.closest(".pane-host");
      if (!pane || pane !== target.closest(".pane-host") ||
          !target.closest(".column-heading")) return;
    }
    if (event.type === "copy") {
      try {
        if (
          copyBoardSelection(
            clipboardData,
            current,
            workspaceId,
            selectionRef.current,
            slideId,
          )
        )
          event.preventDefault();
      } catch (error) {
        notify((error as Error).message, "error");
      }
      return;
    }
    if (!editable || store.loading || store.conflict || gesture.current || transferDrag.current)
      return;
    const fragment = readBoardClipboard(clipboardData);
    if (!fragment) {
      const files = clipboardImageFiles(clipboardData);
      if (files.length) {
        event.preventDefault();
        void addImages(files);
      }
      return;
    }
    event.preventDefault();
    if (fragment.workspaceId !== workspaceId) {
      notify("Нельзя вставить блоки из другого проекта.", "error");
      return;
    }
    const canvas = workspaceRef.current
      ?.querySelector(".board-canvas")
      ?.getBoundingClientRect();
    if (!canvas) return;
    const center = slideId
      ? { x: slideSize.width / 2, y: slideSize.height / 2 }
      : flow.screenToFlowPosition({
          x: canvas.left + canvas.width / 2,
          y: canvas.top + canvas.height / 2,
        });
    const previous = lastPaste.current;
    const index =
      previous?.copyId === fragment.copyId &&
      previous.boardId === current.id &&
      previous.slideId === slideId
        ? previous.nextIndex
        : 0;
    try {
      const pasted = pasteBoardFragment(fragment, current, center, index, {
        slideId,
      });
      change(pasted.document);
      selectNodes(pasted.ids);
      setSelected([...pasted.ids][0] ?? null);
      setSelectedEdge(null);
      setInspecting(false);
      lastPaste.current = {
        copyId: fragment.copyId,
        boardId: current.id,
        slideId,
        nextIndex: pasted.nextIndex,
      };
      workspaceRef.current?.focus({ preventScroll: true });
    } catch (error) {
      notify((error as Error).message, "error");
    }
  });
  useEffect(() => {
    if (!active) return;
    const owner = workspaceRef.current?.ownerDocument;
    if (!owner) return;
    owner.addEventListener("copy", canvasClipboard);
    owner.addEventListener("paste", canvasClipboard);
    owner.addEventListener("keydown", pickToolByKey);
    return () => {
      owner.removeEventListener("copy", canvasClipboard);
      owner.removeEventListener("paste", canvasClipboard);
      owner.removeEventListener("keydown", pickToolByKey);
    };
  }, [active]);
  const followSource = (event: React.SyntheticEvent) => {
    const url = sourceLink(event.target)?.dataset.miracleObject;
    const target = url && parseAgentObjectLink(url);
    if (!target) return false;
    event.preventDefault();
    event.stopPropagation();
    const reveal = () => {
      if (!mounted.current) return;
      void openAgentObjectLink(target).catch((error) => {
        if (error instanceof Error && error.name === "AbortError") return;
        notify(
          error instanceof Error
            ? error.message
            : "Не удалось открыть источник.",
          "error",
        );
      });
    };
    if (show) {
      // The window bridge may only switch documents after the modal closes.
      closeShow();
      requestAnimationFrame(reveal);
    } else reveal();
    return true;
  };
  const canShowSlideTools = !!(active && visible && slideMetadataEditable && store.ready &&
    !canvasMode && !hasSelection && !textDraft && !show && !dialog && !toolDrag.picked && !toolDrag.dragging &&
    !toolPreview && !resizePreview && !nodeDrag);
  useEffect(() => {
    if (!canShowSlideTools || selectedSlideBody !== cameraId) setSelectedSlideBody(undefined);
  }, [cameraId, canShowSlideTools, selectedSlideBody]);
  const clearCanvasSelection = () => {
    setSelectedSlideBody(undefined);
    workspaceRef.current?.focus({ preventScroll: true });
    setSelected(null);
    selectNodes(new Set());
    setSelectedEdge(null);
    setInspecting(false);
  };
  const toggleCanvasMode = (mode: "drawing" | "comment") => {
    if (!toolDrag.cancelPick()) return;
    if (mode === "drawing") clearCanvasSelection();
    else {
      workspaceRef.current?.focus({ preventScroll: true });
      setSelectedSlideBody(undefined);
      setInspecting(false);
    }
    setShapePickerOpen(false);
    setCanvasMode(current => current === mode ? undefined : mode);
  };
  const applyDrawing = (stroke?: BoardNode, erased?: Set<string>) => {
    const current = store.current.current;
    if (!current || current.id !== board?.id || !editable || store.conflict || slideId !== slideRef.current) return;
    const { nodes, edges } = current.document;
    try {
      if (stroke) {
        const document = { ...current.document, nodes: [...nodes, stroke] };
        validateCanvasInsertion(document);
        change(document);
      } else if (erased?.size) {
        const removable = new Set(nodes.filter(node =>
          node.slideId === slideId && node.data.kind === "drawing" &&
          erased.has(node.id) && store.canRemoveNode(node.id),
        ).map(node => node.id));
        if (!removable.size) return;
        change({
          ...current.document,
          nodes: reconcileFrameNodes(nodes, nodes.filter(node => !removable.has(node.id))),
          edges: edges.filter(edge =>
            (!edge.source || !removable.has(edge.source)) && (!edge.target || !removable.has(edge.target))),
        });
      }
    } catch (reason) {
      notify((reason as Error).message, "error");
    }
  };
  return (
    <section
      ref={workspaceRef}
      tabIndex={-1}
      onPointerDownCapture={(event) => {
        suppressDragClick.current = false;
        noteEditorPress.current = event.button === 0 && event.target instanceof Element
          ? event.target.closest(".board-note-text [contenteditable=true]")
          : null;
        inactiveTablePress.current = null;
        onActivate?.();
        // A tab switched out while Shift/Cmd/Ctrl was held misses keyup.
        // Reconcile before XYFlow can toggle the node on drag start or click.
        const multiSelectionActive = event.shiftKey || event.metaKey || event.ctrlKey;
        if (flowStore.getState().multiSelectionActive !== multiSelectionActive)
          flowStore.setState({ multiSelectionActive });
        if (!editable || !(event.target instanceof Element)) return;
        const id = event.target.closest<HTMLElement>("[data-canvas-table]")?.dataset.boardCardMenu;
        if (!id) return;
        const grid = event.target.closest<HTMLElement>(".sql-table-grid");
        // AG Grid focuses cells on pointerdown, before the context menu opens.
        if (event.button === 2 && grid &&
            !event.target.closest(".ag-cell-inline-editing, textarea, [contenteditable=true]")) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (event.button || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey ||
            (selectionRef.current.has(id) && selectionRef.current.size === 1)) return;
        // XYFlow selects the node before onNodeDragStart. Remember the state
        // at press time, leaving mousedown available for the whole-card drag.
        inactiveTablePress.current = { id, grid };
        if (grid) event.stopPropagation();
      }}
      onMouseDownCapture={(event) => {
        if (event.button === 0 && inactiveTablePress.current?.grid?.contains(event.target as Node)) {
          event.preventDefault();
          workspaceRef.current?.focus({ preventScroll: true });
          return;
        }
        if (event.button === 0 && sourceLink(event.target)) {
          // Keep the link visible until click. Focusing CodeMirror would
          // immediately switch the line to editable Markdown source.
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (
          event.button !== 0 ||
          !canvasFocusTarget(event.target) ||
          !canvasRef.current?.contains(event.target) ||
          !event.target.closest(
            `.board-artifact-frame,.board-artifact-note,.board-artifact-markdown,.board-node-header,.board-shape-content,.board-text-content,.presentation-artifact,.react-flow__pane,.react-flow__nodesselection-rect,${tableHeaderDragSelector}`,
          )
        )
          return;
        // The drag library can suppress the subsequent click. Prevent the
        // browser's mousedown focus default while leaving the drag listener live.
        event.preventDefault();
        workspaceRef.current?.focus({ preventScroll: true });
      }}
      onClickCapture={(event) => {
        const table = inactiveTablePress.current;
        inactiveTablePress.current = null;
        const editor = noteEditorPress.current;
        noteEditorPress.current = null;
        // A selection released beyond the last glyph can click the common
        // ancestor of the press and release. Keep focus in the note.
        if (editor && event.detail && event.target instanceof Element &&
            event.target !== editor && event.target.contains(editor)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (suppressDragClick.current && event.detail && event.target instanceof Element &&
            event.target.closest("[data-canvas-table], .board-artifact-note")) {
          suppressDragClick.current = false;
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (table?.grid?.contains(event.target as Node) && event.detail) {
          event.preventDefault();
          event.stopPropagation();
          selectNodes(new Set([table.id]));
          setSelected(table.id);
          setSelectedEdge(null);
          return;
        }
        if (followSource(event)) return;
        if (
          canvasFocusTarget(event.target) &&
          canvasRef.current?.contains(event.target)
        )
          workspaceRef.current?.focus({ preventScroll: true });
      }}
      onKeyDownCapture={(event) => {
        if (event.target instanceof Element && event.target.closest(".board-practice")) return;
        if (canvasMode && event.key === "Escape" && !event.nativeEvent.isComposing &&
            event.target instanceof Element && !event.target.closest("[role=dialog],[role=menu],.comment-editor")) {
          event.preventDefault();
          event.stopPropagation();
          setCanvasMode(undefined);
          workspaceRef.current?.focus({ preventScroll: true });
          return;
        }
        if (event.key === "Escape" && selectedSlideBody && (event.target === workspaceRef.current ||
            (event.target instanceof Element && event.target.closest(".slide-tools-layer") &&
              !event.target.closest("input,textarea,[role=dialog],[role=menu]")))) {
          event.preventDefault();
          event.stopPropagation();
          clearCanvasSelection();
          return;
        }
        // The grid, its floating toolbar and the canvas can all own focus.
        // Handle Escape before XYFlow can deselect the node on the same key.
        const target = event.target;
        if (
          event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing &&
          active && !show && !dialog && !gesture.current && !multipleSelection &&
          selectedNode && isBoardTableCard(selectedNode.data) &&
          target instanceof Element &&
          (target === workspaceRef.current || (canvasRef.current?.contains(target) &&
            (target.matches(".react-flow__node.selected") ||
              target.closest(".board-artifact-selected[data-canvas-table], .table-format-layer")))) &&
          !target.closest("input,textarea,select,[role=combobox],[contenteditable],.ag-cell-inline-editing,[role=dialog],[role=menu]")
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) (clearTableSelection.current ?? clearCanvasSelection)();
          return;
        }
        const history = colorHistoryShortcut(event);
        if (
          history && active && !show && !dialog &&
          event.target instanceof Element && !event.target.closest('[role="dialog"],.image-tools-layer,.image-appearance-controls')
        ) {
          event.preventDefault();
          event.stopPropagation();
          store[history]();
          return;
        }
        if (
          event.key === "Enter" &&
          !event.nativeEvent.isComposing &&
          !event.repeat
        )
          followSource(event);
      }}
      onFocusCapture={(event) => {
        if (!workspaceRef.current?.contains(event.target)) return;
        onActivate?.();
      }}
      onKeyDown={(e) => {
        const target = e.target as HTMLElement;
        if (
          e.defaultPrevented ||
          e.nativeEvent.isComposing ||
          !active ||
          !workspaceRef.current?.contains(e.target as Node) ||
          target.closest("input,textarea,select,[role=combobox],[contenteditable=true]")
        )
          return;
        if (e.key === "Escape" && selectedEdge && !editingEdge && !show && !dialog) {
          e.preventDefault();
          e.stopPropagation();
          setSelectedEdge(null);
          workspaceRef.current?.focus({ preventScroll: true });
          return;
        }
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey &&
          e.key.toLowerCase() === "s" && editable && !dialog && !show &&
          !gesture.current && !store.loading && !store.conflict) {
          e.preventDefault();
          void store.save();
          return;
        }
        if (
          !show &&
          !dialog &&
          !gesture.current &&
          !store.conflict &&
          e.key === "Enter" &&
          !e.shiftKey &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          selectionRef.current.size === 1 &&
          (target === workspaceRef.current ||
            target.matches(".react-flow__node.selected"))
        ) {
          const selectedCard = canvasRef.current?.querySelector(
            ".board-artifact-selected",
          );
          if (requestCanvasTextEdit(selectedCard)) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
        }
        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          const node = target.closest(".react-flow__node");
          const card =
            node?.querySelector<HTMLElement>("[data-board-card-menu]") ??
            ((target === workspaceRef.current || target.closest(".react-flow__nodesselection-rect")) &&
              selectionRef.current.size
              ? canvasRef.current?.querySelector<HTMLElement>(
                  ".react-flow__node.selected [data-board-card-menu]",
                )
              : null);
          if (card) {
            e.preventDefault();
            e.stopPropagation();
            const anchor =
              target.closest(".board-sql-table") && card.contains(target)
                ? target
                : card;
            const bounds = anchor.getBoundingClientRect();
            anchor.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                button: 2,
                clientX: bounds.left + 12,
                clientY: bounds.top + 12,
              }),
            );
          }
          return;
        }
        if (target.closest(".board-sql-table")) return;
        if (multipleSelection && editable && !show && !dialog && !store.loading &&
            (e.ctrlKey || e.metaKey) && !e.altKey &&
            (e.code === "KeyG" || /^[gп]$/i.test(e.key))) {
          e.preventDefault();
          if (!e.repeat) setGrouped(!e.shiftKey);
          return;
        }
        if (
          presentation &&
          slide &&
          !show &&
          !dialog &&
          !gesture.current &&
          !store.loading &&
          !store.conflict &&
          !e.altKey &&
          !target.closest(
            '[role="dialog"],[role="menu"],[role="listbox"],[role="textbox"],[contenteditable]:not([contenteditable=false])',
          )
        ) {
          if (
            (e.ctrlKey || e.metaKey) &&
            !e.shiftKey &&
            (e.code === "KeyM" || e.key.toLowerCase() === "m") &&
            editable &&
            board &&
            !boardWork(agentLocks, board.id) &&
            (board.document.slides?.length ?? 0) < PRESENTATION_MAX_SLIDES
          ) {
            e.preventDefault();
            if (!e.repeat) createSlide();
            return;
          }
          if (!e.ctrlKey && !e.metaKey) {
            if (
              !e.shiftKey && slideMetadataEditable && !transferDrag.current &&
              (e.code === "KeyG" || /^[gп]$/i.test(e.key))
            ) {
              e.preventDefault();
              if (!e.repeat) {
                const grid = slideGridSettings(slide.grid);
                const visible = !grid.visible;
                updateSlide(slide.id, { grid: { ...grid, visible, snap: visible } });
              }
              return;
            }
            if (e.shiftKey && e.key === "F5") {
              e.preventDefault();
              if (!e.repeat) void startShow(target);
              return;
            }
            if (!e.shiftKey && (e.key === "PageUp" || e.key === "PageDown")) {
              const slides = board?.document.slides ?? [];
              const index = slides.findIndex((item) => item.id === slide.id);
              const next = slides[index + (e.key === "PageDown" ? 1 : -1)];
              e.preventDefault();
              if (next) selectSlide(next.id);
              return;
            }
          }
        }
        // Handle deletion on keydown in the focused canvas. XYFlow's global
        // pressed-key state can miss a quick press or delete edges separately.
        if (
          editable && !show && !dialog &&
          !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
          (e.key === "Backspace" || e.key === "Delete" || e.code === "Backspace")
        ) {
          // Arrow controls can retain focus after dragging an endpoint,
          // editing a label, or closing an appearance menu.
          const edgeControl = selectedEdge && !editingEdge && target.matches(
            ".board-edge-toolbar button, .board-edge-endpoint, .board-edge-bend, .board-edge-label[data-selected]",
          );
          if (
            gesture.current || transferDrag.current || resizePreview ||
            store.loading || store.conflict ||
            (!edgeControl && (!canvasFocusTarget(target) || target.closest(".nokey"))) ||
            target.closest(
              "[role=dialog],[role=menu],[role=listbox],[contenteditable]:not([contenteditable=false])",
            )
          ) return;
          const ids = [...selectionRef.current].filter((id) =>
            store.canRemoveNode(id),
          );
          if (ids.length) {
            if (ids.some((id) => pinnedGroups.has(groups.get(id) ?? ""))) return;
            e.preventDefault();
            flowStore.setState({ nodesSelectionActive: false });
            onNodesChange(ids.map((id) => ({ type: "remove", id })));
          } else if (selectedEdge && board && store.canEditEdge(selectedEdge)) {
            e.preventDefault();
            removeEdge(board.id, selectedEdge);
          }
        } else if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.nativeEvent.isComposing) {
          const key = /^[a-z]$/i.test(e.key) ? `Key${e.key.toUpperCase()}` : e.code;
          if (key === "KeyZ") {
            e.preventDefault();
            if (e.shiftKey) store.redo();
            else store.undo();
          } else if (e.ctrlKey && key === "KeyY") {
            e.preventDefault();
            store.redo();
          }
        }
      }}
      className={`board-workspace${presentation ? " presentation-workspace" : ""}${hasSelection ? " board-has-selection" : ""}${nodeDrag === "copy" ? " board-copy-dragging" : ""}`}
      style={{ "--board-card-surface": canvasBackground ?? boardSurface(theme) } as CSSProperties}
      aria-label={
        documentId && board
          ? board.name
          : presentation
            ? "Презентация"
            : "Аналитическая доска"
      }
    >
      {store.parkedDrafts.length > 0 && !store.missing && (
        <div className="board-agent-recovery" role="status">
          <span>
            Агент занял блок с вашим черновиком. Черновик сохранён отдельно;
            остальные блоки доступны.
          </span>
          <button
            onClick={() => downloadDraft("board-drafts.json", store.parkedDrafts)}
          >
            Скачать черновики
          </button>
          <button
            onClick={() =>
              void store
                .create(
                  `${board?.name || "Доска"} — черновик`,
                  store.parkedDrafts.at(-1)!.document,
                )
                .then(openCreated)
                .catch((error) => notify(error.message, "error"))
            }
          >
            Открыть последний как копию
          </button>
        </div>
      )}
      {store.missing ? (
        <div className="board-conflict" role="alert">
          <span>
            {presentation
              ? "Исходная презентация больше недоступна."
              : "Исходная доска больше недоступна."}{" "}
            Сохраните локальный черновик как копию или скачайте его.
          </span>
          <button onClick={() => openDialog("copy")}>Сохранить копию</button>
          <button onClick={() => {
            const snapshot = store.current.current;
            if (!snapshot) return;
            try {
              downloadDraft(`${snapshot.name} — черновик.json`, {
                ...snapshot,
                parkedDrafts: store.parkedDrafts,
              });
              store.finishMissingRecovery(snapshot, "archive");
            } catch (error) {
              notify((error as Error).message, "error");
            }
          }}>
            Скачать черновик и закрыть
          </button>
        </div>
      ) : store.conflict && (
        <div className="board-conflict" role="alert">
          <span>
            {presentation
              ? "Презентация изменена в другой вкладке."
              : "Доска изменена в другой вкладке."}{" "}
            Ваш черновик сохранён локально.
          </span>
          <button onClick={() => openDialog("copy")}>Сохранить копию</button>
          <button onClick={() => void store.reload()}>
            Загрузить серверную
          </button>
        </div>
      )}
      {toolPreview && toolPreview !== "aim" && (
        <CanvasToolPreview {...toolPreview} {...registryHandle.current.toolAppearance!()} />
      )}
      {previewNodes &&
        transferDrag.current &&
        !transferDrag.current.cancelled && (
          <CanvasDragOverlay
            source={canvasRef.current}
            nodes={previewNodes.filter((node) =>
              transferDrag.current!.ids.has(node.id),
            )}
            origin={transferDrag.current.origin}
            viewport={transferDrag.current.viewport}
          />
        )}
      <div className="board-body">
        {slide && canvasDots}
        {board && slide && (
          <PresentationSlides
            key={board.id}
            boardId={board.id}
            document={board.document}
            onUseTemplate={board.document.isTemplate && editable && !store.conflict
              ? trigger => openDialog("new", trigger)
              : undefined}
            presentationActions={
              <>
                <button
                  className="board-tools-icon presentation-show-button"
                  data-shortcut="Shift+F5"
                  aria-keyshortcuts="Shift+F5"
                  aria-label="Начать показ"
                  disabled={!canStartShow}
                  onClick={(event) => void startShow(event.currentTarget)}
                >
                  <ProjectorScreen size={18} aria-hidden="true" />
                </button>
                <button
                  className="board-tools-icon"
                  title="Режим ведущего"
                  aria-label="Режим ведущего"
                  disabled={!canStartShow}
                  onClick={(event) => void startShow(event.currentTarget, true)}
                >
                  <PresentationChart size={18} aria-hidden="true" />
                </button>
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <button
                      ref={exportTrigger}
                      className="board-tools-icon"
                      aria-label="Экспорт презентации"
                      title={exporting ? "Подготовка файла…" : "Экспорт презентации"}
                      disabled={exporting || store.loading}
                    >
                      <DownloadSimple size={18} aria-hidden="true" />
                    </button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content className="dropdown-menu" align="end" sideOffset={6}>
                      {(
                        [
                          // ["pptx", "PowerPoint (.pptx)"],
                          ["pdf", "Печать / PDF"],
                          ["html", "Автономная презентация (.html)"],
                          ["png", "Текущий слайд (.png)"],
                        ] as const
                      ).map(([format, label]) => (
                        <DropdownMenu.Item
                          key={format}
                          disabled={format !== "png" && !board.document.slides?.some((item) => !item.skipped)}
                          onSelect={() => void exportDeck(format)}
                        >
                          {label}
                        </DropdownMenu.Item>
                      ))}
                      {editable && !store.conflict && (
                        <>
                          <DropdownMenu.Separator />
                          <DropdownMenu.Item
                            onSelect={() => openDialog("template", exportTrigger.current)}
                          >
                            Сохранить как шаблон
                          </DropdownMenu.Item>
                        </>
                      )}
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              </>
            }
            selected={slide}
            structureEditable={
              editable && !store.conflict && !boardWork(agentLocks, board.id)
            }
            metadataEditable={slideMetadataEditable}
            deletionEditable={
              editable &&
              !store.conflict &&
              !slideDeletionWork(agentLocks, board.id, slide.id, board.document)
            }
            agentLocks={agentLocks}
            onSelect={selectSlide}
            onAdd={() => createSlide()}
            templates={store.list.filter(item => item.isTemplate)}
            onInsertTemplateSlide={(template, id) => {
              slideMutation(document => {
                const result = insertTemplateSlide(document, slide.id, template, id);
                return { document: result.document, selection: result.slide.id };
              });
            }}
            onDuplicate={createSlide}
            onUpdate={updateSlide}
            onRemove={deleteSlide}
            onReorder={reorderSlide}
          />
        )}
        <div
          ref={canvasRef}
          className="board-canvas"
          data-canvas-mode={canvasMode}
          data-board-revision={store.hasChanges || store.conflict || resizePreview || nodeDrag
            ? undefined : board?.revision}
          data-dragging-nodes={!!nodeDrag || toolDrag.dragging || !!toolDrag.picked || !!toolPreview || undefined}
          data-placing-tool={!!toolPreview || canDrawTool(toolDrag.picked) || undefined}
          data-custom-background={canvasColors ? roleColors.background : undefined}
          style={canvasColors ? {
            "--xy-background-color": canvasBackground,
            "--canvas-text": canvasColors.text,
            "--canvas-muted": canvasColors.muted,
            "--canvas-border": canvasColors.grid,
            "--canvas-accent": canvasColors.accent,
          } as CSSProperties : undefined}
          onDragOver={(e) => {
            if (
              editable &&
              (!registry || store.ready) &&
              (e.dataTransfer.types.includes("application/x-miracle-result") ||
                (!presentation &&
                  e.dataTransfer.types.includes(NOTEBOOK_OUTPUT_MIME)) ||
                e.dataTransfer.types.includes("Files"))
            ) {
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
            }
          }}
          onDrop={(e) => {
            const output = readOutputDrag(e.dataTransfer);
            if (output && !presentation && editable) {
              e.preventDefault();
              const point = flow.screenToFlowPosition({
                x: e.clientX,
                y: e.clientY,
              });
              void insertNotebookOutput(output, point).catch((error) =>
                notify((error as Error).message, "error"),
              );
              return;
            }
            if (e.dataTransfer.files?.length && editable) {
              e.preventDefault();
              void addImages(
                Array.from(e.dataTransfer.files),
                flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }),
              );
              return;
            }
            const raw = e.dataTransfer.getData("application/x-miracle-result");
            if (!raw || !editable) return;
            e.preventDefault();
            try {
              const result = JSON.parse(raw) as ResultSet;
              if (
                typeof result.id !== "string" ||
                !Array.isArray(result.columns) ||
                typeof result.source?.sql !== "string"
              )
                throw new Error("Некорректный результат запроса.");
              const point = flow.screenToFlowPosition({
                x: e.clientX,
                y: e.clientY,
              });
              if (registry && !store.ready)
                throw new Error("Дождитесь загрузки документа.");
              const insertion = registry
                ? insertCanvasResult(
                    result,
                    registryHandle.current!.destination(),
                    point,
                  )
                : addResult(result, point);
              void insertion.catch((error) => notify(error.message, "error"));
            } catch (error) {
              notify((error as Error).message, "error");
            }
          }}
        >
          {board ? (
            <BoardActions.Provider value={actionContext}>
              <BoardFlow
                id={flowId}
                gestureScope={`${workspaceId}:${cameraId}`}
                presentation={presentation}
                colorMode={scheme}
                nodes={renderedBoard.nodes}
                scene={{
                  movePreview,
                  scope: windowed ? cameraId ?? undefined : undefined,
                  graph: renderedBoard,
                  selection: selectedIds,
                  selectedEdge,
                  renderEdge,
                }}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                onNodesChange={onNodesChange}
                onEdgesChange={(changes: EdgeChange<BoardFlowEdge>[]) => {
                  if (!presentation && marqueeStart.current && changes.every(c => c.type === "select")) return;
                  const selection = [...changes]
                    .reverse()
                    .find((item) => item.type === "select" && item.selected);
                  // Marquee selection also reports links between selected nodes.
                  // Keep that node group; an explicit edge click selects it below.
                  if (
                    selection?.type === "select" &&
                    !selectionRef.current.size
                  ) {
                    setSelectedEdge(selection.id);
                    setSelected(null);
                    selectNodes(new Set());
                  } else if (
                    changes.some(
                      (item) =>
                        item.type === "select" &&
                        !item.selected &&
                        item.id === selectedEdge,
                    )
                  )
                    setSelectedEdge(null);
                  const current = store.current.current;
                  if (
                    editableRef.current &&
                    current?.id === board.id &&
                    changes.some((c) => c.type === "remove")
                  )
                    change({
                      ...current.document,
                      edges: current.document.edges.filter(
                        (edge) =>
                          !changes.some(
                            (item) =>
                              item.type === "remove" &&
                              item.id === edge.id &&
                              store.canEditEdge(edge.id),
                          ),
                      ),
                    });
                }}
                onConnect={(connection) => {
                  // XYFlow may emit a pending drop after Escape or window blur.
                  if (presentation || flowStore.getState().connection.inProgress)
                    connect(connection);
                }}
                connectionMode={ConnectionMode.Loose}
                connectOnClick={presentation}
                isValidConnection={(connection) =>
                  connection.source !== connection.target &&
                  store.canEditNode(connection.source) &&
                  store.canEditNode(connection.target)
                }
                onSelectionContextMenu={(event, nodes) => {
                  // XYFlow puts a transparent drag surface above marquee selections.
                  // Forward the click to the selected card underneath it.
                  const canvas = canvasRef.current;
                  if (!canvas || !editable || !nodes.length) return;
                  const { clientX, clientY } = event;
                  const card = canvas.ownerDocument.elementsFromPoint(clientX, clientY)
                    .find(element => canvas.contains(element) &&
                      element.matches(".react-flow__node.selected [data-board-card-menu]"))
                    ?? canvas.querySelector(".react-flow__node.selected [data-board-card-menu]");
                  if (!card) return;
                  event.preventDefault();
                  card.dispatchEvent(new MouseEvent("contextmenu", {
                    bubbles: true, cancelable: true, button: 2, clientX, clientY,
                  }));
                }}
                onNodeContextMenu={(event, node) => {
                  if (
                    (node.type === "artifact" && isBoardTableCard(node.data)) ||
                    !(event.target instanceof Element) ||
                    !event.target.closest("[data-board-card-menu]")
                  )
                    return;
                  setSelected(node.id);
                  if (!selectionRef.current.has(node.id)) selectNodes(new Set([node.id]));
                  setSelectedEdge(null);
                }}
                onNodeClick={(event, node) => {
                  if (node.type !== "artifact") return;
                  if (selectionRef.current.has(node.id)) setSelected(node.id);
                  setSelectedEdge(null);
                  if (!presentation && (node.data.kind === "image" || node.data.kind === "drawing" ||
                      node.data.kind === "text" || node.data.kind === "shape")) {
                    if (canvasFocusTarget(event.target)) {
                      setInspecting(false);
                      workspaceRef.current?.focus({ preventScroll: true });
                    }
                    return;
                  }
                  if (
                    presentation ||
                    node.data.kind === "frame"
                  ) {
                    if (
                      presentation &&
                      event.target instanceof Element &&
                      event.target.closest(
                        "[data-slide-table] .board-sql-table",
                      )
                    )
                      return;
                    if (!presentation && !canvasFocusTarget(event.target))
                      return;
                    // Some pointer adapters emit a click after drag-end. Keep
                    // the drag selection without opening editing for that click.
                    if (suppressDragClick.current) {
                      suppressDragClick.current = false;
                      return;
                    }
                    if (event.shiftKey || event.metaKey || event.ctrlKey) {
                      setInspecting(false);
                      return;
                    }
                    workspaceRef.current?.focus({ preventScroll: true });
                    if (selectionRef.current.size > 1 &&
                        selectionRef.current.has(node.id) &&
                        visibleContent?.nodes.some(item => item.id === node.id && item.groupId)) {
                      setInspecting(false);
                      return;
                    }
                    setTableTarget(undefined);
                    setSelected(node.id);
                    selectNodes(new Set([node.id]));
                  }
                }}
                onNodeDoubleClick={(event, node) => {
                  if (node.type !== "artifact" ||
                      (node.data.kind !== "image" && node.data.kind !== "function-plot") ||
                      !editable || !store.ready || store.conflict || !store.canEditNode(node.id) ||
                      show || dialog || gesture.current || transferDrag.current ||
                      event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
                      !(event.target instanceof Element)) return;
                  if (node.data.kind === "function-plot") {
                    if (event.target.closest(".react-flow__resize-control, .react-flow__handle")) return;
                    event.preventDefault();
                    event.stopPropagation();
                    inspectNode(node.id);
                    return;
                  }
                  // On slides the content ignores pointer events, so the article
                  // receives the double-click. Exclude resize and rotation handles.
                  const card = event.target.closest(".board-artifact-image");
                  if (!card?.querySelector(".board-image-window") ||
                      (event.target !== card && !event.target.closest(".board-node-body"))) return;
                  event.preventDefault();
                  event.stopPropagation();
                  selectNodes(new Set([node.id]));
                  setSelected(node.id);
                  setSelectedEdge(null);
                  setCropRequest(node.id);
                }}
                onNodeDragStart={(event, node) => {
                  startNodeDrag();
                  // XYFlow has already collected its drag items. Drop the
                  // temporary selection before it can activate the grid or
                  // paint resize handles. Keep existing and group selections.
                  if (inactiveTablePress.current?.id === node.id &&
                      selectionRef.current.size === 1 && selectionRef.current.has(node.id)) {
                    selectNodes(new Set());
                    setSelected(null);
                  }
                  // A header button can have focus when the drag starts.
                  // Undo should move the card back, not change a cell.
                  if (canvasFocusTarget(event.target) ||
                      (node.type === "artifact" && isBoardTableCard(node.data)))
                    workspaceRef.current?.focus({ preventScroll: true });
                }}
                onSelectionStart={() => {
                  const rect = flowStore.getState().userSelectionRect;
                  marqueeStart.current = rect ? { x: rect.startX, y: rect.startY } : null;
                }}
                onSelectionEnd={event => {
                  const start = finishMarquee();
                  if (!start) return;
                  const end = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
                  if (!presentation) {
                    const ids = marqueeSelection(renderedBoard.nodes, start, end);
                    selectNodes(ids);
                    setSelected(ids.values().next().value ?? null);
                    setSelectedEdge(null);
                    // The pane sets this flag from its raw hit list after
                    // onSelectionEnd. The final pointer can be outside that hit list.
                    if (!ids.size) queueMicrotask(() => {
                      const state = flowStore.getState();
                      if (state.nodesSelectionActive && !state.userSelectionActive && !selectionRef.current.size)
                        flowStore.setState({ nodesSelectionActive: false });
                    });
                  }
                  if (selectionRef.current.size < 2) return;
                  const inside = (p: CanvasPoint) =>
                    p.x >= Math.min(start.x, end.x) && p.x <= Math.max(start.x, end.x) &&
                    p.y >= Math.min(start.y, end.y) && p.y <= Math.max(start.y, end.y);
                  for (const edge of visibleContent?.edges ?? []) {
                    if (edge.groupId || (!edge.sourcePoint && !edge.targetPoint)) continue;
                    if ((edge.sourcePoint ? inside(edge.sourcePoint) : selectionRef.current.has(edge.source!)) &&
                        (edge.targetPoint ? inside(edge.targetPoint) : selectionRef.current.has(edge.target!)))
                      looseArrows.current.add(edge.id);
                  }
                }}
                onSelectionDragStart={startNodeDrag}
                onNodeDragStop={() => {
                  inactiveTablePress.current = null;
                  finishNodeDrag();
                }}
                onSelectionDragStop={finishNodeDrag}
                onEdgeClick={(_, edge) => {
                  const group = edge.data && arrowGroup(edge.data.edge);
                  const member = group && visibleContent?.nodes.find(node => node.groupId === group);
                  if (!member) return selectEdge(edge.id);
                  setSelectedEdge(null);
                  setSelected(member.id);
                  selectNodes(new Set([member.id]));
                }}
                onPaneClick={event => {
                  clearCanvasSelection();
                  if (!slide || !cameraId || !slideMetadataEditable || event.button !== 0 || event.detail > 1 ||
                      event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || toolDrag.picked ||
                      toolDrag.dragging || flowStore.getState().connection.inProgress) return;
                  const point = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
                  if (point.x >= 0 && point.x < slideSize.width && point.y >= 0 && point.y < slideSize.height)
                    setSelectedSlideBody(cameraId);
                }}
                onDoubleClick={(event) => {
                  if (
                    !editable || !store.ready || store.conflict || dialog ||
                    event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
                    !(event.target instanceof Element) ||
                    !event.target.matches(".react-flow__pane:not(.draggable):not(.dragging)") ||
                    flowStore.getState().connection.inProgress
                  ) return;
                  const point = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
                  if (presentation && (
                    !slide || point.x < 0 || point.x >= slideSize.width ||
                    point.y < 0 || point.y >= slideSize.height
                  )) return;
                  event.preventDefault();
                  if (flowStore.getState().connectionClickStartHandle)
                    flowStore.setState({ connectionClickStartHandle: null });
                  setTextDraft(createTextDraft(point, slide));
                }}
                onMove={() => {
                  if (toolPointer.current) previewTool(toolPointer.current);
                }}
                onMoveEnd={(_, viewport) => {
                  if (
                    cameraId &&
                    store.current.current?.id === board.id &&
                    slideId === slideRef.current
                  )
                    saveBoardViewport(workspaceId, cameraId, viewport);
                }}
                nodesDraggable={editable}
                autoPanOnNodeDrag={!transferDrag.current}
                nodesConnectable={editable}
                elevateNodesOnSelect={false}
                elevateEdgesOnSelect={false}
                elementsSelectable
                selectionOnDrag
                selectionKeyCode={null}
                multiSelectionKeyCode={
                  active ? ["Shift", "Meta", "Control"] : null
                }
                panActivationKeyCode={active ? undefined : null}
                zoomActivationKeyCode={active ? undefined : null}
                panOnDrag={[1, 2]}
                panOnScroll
                translateExtent={slide ? slidePanExtent : undefined}
                zoomOnDoubleClick={false}
                deleteKeyCode={null}
                minZoom={presentation ? 0.01 : 0.15}
                maxZoom={2}
                defaultViewport={initialViewport}
                proOptions={{ hideAttribution: true }}
              >
                {slide && (
                  <ViewportPortal>
                    <div
                      className="presentation-slide-background"
                      aria-hidden="true"
                      style={{
                        width: slideSize.width,
                        height: slideSize.height,
                        background: presentationBackground(slide),
                      }}
                    />
                    {slide.grid?.visible && (
                      <PresentationGridOverlay grid={slide.grid} size={slideSize} />
                    )}
                  </ViewportPortal>
                )}
                {guides.length > 0 && <AlignmentGuides guides={guides} />}
                {toolPreview && toolPreview !== "aim" && <AlignmentGuides guides={toolPreview.guides} />}
                {!presentation && visible && editable && !store.conflict && !dialog && (
                  <CardPlacement
                    key={board.id}
                    active={active}
                    nodes={visibleContent!.nodes}
                    tables={tables}
                    ref={placementRef}
                    canvas={registryHandle}
                    onPlace={(id, kind, position) => {
                      if (kind === "chart") createLinkedChart(id, position);
                      else createFilteredTable(id, position);
                    }}
                  />
                )}
                {active && !presentation && (
                  <MarqueeOutlines nodes={renderedBoard.nodes} edges={visibleContent!.edges} />
                )}
                {active && (canResize || (!presentation && resizeMembers.length > 1)) && !previewNodes && (
                  <GroupResize
                    key={JSON.stringify([...selectedIds])}
                    ref={groupAnchor}
                    readOnly={!canResize}
                    source={board.document}
                    members={resizeMembers}
                    dragAnchor={!presentation && (nodeDrag === "move" || nodeDrag === "copy") ? selection[0] : undefined}
                    edges={arrows}
                    preview={setResizePreview}
                    commit={next => {
                      if (store.current.current?.document !== board.document ||
                          gesture.current || conflictRef.current) return;
                      try {
                        const fitted = {
                          ...next,
                          nodes: next.nodes.map(node => resizeIds.has(node.id) ? fitTextBlock(node, { slideSize }) : node),
                        };
                        validateCanvasInsertion(fitted);
                        change(fitted);
                      } catch (error) {
                        notify((error as Error).message, "error");
                      }
                    }}
                  />
                )}
                {!slide && canvasDots}
                <Controls showInteractive={false} showFitView={false}>
                  {!slide && (
                    <ControlButton className="react-flow__controls-fitview"
                      disabled={emptyBoard}
                      aria-label="Вписать доску в окно" title="Вписать доску в окно" onClick={fitBoard}>
                      <CornersOut />
                    </ControlButton>
                  )}
                </Controls>
                {windowed ? <BoardMiniMap nodes={renderedBoard.nodes} dragging={!!nodeDrag} /> : !presentation && (
                  <MiniMap
                    position="top-right"
                    style={{ width: 120, height: 75 }}
                    pannable
                    zoomable
                    nodeColor="var(--board-border)"
                    maskColor="color-mix(in srgb, var(--board-bg) 72%, transparent)"
                  />
                )}
              </BoardFlow>
              {active && visible && editable && !show && !dialog && !previewNodes && !resizePreview &&
                selection.length > 1 && (
                <GroupToolbar
                  key={JSON.stringify([cameraId, canResize, ...selectedIds])}
                  anchor={groupAnchor}
                  nodes={selection}
                  ink={selectionInk}
                  change={changeSelectionStyle}
                  onInspect={canInspectSelected ? () => setInspecting(value => !value) : undefined}
                  inspecting={canInspectSelected && inspecting}
                  onAlign={alignSelection}
                  onGroup={setGrouped}
                  onTransfer={!presentation && registry ? () => {
                    const current = store.current.current;
                    if (!current || current.id !== board.id) return;
                    const fragment = createBoardFragment(current, workspaceId, selectionRef.current);
                    if (fragment) registry.transfer(fragment);
                  } : undefined}
                  canGroup={canGroup}
                  canUngroup={canUngroup}
                  locked={selectionLocked}
                />
              )}
              {slide && canShowSlideTools && selectedSlideBody === cameraId && (
                <SlideTools key={slide.id} slide={slide} onChange={patch => updateSlide(slide.id, patch)} />
              )}
              {selectedFrame && visibleContent && (
                <FrameTools
                  key={JSON.stringify([cameraId, selectedFrame.id])}
                  node={selectedFrame}
                  nodes={visibleContent.nodes}
                  canEdit={store.canEditNode}
                  change={next => commitToolEdit({ source: selectedFrame, next })}
                />
              )}
              {selectedImage?.data.image && (
                <ImageTools
                  key={JSON.stringify([cameraId, selectedImage.id, selectedImage.data.image.id])}
                  node={selectedImage}
                  image={selectedImage.data.image}
                  cropRequested={cropRequest === selectedImage.id}
                  preview={setImagePreview}
                  onError={message => notify(message, "error")}
                  commit={commitToolEdit}
                />
              )}
              {!presentation && visible && editable && !canvasMode && board.revision === 1 && emptyBoard && (
                <BoardGuide key={board.id} workspace={workspaceRef} />
              )}
            </BoardActions.Provider>
          ) : (
            <div className="board-canvas-empty board-collection-empty">
              {store.loading ? (
                <strong role="status">
                  {presentation ? "Загрузка презентаций…" : "Загрузка досок…"}
                </strong>
              ) : emptyCollection ? (
                <>
                  {presentation ? (
                    <ProjectorScreen
                      size={36}
                      weight="light"
                      aria-hidden="true"
                    />
                  ) : (
                    <PresentationChart
                      size={36}
                      weight="light"
                      aria-hidden="true"
                    />
                  )}
                  <h2>
                    {editable
                      ? presentation
                        ? "Создайте первую презентацию"
                        : "Создайте первую доску"
                      : presentation
                        ? "Пока нет презентаций"
                        : "Пока нет досок"}
                  </h2>
                  <p>
                    {editable
                      ? presentation
                        ? "Соберите графики и заметки на слайдах, чтобы показать результаты анализа."
                        : "Создайте доску в проводнике проекта."
                      : "Здесь появятся материалы рабочего пространства."}
                  </p>
                  {presentation && editable && (
                    <button
                      className="board-empty-create"
                      onClick={() => openDialog("new")}
                    >
                      <Plus size={16} aria-hidden="true" />
                      Создать презентацию
                    </button>
                  )}
                </>
              ) : store.list.length > 0 &&
                store.state !== "Не удалось загрузить" ? (
                <>
                  <strong>
                    {presentation ? "Выберите презентацию" : "Выберите доску"}
                  </strong>
                  <p>Откройте нужный документ в проводнике проекта.</p>
                </>
              ) : (
                <>
                  <strong role="alert">
                    {presentation
                      ? "Не удалось загрузить презентации"
                      : "Не удалось загрузить доски"}
                  </strong>
                  <p>Обновите страницу и попробуйте снова.</p>
                </>
              )}
            </div>
          )}
          {board && (
            <span className="board-screen-reader-status" role="status">{saveState}</span>
          )}
          {board && active && visible && visibleContent && !show && !dialog && canvasMode !== "drawing" && (
            <CanvasComments
              key={cameraId}
              canvas={canvasRef}
              board={board}
              slide={slide}
              slideSize={slideSize}
              nodes={visibleContent.nodes}
              edges={visibleContent.edges}
              selection={selectedIds}
              edgeId={selectedEdge}
              enabled={canvasMode === "comment"}
              finish={() => setCanvasMode(undefined)}
              restore={() => workspaceRef.current?.focus({ preventScroll: true })}
            />
          )}
          {board && canvasMode === "drawing" && visibleContent && (
            <DrawingTools
              key={cameraId}
              ink={slide ? presentationColors(slide.background).text : canvasInk}
              nodes={visibleContent.nodes}
              slideId={slideId}
              bounds={slide && slideSize}
              canErase={store.canRemoveNode}
              onDraw={node => applyDrawing(node)}
              onErase={ids => applyDrawing(undefined, ids)}
              onExit={() => toggleCanvasMode("drawing")}
            />
          )}
          {board && (
            <div className="board-tools-dock nodrag nopan nowheel nokey">
              <div
                className="board-tools"
                role="toolbar"
                aria-label={
                  presentation ? "Инструменты презентации" : "Инструменты доски"
                }
                onDragStart={(event) => event.preventDefault()}
                onFocusCapture={(event) =>
                  event.target.scrollIntoView?.({
                    block: "nearest",
                    inline: "nearest",
                  })
                }
              >
                <button
                  disabled={!editable}
                  title={
                    selectedIds.size
                      ? "Объединить выбранные блоки во фрейм"
                      : "Добавить фрейм"
                  }
                  aria-label="Добавить фрейм"
                  className="board-tools-icon"
                  {...toolButton("frame")}
                >
                  <FrameCorners size={18} aria-hidden="true" />
                </button>
                <ShapePicker
                  disabled={!editable}
                  selectedType={selectedShapeTool}
                  onSelectedTypeChange={setSelectedShapeTool}
                  open={shapePickerOpen}
                  onOpenChange={setShapePickerOpen}
                  dragging={toolDrag.dragging}
                  picked={toolDrag.picked?.kind === "shape"}
                  onPointerDown={toolDrag.begin}
                  suppressClick={toolDrag.suppressClick}
                  onSelect={chooseTool}
                />
                <button
                  disabled={!editable}
                  {...toolButton("text")}
                  title="Добавить текст"
                  aria-label="Добавить текст"
                  className="board-tools-icon"
                >
                  <TextT size={18} aria-hidden="true" />
                </button>
                <button
                  disabled={!editable}
                  {...toolButton("note")}
                  title="Добавить заметку"
                  aria-label="Добавить заметку"
                  className="board-tools-icon"
                >
                  <Note size={18} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={!editable || !!store.conflict}
                  title="Рисовать"
                  aria-label="Рисовать"
                  aria-pressed={canvasMode === "drawing"}
                  className="board-tools-icon"
                  onClick={() => toggleCanvasMode("drawing")}
                >
                  <PencilSimpleLine size={18} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  title="Комментарий"
                  aria-label="Комментарий"
                  aria-keyshortcuts="C"
                  data-shortcut="C"
                  data-comment-toggle=""
                  aria-pressed={canvasMode === "comment"}
                  className="board-tools-icon"
                  onClick={() => toggleCanvasMode("comment")}
                >
                  <ChatCircleText size={18} aria-hidden="true" />
                </button>
                <button
                  disabled={!editable}
                  {...toolButton("markdown")}
                  title="Добавить Markdown"
                  aria-label="Добавить Markdown"
                  className="board-tools-icon"
                >
                  <FileMd size={18} aria-hidden="true" />
                </button>
                <button
                  disabled={!editable}
                  {...toolButton("table")}
                  title="Добавить таблицу"
                  aria-label="Добавить таблицу"
                  className="board-tools-icon"
                >
                  <Table size={18} aria-hidden="true" />
                </button>
                <DropdownMenu.Root modal={false}>
                  <DropdownMenu.Trigger
                    disabled={!editable}
                    className="board-tools-icon"
                    aria-label="Ящик с инструментами"
                    title="Ящик с инструментами"
                    aria-pressed={toolDrag.picked?.kind === "function-plot"}
                  >
                    <Toolbox size={18} aria-hidden="true" />
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content
                      className="dropdown-menu board-toolbox nokey"
                      aria-label="Ящик с инструментами"
                      side="top"
                      sideOffset={10}
                      collisionPadding={8}
                      onCloseAutoFocus={event => event.preventDefault()}
                    >
                      <DropdownMenu.Item
                        disabled={!editable}
                        onSelect={() => chooseTool({ kind: "function-plot" }, true)}
                      >
                        <WaveSine size={18} aria-hidden="true" />
                        График функций
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
                {slide && (
                  <button
                    className="board-tools-icon"
                    aria-label="Вписать слайд"
                    title="Вписать слайд в окно"
                    onClick={fitSlide}
                  >
                    <CornersOut size={17} aria-hidden="true" />
                  </button>
                )}
                <button
                  disabled={!canInspectSelected}
                  onClick={() => setInspecting((value) => !value)}
                  className="board-tools-icon"
                  aria-label="Свойства"
                  aria-pressed={inspecting && canInspectSelected}
                  title={multipleSelection ? "Общие свойства" : "Свойства выбранного блока"}
                >
                  <SlidersHorizontal size={16} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
          {multipleSelection && canInspectSelected && inspecting && board && (
            <SelectionInspector
              key={JSON.stringify([board.id, slideId, ...selectedIds])}
              nodes={selection}
              ink={selectionInk}
              disabled={!editable || selectionLocked}
              change={changeSelectionStyle}
              close={() => setInspecting(false)}
            />
          )}
          {!multipleSelection && selectedNode && canInspectSelected && inspecting && board && (
            <Inspector
              boardId={board.id}
              canvasInk={canvasInk}
              presentationBackground={
                frameSurfaces?.get(selectedNode.id) ?? slide?.background ??
                  (selectedNode.data.view === "chart" ? canvasBackground : undefined)
              }
              gradientEnd={
                frameSurfaces?.has(selectedNode.id)
                  ? undefined
                  : slide?.backgroundGradient?.endColor
              }
              gradientAngle={slide?.backgroundGradient?.angle}
              node={selectedNode}
              convertShape={convertShape}
              sourceNodes={displayedDocument?.nodes}
              goToCard={goToCard}
              supportsGrid={
                gridCapabilities[selectedNode.data.resultSetId ?? ""] ??
                "checking"
              }
              presentation={presentation}
              autoFocus={
                !presentation &&
                selectedNode.data.kind !== "shape" &&
                tableTarget?.nodeId !== selectedNode.id
              }
              tableTarget={
                tableTarget?.nodeId === selectedNode.id
                  ? tableTarget
                  : undefined
              }
              editExpression={(columnId) => {
                canvasRef.current
                  ?.querySelector<HTMLElement>(
                    `[data-board-card-menu="${CSS.escape(selectedNode.id)}"]`,
                  )
                  ?.dispatchEvent(
                    new CustomEvent("miracle:edit-column-formula", {
                      detail: columnId,
                    }),
                  );
              }}
              result={
                selectedNode.data.resultSetId
                  ? metadata[selectedNode.data.resultSetId]
                  : undefined
              }
              editable={editable && store.canEditNode(selectedNode.id)}
              close={() => {
                setInspecting(false);
                if (!presentation && hasBoardCardHeading(selectedNode.data))
                  canvasRef.current
                    ?.querySelector<HTMLElement>(
                      ".board-artifact-selected[data-board-card-menu]",
                    )
                    ?.closest<HTMLElement>(".react-flow__node")
                    ?.focus({ preventScroll: true });
              }}
              change={(node) => {
                const current = store.current.current;
                if (
                  !current ||
                  current.id !== board.id ||
                  !store.canEditNode(node.id)
                )
                  return;
                change({
                  ...current.document,
                  nodes: current.document.nodes.map(item => item.id === node.id ? compactChart(fitTextBlock(node, { slideSize })) : item),
                }, true, { editedTextId: node.data.kind === "text" || node.data.kind === "shape" ? node.id : undefined });
              }}
              openSource={() => actionContext.openSource(selectedNode.id)}
            />
          )}
        </div>
      </div>
      {show && store.persisted?.id === show.boardId && (
        <PresentationShow
          board={store.persisted}
          initialSlideId={show.slideId}
          onClose={closeShow}
          trigger={show.trigger}
          fullscreenRequest={show.fullscreenRequest}
          presenterWindow={show.presenterWindow}
        />
      )}
      {dialog && (
        <BoardDocumentDialog
          kind={kind}
          dialog={dialog}
          boardName={board?.name}
          source={dialog === "template" || (dialog === "new" && board?.document.isTemplate)
            ? board ?? undefined : undefined}
          trigger={dialogTrigger.current}
          onClose={() => setDialog(null)}
          onSubmit={async (name, mutationId, document) => {
            if (dialog === "template") {
              if (!document?.isTemplate) throw new Error("Презентация больше недоступна.");
              await createCanvasDocument("presentation", name, document, mutationId);
              notify(`Шаблон «${name}» сохранён`, "success");
            }
            else {
              const snapshot = dialog === "copy" ? store.current.current : null;
              if (dialog === "copy" && !snapshot)
                throw new Error("Черновик больше недоступен.");
              const created = await store.create(
                name, snapshot?.document ?? document, false, mutationId,
              );
              if (!mounted.current) return;
              openCreated(created);
              if (snapshot) store.finishMissingRecovery(snapshot, "copy");
            }
          }}
        />
      )}
    </section>
  );
}
export default function BoardWorkspace(props: BoardWorkspaceProps) {
  const colorEdit = useRef<object | null>(null);
  return (
    <ReactFlowProvider>
      <ColorEditContext.Provider value={colorEdit}>
        <Workspace
          key={`${props.workspaceId}:${props.kind ?? "board"}`}
          {...props}
        />
      </ColorEditContext.Provider>
    </ReactFlowProvider>
  );
}
