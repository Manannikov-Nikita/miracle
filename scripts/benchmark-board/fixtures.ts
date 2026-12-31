import type { BoardNode, BoardNodeData } from "../../src/shared/types";
import { createEmptyVisualTable } from "../../src/shared/visual-table";

// Keep the first 40 shapes identical on both boards, with space below for a drag.
export function localBoard(count: 40 | 1000) {
  const nodes: BoardNode[] = Array.from({ length: count }, (_, i) => ({
    id: String(i), type: "artifact",
    data: { kind: "shape", title: "", shape: { type: "rectangle", fill: "#88bfa9" } },
    position: i < 40
      ? { x: 32 + (i % 8) * 112, y: 48 + Math.floor(i / 8) * 88 }
      : { x: 5000 + (i % 40) * 112, y: 4000 + Math.floor(i / 40) * 88 },
    width: 76, height: 48,
  }));
  return { schemaVersion: 1 as const, nodes, edges: [], viewport: { x: 0, y: 0, zoom: 1 } };
}

function block(i: number): BoardNodeData {
  const title = `План продаж · ${i + 1}`;
  const text = `${title}\nПрогноз за квартал и динамика спроса в регионе`;
  const kind = i % 20;
  if (kind === 0) {
    const table = createEmptyVisualTable();
    table.headerRow = table.scrollable = true;
    table.columns = ["Месяц", "План", "Факт"].map((name, j) => ({ id: `c${j}`, type: "text", name }));
    table.rows = Array.from({ length: 16 }, (_, j) => ({
      id: `r${j}`, values: { c0: String(j + 1), c1: String(i + j), c2: String(i + j * 2) },
    }));
    return { kind: "table", title, visualTable: table };
  }
  if (kind === 1) return { kind: "markdown", title, text: `## ${title}\n\n- **Доля** 27%\n- _Динамика_ 13%\n\n${text}` };
  if (kind === 2) return {
    kind: "notebook-output", title,
    outputs: [{ type: "table", headerRowCount: 0, rows: Array.from({ length: 12 }, (_, j) =>
      [i, j, i + j].map(value => ({ text: String(value) }))) }],
  };
  if (kind < 8) return { kind: "note", title, text, color: i % 2 ? "#facb7b" : "#b2e3e1" };
  if (kind < 14) return {
    kind: "shape", title, text: title,
    shape: { type: (["ellipse", "rectangle", "diamond"] as const)[i % 3], fill: "#88bfa9" },
  };
  return { kind: "text", title, text, textStyle: { fontSize: 16 } };
}

export function benchmarkBoard(count: 400 | 1000, zoom: number) {
  const columns = count === 1000 ? 35 : 25;
  const nodes: BoardNode[] = Array.from({ length: count }, (_, i) => ({
    id: String(i), type: "artifact", data: block(i),
    position: { x: (i % columns) * 224 + 5, y: Math.floor(i / columns) * 166 + 6 },
    width: i % 20 < 3 ? 210 : 186, height: 144,
  }));
  const edges = nodes.filter((_, i) => i % 5 === 3).map(({ id }) => ({
    id: "e" + id, source: id, target: String(Number(id) + 1), label: id,
  }));
  return { schemaVersion: 1 as const, nodes, edges, viewport: { x: 0, y: 0, zoom } };
}
