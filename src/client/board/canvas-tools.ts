import type { BoardNode } from "../../shared/types";
import { createFunctionPlot } from "../../shared/function-plot";
import { SHAPE_OPTIONS, type ShapeKind } from "../../shared/shapes";
import { createEmptyVisualTable } from "../../shared/visual-table";
import { BOARD_CARD_HEADING_SIZES } from "../../shared/board-card-heading";
import { paddingSides } from "../../shared/board-padding";
import { boardTableGridDimensions } from "./table-content-size";
import { visualTableColumnWidth } from "./table-column-widths";
import { tableTextHeight } from "./table-appearance";
import { slideTableDefaults } from "./presentation-table-style";
import { bodyTextStyle, readFonts } from "../font-preferences";
import { noteSide } from "./sticky-note-fit";

export type ShapeTool = ShapeKind | "connector";
export type CanvasTool =
  | { kind: "shape"; shape: ShapeTool }
  | { kind: "note"; editOnPlace?: boolean }
  | { kind: "text" | "markdown" | "table" | "frame" | "function-plot" };
export type CanvasPoint = { x: number; y: number };
export type ShapeDrawing = { start: CanvasPoint; shift: boolean };

export function canDrawTool(tool: CanvasTool | null) {
  return tool?.kind === "shape" || tool?.kind === "frame";
}

const textBlockSizes = {
  text: { width: 360, height: 120 },
  markdown: { width: 360, height: 260 },
  note: { width: 137, height: 137 },
};

const boardTableBorders = 2; // The card has a 1px border on each side.

function shapeSize(type: ShapeTool) {
  switch (type) {
    case "connector":
    case "line": return { width: 260, height: 40 };
    case "pill":
    case "rounded-rectangle": return { width: 240, height: 120 };
    case "triangle":
    case "diamond":
    case "ellipse": return { width: 180, height: 180 };
    case "cylinder":
    case "person": return { width: 150, height: 190 };
    case "horizontal-cylinder": return { width: 270, height: 180 };
    default: return { width: 240, height: 160 };
  }
}

/** Initial grid plus the border and one line per visible board caption. */
export function defaultTableHeight(
  data: BoardNode["data"],
  presentation = false,
) {
  const { headerHeight, rowHeight } = boardTableGridDimensions;
  const fonts = presentation ? { ...slideTableDefaults, ...data.table?.appearance } : undefined;
  const row = fonts ? tableTextHeight(fonts.rowFontSize, rowHeight) : rowHeight;
  const firstRow = data.visualTable?.headerRow === false
    ? row
    : tableTextHeight(fonts?.headerFontSize, headerHeight);
  // AG Grid places its separator below the configured header height.
  const grid = firstRow + 1 + row * (data.visualTable?.rows?.length ?? 0);
  if (presentation) return grid;
  const title = data.title.trim()
    ? (data.titleFontSize ?? BOARD_CARD_HEADING_SIZES.title) * 1.2
    : 0;
  const subtitle = data.subtitle?.trim()
    ? (data.subtitleFontSize ?? BOARD_CARD_HEADING_SIZES.subtitle) * 1.35
    : 0;
  // Match .board-card-heading padding, minimum height and caption spacing.
  const gap = title && subtitle ? 4 : 0;
  const heading =
    title || subtitle ? Math.max(28, Math.ceil(16 + title + subtitle + gap)) : 0;
  const { top, bottom } = paddingSides(data.tablePadding);
  return grid + boardTableBorders + heading + top + bottom;
}

/** Shared defaults keep the dragged preview and the inserted block identical. */
export function createToolNode(
  tool: CanvasTool,
  center: CanvasPoint,
  options: {
    id: string;
    slideId?: string;
    textColor?: string;
  },
): BoardNode & { width: number; height: number } {
  if (tool.kind === "function-plot") {
    const width = 440, height = 280;
    return {
      id: options.id, type: "artifact", slideId: options.slideId,
      position: { x: center.x - width / 2, y: center.y - height / 2 },
      width, height,
      data: { kind: "function-plot", title: "График функций", functionPlot: createFunctionPlot() },
    };
  }
  if (tool.kind === "frame")
    return {
      id: options.id,
      type: "artifact",
      slideId: options.slideId,
      position: { x: center.x - 320, y: center.y - 180 },
      width: 640,
      height: 360,
      data: {
        kind: "frame",
        title: "Фрейм",
        frame: {
          background: options.slideId ? "#e8edf4" : "#364354",
          layout: "free",
          gap: 16,
          padding: 24,
          childIds: [],
        },
      },
    };
  if (tool.kind === "table") {
    const visualTable = createEmptyVisualTable();
    const data: BoardNode["data"] = {
      kind: "table",
      title: "",
      visualTable,
    };
    const width = visualTable.columns.reduce(
      (sum, column) => sum + visualTableColumnWidth(column),
      options.slideId ? 0 : boardTableBorders,
    );
    const height = defaultTableHeight(data, Boolean(options.slideId));
    return {
      id: options.id,
      type: "artifact",
      slideId: options.slideId,
      position: { x: center.x - width / 2, y: center.y - height / 2 },
      width,
      height,
      data,
    };
  }
  // A connector uses the same line geometry for preview and grid placement.
  // BoardWorkspace saves its endpoints as a native edge, never a line node.
  const connector = tool.kind === "shape" && tool.shape === "connector";
  const shape = tool.kind === "shape"
    ? tool.shape === "connector" ? "line" : tool.shape
    : undefined;
  const { width, height } = tool.kind === "shape"
    ? shapeSize(tool.shape)
    : tool.kind === "note" && options.slideId
      ? { width: noteSide, height: noteSide }
      : textBlockSizes[tool.kind];
  return {
    id: options.id,
    type: "artifact",
    slideId: options.slideId,
    position: { x: center.x - width / 2, y: center.y - height / 2 },
    width,
    height,
    data: {
      kind: tool.kind,
      title: shape
        ? SHAPE_OPTIONS.find((item) => item.type === shape)!.label
        : tool.kind === "text"
          ? "Текст"
          : tool.kind === "note"
            ? "Заметка"
            : "Markdown",
      text:
        tool.kind === "markdown"
          ? "## Наблюдение\n\nДобавьте контекст к данным."
          : tool.kind === "text"
            ? "Текст"
            : "",
      ...(shape && {
        shape: {
          type: shape,
          // Store the new default explicitly so legacy drawings keep their fill.
          ...(shape !== "line" && {
            fill: "#b9b9b9",
            stroke: "#a6a6a6",
            strokeWidth: 1,
            ...bodyTextStyle(readFonts(), "shape", !!options.slideId),
          }),
          ...(connector && { lineEnd: "arrow" as const }),
        },
      }),
      ...(tool.kind === "markdown" && !options.slideId && {
        textStyle: { background: "transparent" },
      }),
      ...(tool.kind === "text" && {
        textStyle: {
          sizing: "auto",
          ...(options.slideId && { textColor: options.textColor }),
          ...bodyTextStyle(readFonts(), "text", !!options.slideId),
          textAlign: "left" as const,
          verticalAlign: "top" as const,
        },
      }),
    },
  };
}
