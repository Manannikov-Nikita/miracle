import type { AgentArrangementWindow, AgentWindow } from "../../shared/agent-windows";
import { canvasSlots, isCanvasSlot } from "../canvas-tabs";
import type { GridSizes } from "../components/WorkspaceGrid";
import {
  canSplitPane,
  chatPanes,
  editorPanes,
  isChatPane,
  orderedPanes,
  paneColumns,
  panesInTabGroup,
  placePaneTab,
  setPaneVisible,
  viewWithColumns,
  type Pane,
  type PaneEdge,
  type PaneView,
} from "../workspace-panes";

export type WindowPlacement = Pick<AgentWindow, "windowId" | "pane">;
export type WindowPlan = { view: PaneView; placements: WindowPlacement[] };

export function windowPosition(view: PaneView, pane: Pane, sizes: GridSizes) {
  const columns = paneColumns(view);
  const c = columns.findIndex((column) =>
    column.some((owner) => panesInTabGroup(view, owner).includes(pane)),
  );
  if (c < 0) return {};
  const r = columns[c].findIndex((owner) => panesInTabGroup(view, owner).includes(pane));
  const top = c === 0 ? sizes.topLeftPercent : sizes.topRightPercent;
  const percent = (index: number, first?: number) =>
    first === undefined ? undefined : Math.round((index === 0 ? first : 100 - first) * 100) / 100;
  return {
    gridColumn: c === 0 ? (1 as const) : (2 as const),
    row: r === 0 ? (1 as const) : (2 as const),
    widthPercent: columns.length === 1 ? 100 : percent(c, sizes.leftPercent),
    heightPercent: columns[c].length === 1 ? 100 : percent(r, top),
  };
}

function slots(pane: Pane): readonly Pane[] {
  return isCanvasSlot(pane) ? canvasSlots : isChatPane(pane) ? chatPanes : editorPanes;
}

function availableSlot(pane: Pane, used: Set<Pane>, windows: AgentWindow[]) {
  const available = slots(pane).filter((slot) => !used.has(slot));
  const slot = available.find((p) => !windows.some((w) => w.pane === p)) ?? available[0];
  if (!slot) throw new Error("Нет свободной области для этой вкладки.");
  return slot;
}

export function requireWindow(windows: AgentWindow[], id: string) {
  const item = windows.find((w) => w.windowId === id);
  if (!item) throw new Error("Вкладка уже закрыта. Обновите список окон.");
  return item;
}

// A slot owns a stack of tabs. A cell can display only one tab from that stack.
// Keep every unique slot and move only the second and subsequent members.
export function planWindows(
  view: PaneView,
  windows: AgentWindow[],
  cells: (AgentArrangementWindow & { windowId: string })[],
): WindowPlan {
  const requested = cells.map((cell) => requireWindow(windows, cell.windowId));
  if (new Set(requested).size !== requested.length)
    throw new Error("Одна вкладка не может занимать две области.");
  const reserved = new Set(requested.map((w) => w.pane));
  const assigned = new Set<Pane>();
  const columns: Pane[][] = [[], []];
  const placements = requested.map(({ windowId, pane }, index) => {
    if (assigned.has(pane)) pane = availableSlot(pane, reserved, windows);
    assigned.add(pane);
    reserved.add(pane);
    const { column, row = 1 } = cells[index];
    columns[column - 1][row - 1] = pane;
    return { windowId, pane };
  });
  const focus = placements[cells.findIndex((cell) => cell.focus)] ?? placements[placements.length - 1];
  // Retain background tabs on the first strip when several members are separated.
  const groups = view.tabGroups?.map((group) => {
    const owner = group.find((p) => assigned.has(p));
    return group.filter((p) => p === owner || !assigned.has(p));
  });
  return { view: viewWithColumns(columns, focus.pane, groups), placements };
}

export function planMove(
  view: PaneView,
  windows: AgentWindow[],
  id: string,
  destination: string,
  edge?: PaneEdge,
): WindowPlan {
  const source = requireWindow(windows, id);
  const target = requireWindow(windows, destination);
  const active = orderedPanes(view);
  let owner = active.find((p) => panesInTabGroup(view, p).includes(target.pane));
  if (!owner || id === destination) throw new Error("Укажите другую вкладку в видимой области назначения.");
  const strip = panesInTabGroup(view, owner);
  if (edge && owner !== target.pane) {
    view = placePaneTab(view, target.pane, owner);
    owner = target.pane;
  }
  const shared = windows.some((w) => w.windowId !== id && w.pane === source.pane);
  const sibling = !edge && strip.find((p) => slots(source.pane).includes(p));
  let pane = source.pane;
  if (sibling) pane = sibling;
  else if (shared) {
    const used = new Set(active.flatMap((p) => panesInTabGroup(view, p)));
    used.add(source.pane);
    pane = availableSlot(pane, used, windows);
  }
  // Release the old cell first when moving the only tab in it.
  if (!shared && !strip.includes(source.pane)) view = setPaneVisible(view, source.pane, false);
  if (edge && !canSplitPane(view, owner, edge))
    throw new Error("Можно показать до двух колонок и двух строк в каждой.");
  const next = placePaneTab(view, pane, owner, edge);
  if (!orderedPanes(next).includes(pane) || (edge && next === view))
    throw new Error("Не удалось переместить вкладку. Задайте расположение всех окон.");
  const placements = [{ windowId: id, pane }];
  if (edge) placements.unshift({ windowId: destination, pane: target.pane });
  return { view: next, placements };
}
