import type { BoardNode } from "../../shared/types";
import { SHAPE_OPTIONS, type ShapeKind } from "../../shared/shapes";
import { createEmptyVisualTable } from "../../shared/visual-table";

export type CanvasTool =
  | { kind: "shape"; shape: ShapeKind }
  | { kind: "text" | "note" | "markdown" | "table" | "frame" };
export type CanvasPoint = { x: number; y: number };

const textBlockSizes = {
  text: { width: 360, height: 120 },
  markdown: { width: 360, height: 260 },
  note: { width: 300, height: 300 },
};

/** Shared defaults keep the dragged preview and the inserted block identical. */
export function createToolNode(
  tool: CanvasTool,
  center: CanvasPoint,
  options: {
    id: string;
    slideId?: string;
    textColor?: string;
    tableTitle?: string;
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
  if (tool.kind === "table")
    return {
      id: options.id,
      type: "artifact",
      slideId: options.slideId,
      position: { x: center.x - 380, y: center.y - 210 },
      width: 760,
      height: 420,
      data: {
        kind: "table",
        title: options.slideId
          ? "Таблица"
          : (options.tableTitle ?? "Таблица 1"),
        visualTable: createEmptyVisualTable(),
      },
    };
  const shape = tool.kind === "shape" ? tool.shape : undefined;
  const square = shape === "triangle" || shape === "diamond";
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
      ...(shape && { shape: { type: shape } }),
      ...(tool.kind === "text" && {
        textStyle: {
          fontFamily: "sans" as const,
          fontSize: 32,
          textAlign: "left" as const,
          verticalAlign: "top" as const,
          textColor: options.textColor ?? "#eeeff0",
        },
      }),
    },
  };
}
