import { getNodeVisualBounds } from "../../shared/board-geometry";
import { unionBounds } from "../../shared/board-layout";
import {
  DEFAULT_PRESENTATION_GRID,
  presentationInsertionOffset,
  presentationInsertionScale,
} from "../../shared/presentation";
import type { BoardNode, PresentationGrid } from "../../shared/types";

// Initialize a missing grid only when the user shows or configures it.
// Keep an explicit snap preference independent of subsequent visibility changes.
export function slideGridSettings(grid?: PresentationGrid): PresentationGrid {
  return grid ?? { ...DEFAULT_PRESENTATION_GRID };
}

export function placePresentationNodes(
  nodes: BoardNode[],
  grid?: PresentationGrid,
): BoardNode[] {
  if (!grid || !nodes.length) return nodes;
  const box = unionBounds(nodes.map(getNodeVisualBounds));
  const scale = presentationInsertionScale(box, grid);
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
  const shift = presentationInsertionOffset(
    unionBounds(sized.map(getNodeVisualBounds)),
    grid,
  );
  if (!shift.x && !shift.y) return sized;
  return sized.map((node) => ({
    ...node,
    position: { x: node.position.x + shift.x, y: node.position.y + shift.y },
  }));
}
