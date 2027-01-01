import type { BoardEdge, BoardNode } from "../../src/shared/types";
import { analyticsBoard } from "./analytics-fixture";
import { benchmarkBoard } from "./fixtures";

export const stressNames = {
  ink: "Штрихи", mixed: "Смешанная", curves: "Кривые", links: "Связи", analytics: "Аналитика",
};

// Keep the original four grids comparable with earlier runs. The dashboard
// has larger linked views so that their charts and grids fit at editing zoom.
// Every scene goes through the normal server-side board schema.
export function stressBoard(kind: keyof typeof stressNames) {
  if (kind === "analytics") return analyticsBoard();
  const base = benchmarkBoard(1000, 0.35);
  if (kind === "mixed") return base;
  const nodes = base.nodes.map(({ position, id, type }, i): BoardNode => {
    // Alternate offsets to separate genuine Beziers from straight links
    // whose endpoints happen to line up on a regular grid.
    const stagger = kind === "curves" && i % 2 === 1;
    const at = stagger ? { x: position.x + 16, y: position.y + 18 } : position;
    const rect = { position: at, id, type, width: 186, height: 144 };
    if (kind !== "ink" || i % 4 === 0) return {
      ...rect, data: { kind: "shape", title: "", shape: {
        type: stagger ? "ellipse" : "rounded-rectangle", cornerRadius: 12, fill: "#829ab3", stroke: "#b3cde5", strokeWidth: 1,
      } },
    };
    const brush = (["pen", "marker", "brush", "crayon"] as const)[Math.floor(i / 4) % 4];
    const color = ({ pen: "#cfdce8", marker: "#f15e71", brush: "#65bcdd", crayon: "#c1a5ef" })[brush];
    const points = Array.from({ length: 64 }, (_, j): [number, number, number] => {
      const t = j / 63, a = t * Math.PI * 6 + i;
      const x = brush === "marker" ? 93 + 72 * Math.cos(a) : 26 + 134 * t + 15 * Math.cos(a);
      const y = 72 + 28 * Math.sin(a) + 32 * Math.cos(i + t * 5);
      return [Math.round(x), Math.round(y), (40 + ((j * i) % 60)) / 100];
    });
    return { ...rect, data: { kind: "drawing", title: "Штрих", drawing: {
      width: rect.width, height: rect.height, size: 2, brush, color, points,
    } } };
  });
  const edges: BoardEdge[] = [];
  if (kind === "links" || kind === "curves") {
    for (let i = 0; i < nodes.length; i += 2) {
      // The last object in odd-length rows links vertically, never across the whole board.
      const down = i % 35 === 34;
      const next = down ? i + 35 : i + 1;
      edges.push({
        id: "e" + i, source: String(i), target: String(next),
        sourceHandle: down ? "bottom" : "right", targetHandle: down ? "top" : "left",
        label: String(i), appearance: { path: "bezier", width: 2 },
      });
    }
  }
  return { ...base, nodes, edges };
}
