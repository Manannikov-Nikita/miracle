import type { BoardNodeData } from "./types.js";

export const BOARD_CARD_HEADING_SIZES = {
  title: 18,
  subtitle: 13,
  min: 8,
  max: 144,
} as const;
export const BOARD_CARD_SUBTITLE_LIMIT = 1000;

export function hasBoardCardHeading(data: BoardNodeData) {
  return data.kind === "table" || data.kind === "result";
}
