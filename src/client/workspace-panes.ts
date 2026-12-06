export type Pane = "sql" | "board" | "presentation" | "secondary" | "chat";
export type PairMode =
  | "split"
  | "sql-presentation"
  | "board-presentation"
  | "editors"
  | "sql-chat"
  | "board-chat"
  | "presentation-chat"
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
];
export const PANES_BY_MODE: Record<PaneMode, readonly Pane[]> = {
  split: ["sql", "board"],
  editors: ["sql", "secondary"],
  "sql-chat": ["sql", "chat"],
  "board-chat": ["board", "chat"],
  "presentation-chat": ["presentation", "chat"],
  "secondary-board": ["secondary", "board"],
  "secondary-presentation": ["secondary", "presentation"],
  "secondary-chat": ["secondary", "chat"],
  secondary: ["secondary"],
  chat: ["chat"],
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
}

export function selectPaneMode(view: PaneView, mode: PaneMode): PaneView {
  if (view.mode === mode) return view;
  const panes = PANES_BY_MODE[mode];
  const focusedPane =
    view.focusedPane && panes.includes(view.focusedPane)
      ? view.focusedPane
      : (panes[0] ?? null);
  return { mode, focusedPane };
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
  return viewWithPanes(rightAnchor ? [pane, anchor] : [anchor, pane], pane);
}

export function setPaneVisible(
  view: PaneView,
  pane: Pane,
  visible?: boolean,
): PaneView {
  const panes = orderedPanes(view);
  const shown = panes.includes(pane);
  if (shown === (visible ?? !shown)) return view;
  if (shown)
    return viewWithPanes(
      panes.filter((item) => item !== pane),
      view.focusedPane,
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
  return { ...next, reversed: false };
}

function pairStorageKey(workspaceId: string, mode: PairMode) {
  const prefix = `miracle:workspace-layout:${workspaceId}`;
  return mode === "split" ? prefix : `${prefix}:${mode}`;
}

export function readPaneLayout(
  workspaceId: string,
  mode: PaneMode,
): Record<Pane, number> {
  const layout = { sql: 0, secondary: 0, board: 0, presentation: 0, chat: 0 };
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
