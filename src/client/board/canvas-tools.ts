import type { BoardNode } from "../../shared/types";
import { SHAPE_OPTIONS, type ShapeKind } from "../../shared/shapes";
import { createEmptyVisualTable } from "../../shared/visual-table";
import { BOARD_CARD_HEADING_SIZES } from "../../shared/board-card-heading";
import { paddingSides } from "../../shared/board-padding";
import { boardTableGridDimensions } from "./table-content-size";
import { tableTextHeight } from "./table-appearance";
import { slideTableDefaults } from "./presentation-table-style";
import { bodyTextStyle, readFonts } from "../font-preferences";

export type ShapeTool = ShapeKind | "connector";
export type CanvasTool =
  | { kind: "shape"; shape: ShapeTool }
  | { kind: "note"; editOnPlace?: boolean }
  | { kind: "text" | "markdown" | "table" | "frame" };
export type CanvasPoint = { x: number; y: number };

const textBlockSizes = {
  text: { width: 360, height: 120 },
  markdown: { width: 360, height: 260 },
  note: { width: 225, height: 225 },
};

/** Initial grid plus the border and one line per visible board caption. */
export function defaultTableHeight(
  data: BoardNode["data"],
  presentation = false,
) {
  const { headerHeight, rowHeight } = boardTableGridDimensions;
  // AG Grid places its separator below the configured header height.
  const grid =
    headerHeight + 1 + rowHeight * (data.visualTable?.rows?.length ?? 0);
  if (presentation) {
    const { headerFontSize, rowFontSize } = { ...slideTableDefaults, ...data.table?.appearance };
    return tableTextHeight(headerFontSize, headerHeight) + 1 +
      tableTextHeight(rowFontSize, rowHeight) * (data.visualTable?.rows?.length ?? 0);
  }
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
  return grid + 2 + heading + top + bottom;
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
    const data: BoardNode["data"] = {
      kind: "table",
      title: "",
      visualTable: createEmptyVisualTable(),
    };
    const height = defaultTableHeight(data, Boolean(options.slideId));
    return {
      id: options.id,
      type: "artifact",
      slideId: options.slideId,
      position: { x: center.x - 380, y: center.y - height / 2 },
      width: 760,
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
  const square = shape === "triangle" || shape === "diamond" || shape === "ellipse";
  const { width, height } = tool.kind === "shape"
    ? {
        width: shape === "line" ? 260 : square ? 180 : 240,
        height: shape === "line" ? 40 : square ? 180 : 160,
      }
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
            fill: "transparent",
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
          ...bodyTextStyle(readFonts(), "text", !!options.slideId),
          textAlign: "left" as const,
          verticalAlign: "top" as const,
          ...(options.slideId && { textColor: options.textColor }),
        },
      }),
    },
  };
}
