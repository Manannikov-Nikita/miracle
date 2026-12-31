import type { NodePositionChange } from "@xyflow/react";
import { createContext } from "react";
import { getNodeVisualBounds, type Point } from "../../shared/board-geometry";
import { unionBounds } from "../../shared/board-layout";
import type { BoardNode } from "../../shared/types";
import { boardSnapTargets, snapBoardBounds, type AlignmentGuide } from "./alignment";
import { visibleSnapNodes } from "./board-window";
import { withTableSize, type TableMeasurements } from "./flow-nodes";

export type GroupMove = {
  ids: ReadonlySet<string>;
  dx: number;
  dy: number;
  guides: AlignmentGuide[];
};
type View = Parameters<typeof visibleSnapNodes>[1];
export const GroupMoveContext = createContext<GroupMove | null>(null);

// XYFlow gives absolute positions. Keep the original geometry for the whole
// gesture and snap its translated box, including measured table extents.
export function startGroupMove(nodes: BoardNode[], ids: ReadonlySet<string>, tables?: TableMeasurements) {
  const origins = new Map<string, Point>();
  const boxes = [];
  const stationary: BoardNode[] = [];
  for (const node of nodes) {
    if (!ids.has(node.id)) {
      stationary.push(node);
      continue;
    }
    const box = getNodeVisualBounds(withTableSize(node, tables));
    origins.set(node.id, box);
    boxes.push(box);
  }
  const box = unionBounds(boxes);
  let targets: ReturnType<typeof boardSnapTargets> = [];
  let lastView: View | undefined;
  function preview(positions: NodePositionChange[], view: View, snap: boolean): GroupMove | undefined {
    if (!positions.length || positions.length !== ids.size) return;
    const first = positions[0], origin = origins.get(first.id);
    if (!origin || !first.position) return;
    const dx = first.position.x - origin.x, dy = first.position.y - origin.y;
    // Resized, locked, constrained or independently moving members need the
    // ordinary document pipeline rather than a common translation.
    for (const item of positions) {
      const start = origins.get(item.id);
      if (!start || !item.position || !item.dragging ||
          Math.abs(item.position.x - start.x - dx) > 1e-6 ||
          Math.abs(item.position.y - start.y - dy) > 1e-6) return;
    }
    if (!snap) return { ids, dx, dy, guides: [] };
    if (lastView?.transform !== view.transform || lastView.width !== view.width || lastView.height !== view.height) {
      targets = boardSnapTargets(visibleSnapNodes(stationary, view, tables), tables);
      lastView = { width: view.width, height: view.height, transform: view.transform };
    }
    const result = snapBoardBounds({
      x: box.x + dx, y: box.y + dy, right: box.right + dx, bottom: box.bottom + dy,
    }, targets, view.transform[2]);
    return { ids, dx: dx + result.dx, dy: dy + result.dy, guides: result.guides };
  }
  return { ids, tables, preview };
}
