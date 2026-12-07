import type { BoardKind, BoardSummary } from "../shared/types";
import {
  orderedPanes,
  panesInTabGroup,
  placePaneTab,
  setPaneVisible,
  type Pane,
  type PaneView,
} from "./workspace-panes";

// The two existing canvas panel IDs remain resize/layout slots. Either can host any document kind.
export type CanvasSlot = BoardKind;
export const canvasSlots: readonly CanvasSlot[] = ["board", "presentation"];
export const otherCanvasSlot = (slot: CanvasSlot): CanvasSlot =>
  slot === "board" ? "presentation" : "board";
export const isCanvasSlot = (pane: Pane): pane is CanvasSlot =>
  pane === "board" || pane === "presentation";

export interface CanvasTab {
  id: string;
  name: string;
  kind: BoardKind;
  slot: CanvasSlot;
}
export interface CanvasTabs {
  tabs: CanvasTab[];
  selected: Record<CanvasSlot, string | null>;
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
        !canvasSlots.includes(tab.kind) ||
        !canvasSlots.includes(tab.slot)
      )
        continue;
      tabs.push({ id: tab.id, name: tab.name, kind: tab.kind, slot: tab.slot });
      seen.add(tab.id);
    }
    const selected = {
      board: null,
      presentation: null,
    } as CanvasTabs["selected"];
    const library: CanvasTabs["library"] = {};
    for (const slot of canvasSlots) {
      const match = tabs.find(
        (tab) => tab.slot === slot && tab.id === raw.selected?.[slot],
      );
      selected[slot] =
        raw.selected?.[slot] === null &&
        canvasSlots.includes(raw.library?.[slot])
          ? null
          : (match?.id ?? tabs.find((tab) => tab.slot === slot)?.id ?? null);
      if (canvasSlots.includes(raw.library?.[slot]))
        library[slot] = raw.library[slot];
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
  keepSplit = false,
  replaceId?: string,
) {
  const existing = layout.tabs.find((tab) => tab.id === doc.id)?.slot;
  const group = target && panesInTabGroup(view, target);
  const replaced = layout.tabs.find(
    (tab) => tab.id === replaceId && group?.includes(tab.slot),
  );
  let slot = kind;
  if (replaced) slot = replaced.slot;
  else if (existing && (!group || group.includes(existing))) slot = existing;
  else if (target)
    slot = isCanvasSlot(target) ? target : targetCanvasSlot(view, target, kind);
  const columns = orderedPanes(view);
  const peer = columns.find((pane) => pane !== target);
  if (
    peer &&
    canvasSlots.every((item) => panesInTabGroup(view, peer).includes(item))
  ) {
    // Older layouts can stack both canvas slots in the peer column. Keep its
    // documents together when freeing the slot required by this column.
    const retained = isCanvasSlot(peer)
      ? peer
      : panesInTabGroup(view, peer).find(isCanvasSlot)!;
    slot = otherCanvasSlot(retained);
    layout = {
      ...layout,
      tabs: layout.tabs.map((tab) =>
        tab.slot === slot ? { ...tab, slot: retained } : tab,
      ),
    };
  }
  const other = otherCanvasSlot(slot);
  if (layout.library[other] === kind) {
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
    ? placePaneTab(view, slot, target)
    : { mode: slot, focusedPane: slot };
  let visible = removeEmptyCanvasSlots(nextView, nextLayout);
  if (keepSplit && columns.length === 2 && orderedPanes(visible).length === 1) {
    // The source had no other tab to show. The unused editor group keeps the
    // empty column available on the same side, including after a reload.
    const spare = panesInTabGroup(visible, slot).includes("sql")
      ? "secondary"
      : "sql";
    const edge = columns[0] === target ? "right" : "left";
    visible = placePaneTab(visible, spare, slot, edge);
  }
  return {
    layout: nextLayout,
    view: { ...visible, focusedPane: slot },
  };
}

export function targetCanvasSlot(
  view: PaneView,
  target: Pane,
  preferred: CanvasSlot,
  edge?: "left" | "right",
): CanvasSlot {
  const own = panesInTabGroup(view, target).find(isCanvasSlot);
  if (own) return edge ? otherCanvasSlot(own) : own;
  const other = orderedPanes(view).find((p) => p !== target);
  const opposite = other && panesInTabGroup(view, other).find(isCanvasSlot);
  return opposite ? otherCanvasSlot(opposite) : preferred;
}
