import {
  findObjectWindow,
  focusTargetError,
  type AgentArrangement,
  type AgentArrangementReceipt,
  type AgentFocusTarget,
  type AgentWindow,
} from "../../shared/agent-windows";
import type { AgentObjectLink } from "../../shared/agent-object-link";
import type { WorkspaceGridHandle, GridSizes } from "../components/WorkspaceGrid";
import type { PaneView } from "../workspace-panes";
import { planMove, planWindows, requireWindow, type WindowPlan } from "./window-layout";

export type WindowSnapshot = {
  view: PaneView;
  windows: AgentWindow[];
  sizes: GridSizes;
  floatingKey?: string;
};
export interface WindowControls {
  history: WindowSnapshot[];
  view: PaneView;
  floatingKey?: string;
  grid(): WorkspaceGridHandle | null;
  apply(plan: WindowPlan, signal: AbortSignal, restore?: WindowSnapshot): Promise<void>;
  close(item: AgentWindow, signal: AbortSignal): Promise<void>;
  preflight?(
    item: AgentWindow | AgentObjectLink,
    target: Omit<AgentFocusTarget, "windowId">,
    signal: AbortSignal,
  ): Promise<void>;
}

export interface WindowSurface {
  list(): AgentWindow[];
  open(target: AgentObjectLink, signal: AbortSignal): Promise<void>;
  jupyterConnection?: { id: string; profileScope?: string } | null;
  reveal(
    window: AgentWindow,
    target: AgentFocusTarget,
    signal: AbortSignal,
    fromLink?: boolean,
    keepLayout?: boolean,
  ): Promise<Element>;
  controls?: WindowControls;
}

function location(value: Omit<AgentFocusTarget, "windowId">) {
  const { nodeId, edgeId, slideId, cellId, line } = value;
  return { nodeId, edgeId, slideId, cellId, line };
}

export async function resolveWindow(
  surface: WindowSurface,
  destination: AgentFocusTarget | AgentObjectLink,
  signal: AbortSignal,
) {
  if ("kind" in destination) {
    let link = destination;
    if (link.kind === "notebook" || link.kind === "remote-file") {
      const connection = surface.jupyterConnection;
      if (
        !connection ||
        (connection.id !== link.connectionId &&
          !(link.profileScope && connection.profileScope === link.profileScope))
      )
        throw new Error("Подключите в Miracle сервер Jupyter, которому принадлежит ссылка.");
      link = { ...link, connectionId: connection.id };
    }
    await surface.controls?.preflight?.(link, link, signal);
    let item = findObjectWindow(surface.list(), link);
    if (!item) {
      await surface.open(link, signal);
      signal.throwIfAborted();
      item = findObjectWindow(surface.list(), link);
    }
    if (!item) throw new Error("Не удалось открыть документ по ссылке.");
    return { item, target: { windowId: item.windowId, ...location(link) } };
  }
  const windows = surface.list();
  const error = focusTargetError(windows, destination);
  if (error) throw new Error(error);
  const item = requireWindow(windows, destination.windowId);
  await surface.controls?.preflight?.(item, destination, signal);
  return { item, target: destination };
}

export function snapshot(surface: WindowSurface): WindowSnapshot | undefined {
  const controls = surface.controls;
  if (!controls) return;
  return {
    view: controls.view,
    sizes: controls.grid()?.sizes() ?? {},
    windows: surface.list(),
    floatingKey: controls.floatingKey,
  };
}

export async function restoreSnapshot(surface: WindowSurface, prior: WindowSnapshot, signal: AbortSignal) {
  const controls = surface.controls;
  if (!controls) throw new Error("Рабочая область недоступна.");
  const now = surface.list();
  const placements = prior.windows
    .filter((w) => {
      const current = now.find((item) => item.windowId === w.windowId);
      if (!current && w.kind !== "chat" && w.visible)
        throw new Error("Вкладка из прежней раскладки уже закрыта.");
      return w.visible || (current && current.pane !== w.pane);
    })
    .sort((a, b) => Number(a.visible) - Number(b.visible));
  await controls.apply({ view: prior.view, placements }, signal, prior);
  surface.controls?.grid()?.resize(prior.sizes);
}

function receipt(surface: WindowSurface, extra: Partial<AgentArrangementReceipt>): AgentArrangementReceipt {
  return {
    arranged: true,
    windows: surface.list().filter((w) => w.visible),
    canRestore: !!surface.controls?.history.length,
    ...extra,
  };
}

export async function arrangeWindows(surface: WindowSurface, request: AgentArrangement, signal: AbortSignal) {
  const initial = surface.controls;
  const before = snapshot(surface);
  if (!initial || !before) throw new Error("Не удалось получить раскладку рабочего пространства.");
  // A workspace switch invalidates both the saved views and any in-flight operation.
  const current = () => {
    signal.throwIfAborted();
    if (surface.controls?.history !== initial.history) throw new Error("Проект изменился.");
    return surface.controls;
  };
  const history = initial.history;
  const {
    closeWindowId,
    restore,
    moveWindowId,
    toWindowId,
    windows,
    leftPercent,
    topLeftPercent,
    topRightPercent,
  } = request;
  if (closeWindowId) {
    await current().close(requireWindow(before.windows, closeWindowId), signal);
    current();
    if (surface.list().some((w) => w.windowId === closeWindowId))
      throw new Error("Вкладка осталась открытой. Проверьте незавершённые правки.");
    // Layout undo must never reopen a closed document or silently lose it.
    const depth = [...history]
      .reverse()
      .findIndex((s) => s.windows.some((w) => w.windowId === closeWindowId && w.visible));
    if (depth >= 0) history.splice(0, history.length - depth);
    return receipt(surface, { closedWindowId: closeWindowId });
  }
  if (restore) {
    const prior = history.at(-1);
    if (!prior) throw new Error("Нет предыдущей раскладки в этом окне.");
    await restoreSnapshot(surface, prior, signal);
    current();
    history.pop();
    return receipt(surface, { restored: true });
  }
  const targets: AgentFocusTarget[] = [];
  let changed = false;
  try {
    let plan: WindowPlan | undefined;
    if (windows) {
      for (const cell of windows) {
        current();
        const dest = cell.target ?? { windowId: cell.windowId!, ...location(cell) };
        if (cell.target && !findObjectWindow(surface.list(), cell.target)) changed = true;
        const { target } = await resolveWindow(surface, dest, signal);
        targets.push(target);
      }
      const cells = windows.map((cell, index) => ({ ...cell, windowId: targets[index].windowId }));
      plan = planWindows(current().view, surface.list(), cells);
    } else if (moveWindowId && toWindowId) {
      plan = planMove(before.view, before.windows, moveWindowId, toWindowId, request.edge);
      targets.push({ windowId: moveWindowId });
    }
    if (plan) {
      changed = true;
      await current().apply(plan, signal);
    }
    if (leftPercent || topLeftPercent || topRightPercent) {
      const grid = current().grid();
      if (!grid) throw new Error("Разделители ещё недоступны.");
      grid.resize({ leftPercent, topLeftPercent, topRightPercent });
      changed = true;
    }
    const selected = windows?.findIndex((w) => w.focus) ?? -1;
    const focusIndex = selected >= 0 ? selected : targets.length - 1;
    const order = targets.map((_, i) => i).filter((i) => i !== focusIndex);
    if (focusIndex >= 0) order.push(focusIndex);
    for (const i of order) {
      current();
      const target = targets[i];
      const item = requireWindow(surface.list(), target.windowId);
      if (
        i === focusIndex ||
        target.nodeId ||
        target.edgeId ||
        target.slideId ||
        target.line ||
        target.cellId
      )
        await surface.reveal(item, target, signal, !!windows?.[i].target, true);
    }
    current();
    const actual = surface.list();
    for (const [i, target] of targets.entries()) {
      const w = requireWindow(actual, target.windowId);
      const cell = windows?.[i];
      if (!w.visible || (cell && (w.gridColumn !== cell.column || w.row !== (cell.row ?? 1))))
        throw new Error("Не удалось разместить все вкладки в заданных областях.");
    }
    history.push(before);
    if (history.length > 10) history.shift();
    return receipt(surface, targets.length ? { targets } : {});
  } catch (error) {
    if (changed && !signal.aborted && surface.controls?.history === history)
      await restoreSnapshot(surface, before, signal);
    throw error;
  }
}
