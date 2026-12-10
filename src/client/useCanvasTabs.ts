import {
  createElement,
  useEffect,
  useMemo,
  useState,
  useRef,
  useReducer,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { BoardKind, BoardSummary } from "../shared/types";
import { api } from "./api";
import { BoardDocumentDialog } from "./board/BoardDocumentDialog";
import { createCanvasDocument } from "./board/create-canvas-document";
import {
  canvasSlots,
  isCanvasSlot,
  otherCanvasSlot,
  placeCanvasDocument,
  putCanvasTab,
  readCanvasTabs,
  removeCanvasTab,
  removeEmptyCanvasSlots,
  saveCanvasTabs,
  targetCanvasSlot,
  type CanvasSlot,
  type CanvasTab,
  type CanvasTabs,
} from "./canvas-tabs";
import {
  orderedPanes,
  PANES_BY_MODE,
  selectPaneMode,
  type PaneMode,
  panesInTabGroup,
  placePaneTab,
  setPaneVisible,
  type Pane,
  type PaneView,
} from "./workspace-panes";

export function useCanvasTabs(
  workspaceId: string,
  view: PaneView,
  setView: Dispatch<SetStateAction<PaneView>>,
  selectCreatedInColumn: (column: 0 | 1, select: () => void) => void | Promise<void>,
) {
  const scope = useMemo(
    () => ({
      layout: readCanvasTabs(workspaceId),
      catalog: new Map<BoardKind, BoardSummary[]>(),
      preparing: new Set<CanvasTab>(),
    }),
    [workspaceId],
  );
  const latestScope = useRef<typeof scope | null>(scope);
  latestScope.current = scope;
  useEffect(() => {
    latestScope.current = scope;
    return () => {
      if (latestScope.current === scope) latestScope.current = null;
    };
  }, [scope]);
  const latestView = useRef(view);
  latestView.current = view;
  const [creating, setCreating] = useState<{
    scope: typeof scope;
    kind: BoardKind;
    pane: Pane;
    column: number;
    trigger?: HTMLElement | null;
  } | null>(null);
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const persist = (layout: CanvasTabs) => {
    if (layout === scope.layout || latestScope.current !== scope) return;
    scope.layout = layout;
    if (workspaceId) saveCanvasTabs(workspaceId, layout);
    refresh();
  };
  const visible = orderedPanes(view);
  function activeKind(slot: CanvasSlot) {
    return (
      scope.layout.tabs.find((tab) => tab.id === scope.layout.selected[slot])
        ?.kind ?? scope.layout.library[slot]
    );
  }
  function preferred(kind: BoardKind) {
    const { tabs, selected } = scope.layout;
    const visibleSlots = visible.filter(isCanvasSlot);
    if (view.focusedPane && isCanvasSlot(view.focusedPane))
      visibleSlots.unshift(view.focusedPane);
    for (const slot of [...visibleSlots, ...canvasSlots]) {
      const tab = tabs.find(
        (tab) => tab.id === selected[slot] && tab.kind === kind,
      );
      if (tab) return tab;
    }
    return tabs.find((tab) => tab.kind === kind);
  }
  function librarySlot(kind: BoardKind) {
    return canvasSlots.find((slot) => scope.layout.library[slot] === kind);
  }
  function defaultSlot(kind: BoardKind) {
    const existing = preferred(kind)?.slot ?? librarySlot(kind);
    if (existing) return existing;
    const focused = view.focusedPane;
    if (focused && isCanvasSlot(focused)) return focused;
    return kind;
  }
  function show(slot: CanvasSlot) {
    setView((current) => ({
      ...setPaneVisible(current, slot, true),
      focusedPane: slot,
    }));
  }
  function openDocument(
    doc: Pick<BoardSummary, "id" | "name">,
    kind: BoardKind,
    origin: CanvasSlot,
  ) {
    const slot =
      scope.layout.tabs.find((tab) => tab.id === doc.id)?.slot ?? origin;
    persist(putCanvasTab(scope.layout, doc, kind, slot));
    show(slot);
  }
  function placeDocument(
    doc: Pick<BoardSummary, "id" | "name">,
    kind: BoardKind,
    target?: Pane,
    replaceId?: string,
  ) {
    const next = placeCanvasDocument(
      latestView.current,
      scope.layout,
      doc,
      kind,
      target,
      replaceId,
    );
    persist(next.layout);
    latestView.current = next.view;
    setView(next.view);
  }
  function create(kind: BoardKind, pane: Pane, trigger?: HTMLElement | null) {
    setCreating((pending) =>
      pending?.scope === scope
        ? pending
        : { scope, kind, pane, column: visible.indexOf(pane), trigger },
    );
  }
  function openCreated(
    doc: Pick<BoardSummary, "id" | "name">,
    kind: BoardKind,
    pane: Pane,
    originalColumn = 0,
  ) {
    if (latestScope.current !== scope) return;
    const view = latestView.current;
    const panes = orderedPanes(view);
    const target = panes.find((active) => panesInTabGroup(view, active).includes(pane))
      ?? panes[originalColumn] ?? panes[0];
    const column = target && panes.indexOf(target) === 1 ? 1 : 0;
    return selectCreatedInColumn(column, () => {
      if (latestScope.current !== scope) return;
      const current = orderedPanes(latestView.current);
      placeDocument(doc, kind, current[column] ?? current[0]);
    });
  }
  const createDialog =
    creating?.scope === scope &&
    createElement(BoardDocumentDialog, {
      kind: creating.kind,
      dialog: "new",
      trigger: creating.trigger,
      onClose: () =>
        setCreating((current) => (current === creating ? null : current)),
      onSubmit: async (name, mutationId) => {
        const doc = await createCanvasDocument(
          creating.kind,
          name,
          undefined,
          mutationId,
        );
        await openCreated(doc, creating.kind, creating.pane, creating.column);
      },
    });
  function changed(
    doc: BoardSummary,
    kind: BoardKind,
    slot: CanvasSlot,
    pinned?: string,
  ) {
    const layout = scope.layout;
    if (pinned) {
      const tab = layout.tabs.find((item) => item.id === pinned);
      if (!tab && doc.id === pinned) {
        for (const pending of scope.preparing) {
          if (pending.id === pinned) pending.name = doc.name;
        }
      }
      if (tab && doc.id === pinned && tab.name !== doc.name)
        persist({
          ...layout,
          tabs: layout.tabs.map((item) =>
            item.id === pinned ? { ...item, name: doc.name } : item,
          ),
        });
    } else if (layout.library[slot] === kind) {
      persist(
        putCanvasTab(layout, doc, kind, slot, layout.selected[slot] === null),
      );
    }
  }
  function requestLibrary(kind: BoardKind, slot: CanvasSlot) {
    const layout = scope.layout;
    const library = { ...layout.library };
    for (const previous of canvasSlots)
      if (library[previous] === kind) delete library[previous];
    library[slot] = kind;
    persist({
      ...layout,
      library,
      selected: { ...layout.selected, [slot]: null },
    });
  }
  async function lookupDocument(
    kind: BoardKind,
    id: string,
    signal?: AbortSignal,
  ) {
    const cached = scope.catalog.get(kind)?.find((item) => item.id === id);
    if (cached) return cached;
    const list = await api<BoardSummary[]>(
      kind === "board" ? "/api/boards" : "/api/boards?kind=presentation",
      { signal },
    );
    assertCurrent(signal);
    const doc = list.find((item) => item.id === id);
    if (!doc) throw new Error("Документ больше не доступен.");
    return doc;
  }
  function assertCurrent(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (scope !== latestScope.current)
      throw new DOMException("Рабочая область изменилась.", "AbortError");
  }
  async function openInColumn(
    kind: BoardKind,
    id: string,
    column: 0 | 1,
    signal?: AbortSignal,
    prepareCanvas?: (
      kind: BoardKind,
      id: string,
      signal?: AbortSignal,
    ) => Promise<boolean | void>,
    replaceId?: string,
    onReveal?: () => void,
  ) {
    assertCurrent(signal);
    const tab = scope.layout.tabs.find(
      (item) => item.id === id && item.kind === kind,
    );
    const doc = tab ?? (await lookupDocument(kind, id, signal));
    assertCurrent(signal);
    // Each pending open holds the background body until that request completes.
    // The tab strip and persisted layout still contain only committed documents.
    const pending =
      !tab && prepareCanvas
        ? { id, name: doc.name, kind, slot: kind }
        : undefined;
    if (pending) {
      scope.preparing.add(pending);
      refresh();
    }
    try {
      if (prepareCanvas) {
        // A deleted document's recovery tab stays available in the column.
        if ((await prepareCanvas(kind, id, signal)) === false)
          replaceId = undefined;
        assertCurrent(signal);
      }
      const panes = orderedPanes(latestView.current);
      placeDocument(
        pending ?? doc,
        kind,
        panes[column] ?? panes[0],
        replaceId,
      );
      onReveal?.();
    } finally {
      if (pending) {
        scope.preparing.delete(pending);
        if (scope === latestScope.current) refresh();
      }
    }
  }
  async function open(
    kind: BoardKind,
    id?: string,
    signal?: AbortSignal,
    placement?: { pane: Pane; edge?: "left" | "right" },
  ) {
    signal?.throwIfAborted();
    const slot = defaultSlot(kind);
    const tab = id
      ? scope.layout.tabs.find((item) => item.id === id && item.kind === kind)
      : preferred(kind);
    if (tab) {
      if (placement) drop(kind, placement.pane, placement.edge, tab);
      else openDocument(tab, kind, tab.slot);
    } else if (id) {
      const doc = await lookupDocument(kind, id, signal);
      assertCurrent(signal);
      if (placement)
        drop(kind, placement.pane, placement.edge, {
          id: doc.id,
          name: doc.name,
          kind,
          slot,
        });
      else openDocument(doc, kind, slot);
    } else {
      requestLibrary(kind, slot);
      show(slot);
    }
  }
  function close(id: string) {
    if (scope !== latestScope.current) return;
    const next = removeCanvasTab(scope.layout, id);
    if (next === scope.layout) return;
    persist(next);
    setView((current) => removeEmptyCanvasSlots(current, scope.layout));
  }
  function drop(
    kind: BoardKind,
    target: Pane,
    edge?: "left" | "right",
    explicit?: CanvasTab,
  ) {
    const doc = explicit ?? preferred(kind);
    const source = doc?.slot ?? defaultSlot(kind);
    const slot = targetCanvasSlot(view, target, source, edge);
    if (doc) persist(putCanvasTab(scope.layout, doc, kind, slot));
    else requestLibrary(kind, slot);
    setView((current) => {
      const next = placePaneTab(current, slot, target, edge);
      return slot === source
        ? next
        : removeEmptyCanvasSlots(next, scope.layout);
    });
  }
  function showPair() {
    const board = preferred("board"),
      deck = preferred("presentation");
    const boardSlot =
      board?.slot ?? otherCanvasSlot(deck?.slot ?? "presentation");
    const deckSlot = otherCanvasSlot(boardSlot);
    if (board) persist(putCanvasTab(scope.layout, board, "board", boardSlot));
    else requestLibrary("board", boardSlot);
    if (deck)
      persist(putCanvasTab(scope.layout, deck, "presentation", deckSlot));
    else requestLibrary("presentation", deckSlot);
    setView((current) => ({
      ...current,
      mode: "board-presentation",
      reversed: boardSlot === "presentation",
      focusedPane: boardSlot,
      tabGroups: current.tabGroups?.filter(
        (tabs) => !(tabs.includes("board") && tabs.includes("presentation")),
      ),
    }));
  }
  function modeFor(panes: readonly (Pane | undefined)[]) {
    if (new Set(panes).size !== panes.length) return;
    return (Object.keys(PANES_BY_MODE) as PaneMode[]).find(
      (mode) =>
        PANES_BY_MODE[mode].length === panes.length &&
        PANES_BY_MODE[mode].every((p) => panes.includes(p)),
    );
  }
  function preset(mode: PaneMode, reset = false, editorPane: "sql" | "secondary" = "sql") {
    if (mode === "board-presentation") {
      showPair();
      return;
    }
    const panes = PANES_BY_MODE[mode].map((pane) =>
      pane === "sql" && mode !== "editors" ? editorPane : pane,
    );
    const kind = panes.find(isCanvasSlot);
    let nextMode: PaneMode = modeFor(panes) ?? mode;
    if (kind) {
      const doc = preferred(kind);
      const slot = doc?.slot ?? defaultSlot(kind);
      if (doc) persist(putCanvasTab(scope.layout, doc, kind, slot));
      else requestLibrary(kind, slot);
      nextMode = modeFor(panes.map((p) => (p === kind ? slot : p))) ?? mode;
    }
    setView((current) =>
      reset
        ? { mode: nextMode, focusedPane: PANES_BY_MODE[nextMode][0] ?? null }
        : selectPaneMode(current, nextMode),
    );
  }
  const visibleMode = modeFor(
    visible.map((pane) => {
      if (isCanvasSlot(pane)) return activeKind(pane);
      if (pane === "secondary" && !visible.includes("sql")) return "sql";
      return pane;
    }),
  );
  const documentBodies = [...scope.layout.tabs];
  for (const tab of scope.preparing) {
    if (!documentBodies.some((body) => body.id === tab.id))
      documentBodies.push(tab);
  }
  return {
    layout: scope.layout,
    documentBodies,
    create,
    createDialog,
    showPair,
    preset,
    visibleMode,
    preferred,
    open,
    openInColumn,
    openDocument,
    openCreated,
    changed,
    close,
    drop,
    setCatalog(kind: BoardKind, entries: BoardSummary[], librarySlot?: CanvasSlot) {
      if (latestScope.current !== scope) return;
      scope.catalog.set(kind, entries);
      if (!librarySlot || entries.length || scope.layout.library[librarySlot] !== kind) return;
      // The bootstrap may still resolve to an existing document. Only retire
      // it after its own successful collection read has returned no documents.
      const library = { ...scope.layout.library };
      delete library[librarySlot];
      const selected = scope.layout.tabs.find((tab) => tab.slot === librarySlot)?.id ?? null;
      persist({ ...scope.layout, library, selected: { ...scope.layout.selected, [librarySlot]: selected } });
      setView((view) => removeEmptyCanvasSlots(view, scope.layout));
    },
  };
}
