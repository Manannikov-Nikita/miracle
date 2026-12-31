import type { PendingDelete } from "../components/deferred-delete";
import { createContext, type MouseEvent, type PointerEvent, type RefObject } from "react";
import type { ResizeParams } from "@xyflow/react";
import type { AgentEntityWork } from "../../shared/agent-work";
import type { RoleColors } from "../../shared/color-roles";
import type { BoardArtifactEdit, BoardNodeData, ResultSet } from "../../shared/types";
import type { ResizeSides, ResizeSize } from "./resize-snapping";
import type { DisplayedTableColumn } from "./table-edge-resize";
import type { TableDividerDrag } from "./table-column-resize";
import type { SlideTablePage } from "./slide-table-layout";
import type { ShapeTransformPatch } from "./ShapeTransformControls";
import type { LayerMove } from "./board-layers";

export type CardPlacementKind = "chart" | "filtered-table";
export type StartCardPlacement = (
  id: string,
  kind: CardPlacementKind,
  event: PointerEvent<HTMLButtonElement> | MouseEvent<HTMLButtonElement>,
) => void;

export function cardPlacementTrigger(
  id: string,
  kind: CardPlacementKind,
  create: (id: string) => void,
  start?: StartCardPlacement,
) {
  return {
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      event.stopPropagation();
      if (!start || event.button !== 0 || event.isPrimary === false) return;
      event.preventDefault();
      start(id, kind, event);
    },
    onClick(event: MouseEvent<HTMLButtonElement>) {
      event.stopPropagation();
      if (!start) create(id);
      // Mouse and pen already started on pointerdown. Keyboard clicks have no press.
      else if (event.detail === 0) start(id, kind, event);
    },
  };
}

// Selection must not invalidate every editor and card menu on the canvas.
export const BoardSelectionIds = createContext<ReadonlySet<string> | null>(null);

// Keep the provider and all node renderers on the same context when a
// component is replaced by Fast Refresh during a canvas edit.
export const BoardActions = createContext<{
  boardId: string;
  editable: boolean;
  visible?: boolean;
  pendingTextEdit?: RefObject<string | null>;
  clearTableSelection?: RefObject<(() => void) | null>;
  revealTableBottom?: (bounds: DOMRect) => void;
  presentation?: boolean;
  inspectPresentationCharts?: boolean;
  slideBackground?: string;
  slideSize?: { width: number; height: number };
  canvasBackground?: string;
  canvasInk?: string;
  roleColors?: RoleColors;
  slideGradientEnd?: string;
  frameSurfaces?: ReadonlyMap<string, string>;
  reportChartStatus?: boolean;
  canEditNode?: (id: string) => boolean;
  canRemoveNode?: (id: string) => boolean;
  layerMove?: (kind: "node" | "edge", id: string, direction: LayerMove) => (() => void) | undefined;
  nodeWork?: (id: string) => AgentEntityWork | undefined;
  update: (id: string, patch: BoardArtifactEdit) => void;
  textDraft?: {
    id: string;
    onChange: (patch: Pick<BoardArtifactEdit, "text" | "textRuns" | "textStyle">) => void;
    discard: () => void;
  } | null;
  textHistory?: (redo: boolean) => void;
  remove: (id: string) => "pending" | void;
  pendingRemoval?: (id: string) => PendingDelete | undefined;
  duplicate?: (id: string) => void;
  discuss?: (id: string) => void;
  openSource: (id: string) => void;
  inspect: (id: string, focusHeading?: boolean) => void;
  inspectTableSettings?: (
    id: string,
    section: "columns" | "data",
    columnId?: string,
  ) => void;
  convertNotebookTable?: (id: string) => void;
  switchView?: (id: string, view: "chart" | "table") => void;
  createLinkedChart?: (id: string) => void;
  createFilteredTable?: (id: string) => void;
  startCardPlacement?: StartCardPlacement;
  canSwitchView?: (data: BoardNodeData) => boolean;
  metadata: (result: ResultSet) => void;
  sourceCapability?: (id: string, supported: boolean) => void;
  resizeStart: (
    id: string,
    sides: ResizeSides,
    raw: ResizeParams,
    tableSize?: ResizeSize,
    tableMinimumWidth?: number,
    tableMinimumHeight?: number,
    tableColumns?: readonly DisplayedTableColumn[],
  ) => void;
  resize: (id: string, raw: ResizeParams, moved: boolean, tableSize?: ResizeSize) => void;
  startTableDivider?: (
    id: string, columnId: string, width: number, columns: readonly DisplayedTableColumn[],
  ) => TableDividerDrag | undefined;
  fitTableWidth?: (id: string, width: number) => void;
  fitTableHeight?: (id: string, height: number) => void;
  splitTable?: (id: string, pages: SlideTablePage[]) => void;
  shapeTransformStart?: (id: string) => boolean;
  shapeTransform?: (id: string, patch: ShapeTransformPatch) => void;
  shapeTransformEnd?: (id: string, cancelled: boolean) => void;
}>({
  boardId: "",
  editable: false,
  update: () => {},
  remove: () => {},
  openSource: () => {},
  inspect: () => {},
  metadata: () => {},
  resizeStart: () => {},
  resize: () => {},
});
