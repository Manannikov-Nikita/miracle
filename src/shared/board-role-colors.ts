import { resolveRoleColor, type RoleColors } from "./color-roles.js";
import type {
  BoardDocument,
  BoardEdge,
  BoardNode,
  BoardNodeData,
  ChartSpec,
  SlideTableSpec,
  TableAppearance,
  TableSpec,
} from "./types.js";

// Project only known paint fields. A label, query, cell or custom chart may
// contain the exact same string. Never rewrite those or persist this view.
function paint<T extends object>(
  source: T,
  colors: RoleColors,
  ...keys: (keyof T)[]
): T {
  let result = source;
  for (const key of keys) {
    const value = source[key];
    if (typeof value !== "string") continue;
    const resolved = resolveRoleColor(value, colors);
    if (resolved === value) continue;
    if (result === source) result = { ...source };
    result[key] = resolved as T[keyof T];
  }
  return result;
}

// Preserve the array and each unmodified item for memoized canvas components.
function projectItems<T>(items: T[], project: (item: T) => T): T[] {
  let result = items;
  for (let i = 0; i < items.length; i++) {
    const next = project(items[i]);
    if (next === items[i]) continue;
    if (result === items) result = items.slice();
    result[i] = next;
  }
  return result;
}

export function resolveSurfaceColors<T extends { color?: string }>(surface: T, colors: RoleColors): T {
  return paint(surface, colors, "color");
}

function resolveSurface<T extends ChartSpec | SlideTableSpec>(spec: T, colors: RoleColors): T {
  if (!spec.surface) return spec;
  const surface = resolveSurfaceColors(spec.surface, colors);
  return surface === spec.surface ? spec : { ...spec, surface };
}

export function resolveChartColors(chart: ChartSpec, colors: RoleColors): ChartSpec {
  return resolveSurface(chart, colors);
}

export function resolveTableAppearanceColors(
  appearance: TableAppearance,
  colors: RoleColors,
): TableAppearance {
  return paint(
    appearance,
    colors,
    "headerBackground", "headerColor", "rowBackground", "rowColor", "alternateBackground",
  );
}

export function resolveTableColors(table: TableSpec, colors: RoleColors): TableSpec {
  if (!table.appearance) return table;
  const appearance = resolveTableAppearanceColors(table.appearance, colors);
  return appearance === table.appearance ? table : { ...table, appearance };
}

export function resolveBoardDataColors(data: BoardNodeData, colors: RoleColors): BoardNodeData {
  let result = paint(data, colors, "titleColor", "subtitleColor", "color");
  function update<K extends keyof BoardNodeData>(key: K, value: BoardNodeData[K]) {
    if (value === data[key]) return;
    if (result === data) result = { ...data };
    result[key] = value;
  }
  if (data.kind === "frame")
    update("frame", paint(data.frame, colors, "background"));
  if (data.shape)
    update("shape", paint(data.shape, colors, "fill", "stroke", "textColor"));
  if (data.textStyle)
    update("textStyle", paint(data.textStyle, colors, "textColor", "background"));
  if (data.textRuns)
    update("textRuns", projectItems(data.textRuns, (run) => paint(run, colors, "textColor")));
  if (data.chart) update("chart", resolveChartColors(data.chart, colors));
  if (data.slideTable) update("slideTable", resolveSurface(data.slideTable, colors));
  if (data.table) update("table", resolveTableColors(data.table, colors));
  if (data.linkedView) {
    const table = resolveTableColors(data.linkedView.table, colors);
    if (table !== data.linkedView.table)
      update("linkedView", { ...data.linkedView, table });
  }
  return result;
}

export function resolveBoardNodeColors(node: BoardNode, colors: RoleColors): BoardNode {
  const data = resolveBoardDataColors(node.data, colors);
  return data === node.data ? node : { ...node, data };
}

export function resolveBoardEdgeColors(edge: BoardEdge, colors: RoleColors): BoardEdge {
  if (!edge.appearance) return edge;
  const appearance = paint(edge.appearance, colors, "color");
  return appearance === edge.appearance ? edge : { ...edge, appearance };
}

export function resolveBoardDocumentColors(document: BoardDocument, colors: RoleColors): BoardDocument {
  const nodes = projectItems(document.nodes, (node) => resolveBoardNodeColors(node, colors));
  const edges = projectItems(document.edges, (edge) => resolveBoardEdgeColors(edge, colors));
  return nodes === document.nodes && edges === document.edges
    ? document
    : { ...document, nodes, edges };
}
