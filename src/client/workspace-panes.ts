export type ChatPane = "chat" | "chat2";
export const isChatPane = (pane?: Pane | null): pane is ChatPane =>
  pane === "chat" || pane === "chat2";
export type Pane = "sql" | "board" | "presentation" | "secondary" | ChatPane;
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
export type PaneMode = Pane | PairMode | "none";

export const PANE_ORDER: readonly Pane[] = [
  "sql",
  "secondary",
  "board",
  "presentation",
  "chat",
  "chat2",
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
  none: [],
};

export const PANE_MIN_WIDTH: Record<Pane, number> = {
  sql: 340,
  secondary: 340,
  chat: 285,
  chat2: 285,
  board: 400,
  presentation: 400,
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
      (group.includes("sql") && group.includes("secondary")) ||
      (group.includes("chat") && group.includes("chat2"))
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

function withTabGroups(view: PaneView, groups?: Pane[][]): PaneView {
  const active = orderedPanes(view);
  const tabGroups = groups?.filter(
    (tabs) =>
      tabs.length > 1 && active.filter((p) => tabs.includes(p)).length <= 1,
  );
  return tabGroups?.length ? { ...view, tabGroups } : view;
}

export function placePaneTab(
  view: PaneView,
  source: Pane,
  target: Pane,
  edge?: "left" | "right",
): PaneView {
  const active = [...orderedPanes(view)];
  if (!active.includes(target)) return view;
  const targetTabs = panesInTabGroup(view, target);
  const sourceTabs = panesInTabGroup(view, source);
  const groups = (view.tabGroups ?? []).map((tabs) =>
    tabs.filter((p) => p !== source),
  );
  if (edge && active.length === 1) {
    const neighbor =
      target !== source ? target : targetTabs.find((p) => p !== source);
    if (!neighbor) return view;
    return withTabGroups(
      viewWithPanes(
        edge === "left" ? [source, neighbor] : [neighbor, source],
        source,
      ),
      groups,
    );
  }
  if (targetTabs.includes(source)) {
    return withTabGroups(
      viewWithPanes(
        active.map((p) => (p === target ? source : p)),
        source,
      ),
      view.tabGroups,
    );
  }
  // An editor group's documents move separately; two editor groups never share a header.
  if (
    (source === "sql" && targetTabs.includes("secondary")) ||
    (source === "secondary" && targetTabs.includes("sql")) ||
    (isChatPane(source) && targetTabs.some(isChatPane))
  )
    return view;
  const remainingSourceTabs = sourceTabs.filter((tab) => tab !== source);
  const next = active.flatMap((pane) => {
    if (pane === target) return [source];
    if (pane === source) return remainingSourceTabs.slice(-1);
    return [pane];
  });
  return withTabGroups(viewWithPanes(next, source), [
    ...groups.filter((tabs) => !tabs.includes(target)),
    [...targetTabs, source],
  ]);
}

export function selectPaneMode(view: PaneView, mode: PaneMode): PaneView {
  if (view.mode === mode) return view;
  const panes = PANES_BY_MODE[mode];
  const focusedPane =
    view.focusedPane && panes.includes(view.focusedPane)
      ? view.focusedPane
      : (panes[0] ?? null);
  return withTabGroups({ mode, focusedPane }, view.tabGroups);
}

export function orderedPanes(view: PaneView): readonly Pane[] {
  const panes = PANES_BY_MODE[view.mode];
  return view.reversed && panes.length === 2 ? [panes[1], panes[0]] : panes;
}

function viewWithPanes(panes: readonly Pane[], focus: Pane | null): PaneView {
  const mode =
    (Object.keys(PANES_BY_MODE) as PaneMode[]).find((key) => {
      const pair = PANES_BY_MODE[key];
      return (
        panes.length === pair.length &&
        panes.every((pane) => pair.includes(pane))
      );
    }) ?? "none";
  return {
    mode,
    focusedPane: focus && panes.includes(focus) ? focus : (panes[0] ?? null),
    reversed: panes.length === 2 && PANES_BY_MODE[mode][0] !== panes[0],
  };
}

/** Keep the anchor in its column when the other column changes content. */
export function openBeside(view: PaneView, anchor: Pane, pane: Pane): PaneView {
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
      tabGroups: readTabGroups(
        view.tabGroups?.map((group) => group.filter((p) => p !== pane)),
      ),
    };
  if (shown === (visible ?? !shown)) return view;
  const activeSibling = panes.find((p) => p !== pane && tabs.includes(p));
  if (!shown && activeSibling) return placePaneTab(view, pane, activeSibling);
  if (shown && tabs.length > 1) {
    const sibling = tabs.find((p) => p !== pane)!;
    return withTabGroups(
      viewWithPanes(
        panes.map((p) => (p === pane ? sibling : p)),
        view.focusedPane === pane ? sibling : view.focusedPane,
      ),
      view.tabGroups?.map((group) => group.filter((p) => p !== pane)),
    );
  }
  if (shown)
    return withTabGroups(
      viewWithPanes(
        panes.filter((item) => item !== pane),
        view.focusedPane,
      ),
      view.tabGroups,
    );
  if (panes.length === 2) {
    const anchor = view.focusedPane ?? panes[0];
    const next = openBeside(view, anchor, pane);
    return {
      ...next,
      reversed: view.reversed ? next.reversed : false,
      focusedPane: anchor,
    };
  }
  // Existing projects open the editor on the left when starting from a canvas.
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
  const layout = { sql: 0, secondary: 0, board: 0, presentation: 0, chat: 0, chat2: 0 };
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
