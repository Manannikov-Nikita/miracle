import type { BoardDocument, BoardNode, BoardNodeData } from "./types.js";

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

const defaultTableTitle = /^Таблица [1-9]\d*$/u;

function tableTitleAllocator(nodes: readonly BoardNode[]) {
  const reserved = new Set(nodes.map((node) => node.data.title.trim()));
  let number = 1;
  return () => {
    while (reserved.has(`Таблица ${number}`)) number++;
    return `Таблица ${number++}`;
  };
}

export function nextBoardTableTitle(nodes: readonly BoardNode[] = []) {
  const allocate = tableTitleAllocator(nodes);
  // A board opened by an older client may still contain unnamed tables.
  for (const node of nodes) {
    if (isBoardTableCard(node.data) && !node.data.title.trim()) allocate();
  }
  return allocate();
}

// Number legacy blank titles in board order. When inserting nodes, also resolve
// collisions of default names without changing the titles already on the board.
export function withBoardTableTitles(
  document: BoardDocument,
  existingNodes?: readonly BoardNode[],
): BoardDocument {
  if (document.kind === "presentation") return document;
  if (
    !existingNodes &&
    !document.nodes.some(
      (node) => isBoardTableCard(node.data) && !node.data.title.trim(),
    )
  )
    return document;
  const existingIds =
    existingNodes && new Set(existingNodes.map((node) => node.id));
  const claimed = new Set<string>();
  if (existingIds) {
    for (const node of document.nodes) {
      if (existingIds.has(node.id) || !isBoardTableCard(node.data))
        claimed.add(node.data.title.trim());
    }
  }
  const allocate = tableTitleAllocator(document.nodes);
  let changed = false;
  const nodes = document.nodes.map((node) => {
    if (!isBoardTableCard(node.data)) return node;
    const title = node.data.title.trim();
    const incomingDefault =
      existingIds && !existingIds.has(node.id) && defaultTableTitle.test(title);
    if (title && !(incomingDefault && claimed.has(title))) {
      claimed.add(title);
      return node;
    }
    changed = true;
    return { ...node, data: { ...node.data, title: allocate() } };
  });
  return changed ? { ...document, nodes } : document;
}
