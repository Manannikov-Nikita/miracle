import type { BoardNodeData } from "./types.js";

export const BOARD_CARD_HEADING_SIZES = {
  title: 18,
  subtitle: 13,
  min: 1,
  max: 144,
} as const;
export const BOARD_CARD_SUBTITLE_LIMIT = 1000;

export function hasBoardCardHeading(data: BoardNodeData) {
  return data.kind === "table" || data.kind === "result";
}

export function isBoardTableCard(data: BoardNodeData) {
  return hasBoardCardHeading(data) && (data.view ?? "table") === "table";
}

export function isBoardChartCard(data: BoardNodeData) {
  return hasBoardCardHeading(data) && data.view === "chart";
}

// Untitled cards still need a name in menus, dialogs and accessibility labels.
export function boardCardLabel(data: BoardNodeData) {
  if (data.title.trim()) return data.title;
  if (isBoardTableCard(data)) return "Таблица";
  return hasBoardCardHeading(data) ? "График" : "Блок";
}
