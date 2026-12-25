export const editorPanes = ["sql", "secondary", "tertiary", "quaternary"] as const;
export type EditorPane = typeof editorPanes[number];
export const chatPanes = ["chat", "chat2", "chat3", "chat4"] as const;
export type ChatPane = typeof chatPanes[number];
export type Pane = EditorPane | "board" | "presentation" | "canvas3" | "canvas4" | ChatPane;
export type PaneEdge = "left" | "right" | "top" | "bottom";
export const isChatPane = (pane?: Pane | null): pane is ChatPane =>
  chatPanes.some(slot => slot === pane);
export const isEditorPane = (pane?: string | null): pane is EditorPane =>
  editorPanes.some(slot => slot === pane);
export type PairMode =
  | "split"
  | "sql-presentation"
  | "board-presentation"
  | "editors"
  | "sql-chat"
  | "board-chat"
  | "presentation-chat"
  | "chats"
  | "sql-chat2"
  | "secondary-chat2"
  | "board-chat2"
  | "presentation-chat2"
  | "secondary-board"
  | "secondary-presentation"
  | "secondary-chat";
export type PaneMode = Pane | PairMode | "none" | "grid";

export const PANE_ORDER: readonly Pane[] = [
  ...editorPanes,
  "board", "presentation", "canvas3", "canvas4",
  ...chatPanes,
];
export const PANES_BY_MODE: Record<PaneMode, readonly Pane[]> = {
  split: ["sql", "board"],
  editors: ["sql", "secondary"],
  "sql-chat": ["sql", "chat"],
  "board-chat": ["board", "chat"],
  "presentation-chat": ["presentation", "chat"],
  chats: ["chat", "chat2"],
  "sql-chat2": ["sql", "chat2"],
  "secondary-chat2": ["secondary", "chat2"],
  "board-chat2": ["board", "chat2"],
  "presentation-chat2": ["presentation", "chat2"],
  "secondary-board": ["secondary", "board"],
  "secondary-presentation": ["secondary", "presentation"],
  "secondary-chat": ["secondary", "chat"],
  secondary: ["secondary"],
  chat: ["chat"],
  chat2: ["chat2"],
  "sql-presentation": ["sql", "presentation"],
  "board-presentation": ["board", "presentation"],
  sql: ["sql"],
  board: ["board"],
  presentation: ["presentation"],
  tertiary: ["tertiary"],
  quaternary: ["quaternary"],
  chat3: ["chat3"],
  chat4: ["chat4"],
  canvas3: ["canvas3"],
  canvas4: ["canvas4"],
  none: [],
  grid: [], // Dynamic layouts use PaneView.columns.
};

export const PANE_MIN_WIDTH: Record<Pane, number> = {
  sql: 340,
  secondary: 340,
  tertiary: 340,
  quaternary: 340,
  chat: 285,
  chat2: 285,
  chat3: 285,
  chat4: 285,
  board: 400,
  presentation: 400,
  canvas3: 400,
  canvas4: 400,
};

const PAIR_DEFAULTS: Partial<Record<PairMode, number>> = {
  split: 45,
  "sql-presentation": 45,
  "board-presentation": 50,
};

export function isPaneMode(value: unknown): value is PaneMode {
  return typeof value === "string" && Object.hasOwn(PANES_BY_MODE, value);
}

export function isPairMode(mode: PaneMode): mode is PairMode {
  return PANES_BY_MODE[mode].length === 2;
}

export interface PaneView {
  mode: PaneMode;
  focusedPane: Pane | null;
  reversed?: boolean;
  tabGroups?: Pane[][];
  /** Active panes, top to bottom within each physical column. */
  columns?: Pane[][];
  /** Transient left column for returning from three panes to the same four. */
  expandedLeft?: [Pane, Pane];
}

/** Only groups with multiple tabs need extra state in the saved legacy view. */
export function readTabGroups(
  value: unknown,
  active: readonly Pane[] = [],
): Pane[][] | undefined {
  if (!Array.isArray(value)) return;
  const seen = new Set<Pane>();
  const groups: Pane[][] = [];
  for (const group of value) {
    if (
      !Array.isArray(group) ||
      group.length < 2 ||
      active.filter((p) => group.includes(p)).length > 1
    )
      continue;
    if (
      !group.every((pane) => PANE_ORDER.includes(pane) && !seen.has(pane)) ||
      new Set(group).size !== group.length ||
      group.filter(isEditorPane).length > 1 ||
      group.filter(isChatPane).length > 1
    )
      continue;
    for (const pane of group) seen.add(pane);
    groups.push(group);
  }
  return groups.length ? groups : undefined;
}

export function panesInTabGroup(view: PaneView, pane: Pane): Pane[] {
  return view.tabGroups?.find((tabs) => tabs.includes(pane)) ?? [pane];
}

export function paneColumns(view: PaneView): Pane[][] {
  if (view.mode === "grid") return view.columns ?? [];
  const panes = PANES_BY_MODE[view.mode].map(p => [p]);
  return view.reversed ? panes.reverse() : panes;
}

export function orderedPanes(view: PaneView): readonly Pane[] {
  return paneColumns(view).flat();
}

export function readPaneView(saved: Partial<PaneView>): PaneView {
  if (!isPaneMode(saved.mode)) return { mode: "split", focusedPane: null };
  let columns: Pane[][];
  if (saved.mode === "grid") {
    const grid = saved.columns;
    if (!Array.isArray(grid) || !grid.length || grid.length > 2 ||
        !grid.every(c => Array.isArray(c) && c.length && c.length <= 2 && c.every(p => PANE_ORDER.includes(p))) ||
        new Set(grid.flat()).size !== grid.flat().length)
      return { mode: "split", focusedPane: null };
    columns = grid;
  } else {
    columns = paneColumns({ mode: saved.mode, focusedPane: null, reversed: saved.reversed === true });
  }
  const active = columns.flat();
  return {
    ...viewWithColumns(columns, null, readTabGroups(saved.tabGroups, active)),
    focusedPane: saved.focusedPane && active.includes(saved.focusedPane) ? saved.focusedPane : null,
  };
}

function withTabGroups(view: PaneView, groups?: Pane[][]): PaneView {
  const tabGroups = readTabGroups(groups, orderedPanes(view));
  return tabGroups ? { ...view, tabGroups } : view;
}

/** Preserve existing one- and two-pane modes, including their saved divider sizes. */
export function viewWithColumns(columns: Pane[][], focus: Pane | null, groups?: Pane[][]): PaneView {
  columns = columns.filter(column => column.length);
  const panes = columns.flat();
  const focusedPane = focus && panes.includes(focus) ? focus : (panes[0] ?? null);
  const mode = panes.length === columns.length &&
    (Object.keys(PANES_BY_MODE) as PaneMode[]).find(key => {
      const pair = PANES_BY_MODE[key];
      return key !== "grid" && panes.length === pair.length && panes.every(p => pair.includes(p));
    });
  return withTabGroups(mode
    ? { mode, focusedPane, reversed: panes.length === 2 && PANES_BY_MODE[mode][0] !== panes[0] }
    : { mode: "grid", columns, focusedPane }, groups);
}

export function viewWithPanes(panes: readonly Pane[], focus: Pane | null): PaneView {
  return viewWithColumns(panes.map(p => [p]), focus);
}

export function canSplitPane(view: PaneView, target: Pane, edge: PaneEdge) {
  const columns = paneColumns(view);
  const own = columns.find(c => c.includes(target));
  return !!own && (edge === "left" || edge === "right" ? columns.length < 2 : own.length < 2);
}

/** Preserve the top of each column and fill the right-hand stack first. */
export function gridPreset(view: PaneView, count: 3 | 4): PaneView {
  if (orderedPanes(view).length === count && paneColumns(view)[1]?.length === 2) return view;
  const [left = [], right = []] = paneColumns(view).map(column => [...column]);
  let expandedLeft: PaneView["expandedLeft"];
  if (count === 3 && left.length === 2) {
    if (right.length === 2) expandedLeft = [left[0], left[1]];
    const [other] = left.splice(view.focusedPane === left[1] ? 0 : 1, 1);
    if (right.length < 2) right.push(other);
  }
  if (count === 4 && view.expandedLeft)
    return viewWithColumns([view.expandedLeft, right], view.focusedPane, view.tabGroups);
  const used = [...left, ...right].flatMap(pane => panesInTabGroup(view, pane));
  const free = editorPanes.filter(pane => !used.includes(pane));
  if (!left.length) left.push(free.shift()!);
  while (right.length < 2) right.push(free.shift()!);
  if (count === 4 && left.length === 1) left.push(free.shift()!);
  const next = viewWithColumns([left, right], view.focusedPane, view.tabGroups);
  return expandedLeft ? { ...next, expandedLeft } : next;
}

export function swapPaneColumns(view: PaneView): PaneView {
  const columns = [...paneColumns(view)];
  if (columns.length === 2) columns.reverse();
  else if (columns[0]?.length === 2) columns[0] = [...columns[0]].reverse();
  else return view;
  return viewWithColumns(columns, view.focusedPane, view.tabGroups);
}

export function placePaneTab(
  view: PaneView,
  source: Pane,
  target: Pane,
  edge?: PaneEdge,
): PaneView {
  const active = orderedPanes(view);
  if (!active.includes(target)) return view;
  const targetTabs = panesInTabGroup(view, target);
  const sourceTabs = panesInTabGroup(view, source);
  const remaining = sourceTabs.filter(p => p !== source);
  const groups = (view.tabGroups ?? []).map(tabs => tabs.filter(p => p !== source));
  const columns = paneColumns(view);
  if (edge) {
    if (!canSplitPane(view, target, edge)) return view;
    const anchor = target === source ? remaining.at(-1) : target;
    if (!anchor) return view;
    const split = columns.map(column => column.flatMap(pane => {
      if (pane === target) {
        if (edge === "top") return [source, anchor];
        if (edge === "bottom") return [anchor, source];
        return [anchor];
      }
      return pane === source ? remaining.slice(-1) : [pane];
    }));
    if (edge === "left") split.unshift([source]);
    if (edge === "right") split.push([source]);
    return viewWithColumns(split, source, groups);
  }
  if (targetTabs.includes(source))
    return viewWithColumns(columns.map(c => c.map(p => p === target ? source : p)), source, view.tabGroups);
  // Editors and chats each own one group of documents per tab strip.
  if ((isEditorPane(source) && targetTabs.some(isEditorPane)) ||
      (isChatPane(source) && targetTabs.some(isChatPane))) return view;
  const next = columns.map(c => c.flatMap(pane => {
    if (pane === target) return [source];
    return pane === source ? remaining.slice(-1) : [pane];
  }));
  return viewWithColumns(next, source, [
    ...groups.filter(tabs => !tabs.includes(target)),
    [...targetTabs, source],
  ]);
}

export function selectPaneMode(view: PaneView, mode: PaneMode): PaneView {
  if (view.mode === mode || mode === "grid") return view;
  const panes = PANES_BY_MODE[mode];
  const focusedPane = view.focusedPane && panes.includes(view.focusedPane)
    ? view.focusedPane : (panes[0] ?? null);
  return withTabGroups({ mode, focusedPane }, view.tabGroups);
}

/** Prefer the same row of the opposite column, then the other row. */
export function neighborPane(view: PaneView, pane: Pane) {
  const columns = paneColumns(view);
  const index = columns.findIndex(c => c.includes(pane));
  if (index < 0) return;
  const other = columns[1 - index];
  return other?.[columns[index].indexOf(pane)] ?? other?.[0] ?? columns[index].find(p => p !== pane);
}

export function openBeside(view: PaneView, anchor: Pane, pane: Pane): PaneView {
  if (view.mode === "grid") {
    const owner = orderedPanes(view).find(p => panesInTabGroup(view, p).includes(pane));
    if (owner && owner !== anchor) return placePaneTab(view, pane, owner);
    if (canSplitPane(view, anchor, "right")) return placePaneTab(view, pane, anchor, "right");
    if (canSplitPane(view, anchor, "bottom")) return placePaneTab(view, pane, anchor, "bottom");
    const neighbor = neighborPane(view, anchor) ?? anchor;
    if (canSplitPane(view, neighbor, "bottom")) return placePaneTab(view, pane, neighbor, "bottom");
    // At capacity prefer a compatible strip over hiding an existing group.
    for (const target of [neighbor, ...orderedPanes(view)]) {
      const next = placePaneTab(view, pane, target);
      if (next !== view) return next;
    }
    return view;
  }
  const rightAnchor = orderedPanes(view)[1] === anchor;
  return withTabGroups(
    viewWithPanes(rightAnchor ? [pane, anchor] : [anchor, pane], pane),
    view.tabGroups,
  );
}

export function setPaneVisible(
  view: PaneView,
  pane: Pane,
  visible?: boolean,
): PaneView {
  const panes = orderedPanes(view);
  const shown = panes.includes(pane);
  const tabs = panesInTabGroup(view, pane);
  if (!shown && visible === false && tabs.length > 1)
    return {
      ...view,
      tabGroups: readTabGroups(view.tabGroups?.map(group => group.filter(p => p !== pane))),
    };
  if (shown === (visible ?? !shown)) return view;
  const activeSibling = shown ? tabs.find(p => p !== pane) : panes.find(p => tabs.includes(p));
  if (!shown && activeSibling) return placePaneTab(view, pane, activeSibling);
  if (shown) {
    const columns = paneColumns(view);
    const sameColumn = columns.find(c => c.includes(pane))?.find(p => p !== pane);
    const next = columns.map(c => c.flatMap(p => p === pane ? (activeSibling ? [activeSibling] : []) : [p]));
    return viewWithColumns(next, view.focusedPane === pane ? activeSibling ?? sameColumn ?? null : view.focusedPane,
      view.tabGroups?.map(group => group.filter(p => p !== pane)));
  }
  if (panes.length >= 2) {
    const anchor = view.focusedPane ?? panes[0];
    const next = openBeside(view, anchor, pane);
    return {
      ...next,
      reversed: view.reversed ? next.reversed : false,
      focusedPane: anchor,
    };
  }
  const next = viewWithPanes([...panes, pane], view.focusedPane);
  return withTabGroups({ ...next, reversed: false }, view.tabGroups);
}

function pairStorageKey(workspaceId: string, mode: PairMode) {
  const prefix = `miracle:workspace-layout:${workspaceId}`;
  return mode === "split" ? prefix : `${prefix}:${mode}`;
}

export function readPaneLayout(
  workspaceId: string,
  mode: PaneMode,
): Record<Pane, number> {
  const layout = Object.fromEntries(PANE_ORDER.map(p => [p, 0])) as Record<Pane, number>;
  const [left, right] = PANES_BY_MODE[mode];
  if (left && right && isPairMode(mode)) {
    try {
      const saved = JSON.parse(
        localStorage.getItem(pairStorageKey(workspaceId, mode)) ?? "null",
      );
      if (validPairSizes(saved, left, right)) {
        layout[left] = saved[left];
        layout[right] = saved[right];
        return layout;
      }
    } catch {}
    layout[left] = PAIR_DEFAULTS[mode] ?? 50;
    layout[right] = 100 - layout[left];
  } else {
    // The resize group requires a 100% starting layout even while hidden.
    layout[left ?? "sql"] = 100;
  }
  return layout;
}

export function savePaneLayout(
  workspaceId: string,
  mode: PairMode,
  layout: Record<string, number>,
) {
  const [left, right] = PANES_BY_MODE[mode];
  if (left && right && validPairSizes(layout, left, right)) {
    localStorage.setItem(
      pairStorageKey(workspaceId, mode),
      JSON.stringify({
        [left]: layout[left],
        [right]: layout[right],
      }),
    );
  }
}

export function resetPaneLayout(workspaceId: string, mode: PairMode) {
  localStorage.removeItem(pairStorageKey(workspaceId, mode));
}

function validPairSizes(
  layout: Record<string, number> | null,
  left: Pane,
  right: Pane,
) {
  const a = layout?.[left];
  const b = layout?.[right];
  return (
    typeof a === "number" &&
    typeof b === "number" &&
    a > 5 &&
    b > 5 &&
    Math.abs(a + b - 100) < 0.1
  );
}
