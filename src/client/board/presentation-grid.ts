import { getNodeVisualBounds, type VisualBounds } from "../../shared/board-geometry";
import { unionBounds } from "../../shared/board-layout";
import {
  DEFAULT_PRESENTATION_GRID,
  presentationSize,
  presentationGridLines,
  presentationInsertionOffset,
  presentationInsertionScale,
} from "../../shared/presentation";
import type { BoardNode, PresentationGrid } from "../../shared/types";

// Initialize a missing grid only when the user shows or configures it.
export function slideGridSettings(grid?: PresentationGrid): PresentationGrid {
  return grid ?? { ...DEFAULT_PRESENTATION_GRID };
}

export function slideSnapLines(grid?: PresentationGrid, frame?: VisualBounds) {
  if (!grid?.visible) return;
  return presentationGridLines(grid, frame && { width: frame.right - frame.x, height: frame.bottom - frame.y });
}

// A toolbar click or paste may already have centered the selection. Don't
// move it off that axis just to align an edge with a column or row.
export function slidePlacementOffset(box: VisualBounds, grid: PresentationGrid, size = presentationSize()) {
  const shift = presentationInsertionOffset(box, grid, grid.visible, size);
  return {
    x: Math.abs(box.x + box.right - size.width) < 1e-8 ? 0 : shift.x,
    y: Math.abs(box.y + box.bottom - size.height) < 1e-8 ? 0 : shift.y,
  };
}

export function placePresentationNodes(
  nodes: BoardNode[],
  grid?: PresentationGrid,
  size = presentationSize(),
): BoardNode[] {
  if (!grid || !nodes.length) return nodes;
  const box = unionBounds(nodes.map(getNodeVisualBounds));
  const scale = presentationInsertionScale(box, grid, size);
  const centerX = (box.x + box.right) / 2;
  const centerY = (box.y + box.bottom) / 2;
  const sized =
    scale === 1
      ? nodes
      : nodes.map((node) => ({
          ...node,
          position: {
            x: centerX + (node.position.x - centerX) * scale,
            y: centerY + (node.position.y - centerY) * scale,
          },
          width: (node.width ?? 480) * scale,
          height: (node.height ?? 300) * scale,
        }));
  const shift = slidePlacementOffset(
    unionBounds(sized.map(getNodeVisualBounds)),
    grid,
    size,
  );
  if (!shift.x && !shift.y) return sized;
  return sized.map((node) => ({
    ...node,
    position: { x: node.position.x + shift.x, y: node.position.y + shift.y },
  }));
}
