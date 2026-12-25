import type { BoardKind, BoardSummary } from "../shared/types";
import {
  orderedPanes,
  panesInTabGroup,
  placePaneTab,
  setPaneVisible,
  viewWithPanes,
  type Pane,
  type PaneEdge,
  type PaneView,
} from "./workspace-panes";

// The original two slot IDs double as document kinds in legacy presets.
export type CanvasSlot = BoardKind | "canvas3" | "canvas4";
export const canvasSlots: readonly CanvasSlot[] = ["board", "presentation", "canvas3", "canvas4"];
export const isCanvasKind = (value: unknown): value is BoardKind =>
  value === "board" || value === "presentation";
export const isCanvasSlot = (pane: Pane): pane is CanvasSlot =>
  isCanvasKind(pane) || pane === "canvas3" || pane === "canvas4";

export interface CanvasTab {
  id: string;
  name: string;
  kind: BoardKind;
  slot: CanvasSlot;
}
export interface CanvasTabs {
  tabs: CanvasTab[];
  selected: Partial<Record<CanvasSlot, string | null>>;
  library: Partial<Record<CanvasSlot, BoardKind>>;
}
export function legacyCanvasTabs(): CanvasTabs {
  return {
    tabs: [],
    selected: { board: null, presentation: null },
    library: { board: "board", presentation: "presentation" },
  };
}
const storageKey = (workspaceId: string) =>
  `miracle:canvas-tabs:${workspaceId}`;
export const selectedCanvasKey = (workspaceId: string, kind: BoardKind) =>
  `miracle:selected-${kind}:${workspaceId}`;
export function readCanvasTabs(workspaceId: string): CanvasTabs {
  try {
    const raw = JSON.parse(
      localStorage.getItem(storageKey(workspaceId)) ?? "null",
    );
    if (raw?.version !== 1 || !Array.isArray(raw.tabs))
      return legacyCanvasTabs();
    const seen = new Set<string>();
    const tabs: CanvasTab[] = [];
    for (const tab of raw.tabs) {
      if (
        !tab ||
        typeof tab.id !== "string" ||
        !tab.id ||
        seen.has(tab.id) ||
        typeof tab.name !== "string" ||
        !isCanvasKind(tab.kind) ||
        !canvasSlots.includes(tab.slot)
      )
        continue;
      tabs.push({ id: tab.id, name: tab.name, kind: tab.kind, slot: tab.slot });
      seen.add(tab.id);
    }
    const selected: CanvasTabs["selected"] = { board: null, presentation: null };
    const library: CanvasTabs["library"] = {};
    for (const slot of canvasSlots) {
      const current = raw.selected?.[slot];
      const kind = raw.library?.[slot];
      if (isCanvasKind(kind)) library[slot] = kind;
      const documents = tabs.filter((tab) => tab.slot === slot);
      if (!documents.length && !library[slot] && current === undefined) continue;
      selected[slot] = current === null && library[slot]
        ? null
        : (documents.find((tab) => tab.id === current)?.id ?? documents[0]?.id ?? null);
    }
    return { tabs, selected, library };
  } catch {
    return legacyCanvasTabs();
  }
}
export function saveCanvasTabs(workspaceId: string, layout: CanvasTabs) {
  localStorage.setItem(
    storageKey(workspaceId),
    JSON.stringify({ version: 1, ...layout }),
  );
}
/** Older saved views can retain empty canvas slots as background tabs. */
export function removeEmptyCanvasSlots(
  view: PaneView,
  layout: CanvasTabs,
): PaneView {
  for (const slot of canvasSlots) {
    if (!layout.library[slot] && !layout.tabs.some((tab) => tab.slot === slot))
      view = setPaneVisible(view, slot, false);
  }
  return view;
}
export function putCanvasTab(
  layout: CanvasTabs,
  document: Pick<BoardSummary, "id" | "name">,
  kind: BoardKind,
  slot: CanvasSlot,
  activate = true,
): CanvasTabs {
  const prior = layout.tabs.find((tab) => tab.id === document.id);
  if (
    !layout.library[slot] &&
    prior?.slot === slot &&
    prior.name === document.name &&
    (!activate || layout.selected[slot] === document.id)
  )
    return layout;
  const tab = { id: document.id, name: document.name, kind, slot };
  const tabs = prior
    ? layout.tabs.map((item) => (item.id === tab.id ? tab : item))
    : [...layout.tabs, tab];
  const selected = { ...layout.selected };
  if (prior && prior.slot !== slot && selected[prior.slot] === tab.id)
    selected[prior.slot] =
      tabs.filter((item) => item.slot === prior.slot).at(-1)?.id ?? null;
  if (activate || !selected[slot]) selected[slot] = tab.id;
  const library = { ...layout.library };
  delete library[slot];
  return { tabs, selected, library };
}
export function removeCanvasTab(layout: CanvasTabs, id: string): CanvasTabs {
  const prior = layout.tabs.find((tab) => tab.id === id);
  if (!prior) return layout;
  const tabs = layout.tabs.filter((tab) => tab.id !== id);
  const selected = { ...layout.selected };
  if (selected[prior.slot] === id)
    selected[prior.slot] =
      tabs.filter((tab) => tab.slot === prior.slot).at(-1)?.id ?? null;
  return { ...layout, tabs, selected };
}
export function placeCanvasDocument(
  view: PaneView,
  layout: CanvasTabs,
  doc: Pick<BoardSummary, "id" | "name">,
  kind: BoardKind,
  target?: Pane,
  replaceId?: string,
  edge?: PaneEdge,
) {
  const existing = layout.tabs.find((tab) => tab.id === doc.id)?.slot;
  const group = target && panesInTabGroup(view, target);
  const replaced = layout.tabs.find(
    (tab) => tab.id === replaceId && group?.includes(tab.slot),
  );
  let slot: CanvasSlot = kind;
  if (replaced) slot = replaced.slot;
  else if (!edge && existing && (!group || group.includes(existing))) slot = existing;
  else if (target)
    slot = targetCanvasSlot(view, target, kind, edge);
  if (target) layout = freeCanvasSlot(view, layout, slot, target, edge);
  for (const other of canvasSlots) {
    if (other === slot || layout.library[other] !== kind) continue;
    // A pending library picks its last-used document on mount. An explicit
    // choice in this column supersedes that pending selection.
    const library = { ...layout.library };
    delete library[other];
    layout = {
      ...layout,
      library,
      selected: {
        ...layout.selected,
        [other]:
          layout.selected[other] ??
          layout.tabs.find((tab) => tab.slot === other)?.id ??
          null,
      },
    };
  }
  let nextLayout = putCanvasTab(layout, doc, kind, slot);
  if (replaced && replaced.id !== doc.id) {
    const replacement = nextLayout.tabs.find((tab) => tab.id === doc.id)!;
    const tabs = nextLayout.tabs
      .filter((tab) => tab.id !== doc.id)
      .map((tab) => (tab.id === replaced.id ? replacement : tab));
    nextLayout = { ...removeCanvasTab(nextLayout, replaced.id), tabs };
  }
  const nextView = target
    ? placePaneTab(view, slot, target, edge)
    : viewWithPanes([slot], slot);
  const visible = removeEmptyCanvasSlots(nextView, nextLayout);
  return {
    layout: nextLayout,
    view: { ...visible, focusedPane: slot },
  };
}

function primaryCanvasSlot(view: PaneView, pane: Pane) {
  return isCanvasSlot(pane) ? pane : panesInTabGroup(view, pane).find(isCanvasSlot);
}

// Legacy tab groups may hold multiple slots. Keep the documents of a
// redundant slot in their original group when another pane needs that slot.
export function freeCanvasSlot(
  view: PaneView, layout: CanvasTabs, slot: CanvasSlot, target: Pane, edge?: PaneEdge,
): CanvasTabs {
  const peer = orderedPanes(view).find((pane) => panesInTabGroup(view, pane).includes(slot));
  if (!peer || (!edge && peer === target)) return layout;
  const retained = primaryCanvasSlot(view, peer);
  if (!retained || retained === slot) return layout;
  return {
    ...layout,
    tabs: layout.tabs.map(tab => tab.slot === slot ? { ...tab, slot: retained } : tab),
    selected: { ...layout.selected, [slot]: null },
  };
}

export function targetCanvasSlot(
  view: PaneView,
  target: Pane,
  preferred: CanvasSlot,
  edge?: PaneEdge,
): CanvasSlot {
  const own = primaryCanvasSlot(view, target);
  if (!edge && own) return own;
  const used = new Set(orderedPanes(view).map(pane => primaryCanvasSlot(view, pane)));
  if (!used.has(preferred)) return preferred;
  return canvasSlots.find(slot => !used.has(slot)) ?? preferred;
}
