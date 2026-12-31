import type { BoardEdge, BoardNode } from "../../src/shared/types";

export function diagramBoard() {
  const nodes: BoardNode[] = [];
  const edges: BoardEdge[] = [];
  const width = 296, height = 142;

  // Mirror four fans per tile. The two upper targets deliberately overlap.
  for (let tile = 0; tile < 24; tile++) {
    const x = tile % 6 * 2560, y = Math.floor(tile / 6) * 1800;
    const targets: string[] = [], corners: string[] = [];
    for (const bottom of [false, true]) {
      for (const right of [false, true]) {
        const rectangle = (dx: number, dy: number) => {
          const id = "n" + nodes.length;
          nodes.push({
            id, type: "artifact", width, height,
            position: {
              x: x + (right ? 2560 - width - dx : dx),
              y: y + (bottom ? 1800 - height - dy : dy),
            },
            data: {
              kind: "shape", title: "",
              shape: {
                type: "rounded-rectangle", cornerRadius: 14,
                fill: "#b8b8b8", stroke: "transparent", strokeWidth: 0,
              },
            },
          });
          return id;
        };
        const targetX = bottom ? 914 : 1002;
        const target = rectangle(targetX, 670);
        targets.push(target);
        for (let i = 0; i < 4; i++) {
          const dx = 205 + i % 2 * 324;
          const source = rectangle(dx, 220 + Math.floor(i / 2) * 170);
          if (i === 2) corners.push(source);
          // Parallel elbows in separate lanes between the quartet and its target.
          const lane = 900 - i * 18;
          const midpoint = (dx + width + targetX) / 2;
          edges.push({
            id: "e" + edges.length, source, target,
            sourceHandle: right ? "left" : "right", targetHandle: right ? "right" : "left",
            bend: { x: (lane - midpoint) * (right ? -1 : 1), y: 0 },
            appearance: { path: "smoothstep", width: 2 },
          });
        }
      }
    }
    for (const i of [0, 1]) {
      edges.push({
        id: "e" + edges.length, source: targets[i], target: corners[i],
        sourceHandle: "bottom", targetHandle: "bottom",
        bend: { x: 0, y: 205 }, appearance: { path: "smoothstep", width: 2 },
      });
      edges.push({
        id: "e" + edges.length, source: targets[i], target: corners[3 - i],
        sourceHandle: "bottom", targetHandle: "top", appearance: { path: "bezier", width: 2 },
      });
    }
  }
  nodes.push({
    id: "sticker", type: "artifact", position: { x: 1160, y: 245 }, width: 240, height: 240,
    data: { kind: "note", title: "", text: "", color: "#c8baff" },
  });
  return { schemaVersion: 1 as const, nodes, edges, viewport: { x: 0, y: 0, zoom: 0.55 } };
}
