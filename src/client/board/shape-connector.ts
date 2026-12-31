import { getBoardFrame } from "../../shared/board-frames";
import { getNodeLineEndpoints, rotatePoint } from "../../shared/board-geometry";
import { resolveShape } from "../../shared/shapes";
import type { BoardDocument, BoardEdge, BoardNode } from "../../shared/types";

/** Place a native edge on the painted line, or along a filled arrow's axis. */
export function shapeConnector(
  node: BoardNode,
  id: string,
  mode: "insert" | "draw" | "convert",
): BoardEdge {
  const shape = resolveShape(node.data.shape);
  if (node.data.kind !== "shape" || (shape.type !== "line" && shape.type !== "arrow"))
    throw new Error("Выберите линию или фигурную стрелку.");
  const label = node.data.text;
  if (label && label.length > 500)
    throw new Error("Сократите подпись стрелки до 500 символов.");
  const { x, y } = node.position;
  const width = node.width ?? 480;
  const center = { x: x + width / 2, y: y + (node.height ?? 300) / 2 };
  const line = getNodeLineEndpoints(node);
  return {
    id,
    slideId: node.slideId,
    sourcePoint: line?.start ?? rotatePoint({ x, y: center.y }, center, shape.rotation),
    targetPoint: line?.end ?? rotatePoint({ x: x + width, y: center.y }, center, shape.rotation),
    ...(label && { label }),
    appearance: {
      path: mode === "insert" ? "smoothstep" : "straight",
      line: shape.strokeStyle,
      width: shape.strokeWidth >= 2.5 ? 3 : shape.strokeWidth >= 1.5 ? 2 : 1,
      color: shape.stroke === "transparent" || !shape.strokeWidth
        ? shape.fill === "transparent" ? undefined : shape.fill
        : node.data.shape?.stroke,
      startArrow: line?.startArrow ?? false,
      endArrow: line?.endArrow ?? true,
    },
  };
}

export function convertShapeToConnector(
  document: BoardDocument,
  node: BoardNode,
  id: string,
): BoardDocument {
  if (document.edges.some((edge) => edge.source === node.id || edge.target === node.id))
    throw new Error("Сначала отсоедините от фигуры другие стрелки.");
  if (node.groupId || document.nodes.some((n) => getBoardFrame(n.data)?.childIds.includes(node.id)))
    throw new Error("Сначала вынесите фигуру из группы или фрейма.");
  return {
    ...document,
    nodes: document.nodes.filter((item) => item.id !== node.id),
    edges: [...document.edges, shapeConnector(node, id, "convert")],
  };
}
