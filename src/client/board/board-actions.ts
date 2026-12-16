import { createContext } from "react";
import type { ResizeParams } from "@xyflow/react";
import type { AgentEntityWork } from "../../shared/agent-work";
import type { BoardArtifactEdit, BoardNodeData, ResultSet } from "../../shared/types";
import type { ResizeSides, ResizeSize } from "./resize-snapping";
import type { SlideTablePage } from "./slide-table-layout";
import type { ShapeTransformPatch } from "./ShapeTransformControls";

// Keep the provider and all node renderers on the same context when a
// component is replaced by Fast Refresh during a canvas edit.
export const BoardActions = createContext<{
  boardId: string;
  editable: boolean;
  multipleSelection?: boolean;
  presentation?: boolean;
  inspectPresentationCharts?: boolean;
  slideBackground?: string;
  slideGradientEnd?: string;
  frameSurfaces?: ReadonlyMap<string, string>;
  reportChartStatus?: boolean;
  canEditNode?: (id: string) => boolean;
  canRemoveNode?: (id: string) => boolean;
  nodeWork?: (id: string) => AgentEntityWork | undefined;
  update: (id: string, patch: BoardArtifactEdit) => void;
  textHistory?: (redo: boolean) => void;
  remove: (id: string) => void;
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
  canSwitchView?: (data: BoardNodeData) => boolean;
  metadata: (result: ResultSet) => void;
  sourceCapability?: (id: string, supported: boolean) => void;
  resizeStart: (
    id: string,
    sides: ResizeSides,
    raw: ResizeParams,
    tableSize?: ResizeSize,
  ) => void;
  resize: (id: string, raw: ResizeParams, moved: boolean, tableSize?: ResizeSize) => void;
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
