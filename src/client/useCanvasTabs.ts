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
  freeCanvasSlot,
  isCanvasKind,
  isCanvasSlot,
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
  canSplitPane,
  isEditorPane,
  orderedPanes,
  paneColumns,
  PANES_BY_MODE,
  selectPaneMode,
  type PaneMode,
  panesInTabGroup,
  placePaneTab,
  setPaneVisible,
  viewWithColumns,
  type EditorPane,
  type Pane,
  type PaneEdge,
  type PaneView,
} from "./workspace-panes";

type Column = 0 | 1 | 2 | 3;

// A pane may move to another index while a dialog or document request is open.
function columnTarget(view: PaneView, anchor: Pane | undefined, index: number) {
  const panes = orderedPanes(view);
  return (anchor && panes.find(pane => panesInTabGroup(view, pane).includes(anchor)))
    ?? panes[index] ?? panes[0];
}

export function useCanvasTabs(
  workspaceId: string,
  view: PaneView,
  setView: Dispatch<SetStateAction<PaneView>>,
  selectCreatedInColumn: (column: Column, select: () => void) => void | Promise<void>,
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
    edge?: PaneEdge,
  ) {
    const next = placeCanvasDocument(
      latestView.current,
      scope.layout,
      doc,
      kind,
      target,
      replaceId,
      edge,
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
    const target = columnTarget(view, pane, originalColumn);
    const column = (target ? orderedPanes(view).indexOf(target) : 0) as Column;
    return selectCreatedInColumn(column, () => {
      if (latestScope.current !== scope) return;
      placeDocument(doc, kind, columnTarget(latestView.current, target, column));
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
      onSubmit: async (name, mutationId, document) => {
        const doc = await createCanvasDocument(
          creating.kind,
          name,
          document,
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
  function requestLibrary(kind: BoardKind, slot: CanvasSlot, layout = scope.layout) {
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
    column: Column,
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
    const anchor = orderedPanes(latestView.current)[column];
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
      placeDocument(
        pending ?? doc,
        kind,
        columnTarget(latestView.current, anchor, column),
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
    placement?: { pane: Pane; edge?: PaneEdge },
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
    edge?: PaneEdge,
    explicit?: CanvasTab,
  ) {
    const current = latestView.current;
    if (!orderedPanes(current).includes(target) || (edge && !canSplitPane(current, target, edge))) return;
    const doc = explicit ?? preferred(kind);
    if (edge && doc?.slot === target && panesInTabGroup(current, target).length === 1 &&
        !scope.layout.tabs.some(tab => tab.slot === target && tab.id !== doc.id)) return;
    if (doc) return placeDocument(doc, kind, target, undefined, edge);
    const slot = targetCanvasSlot(current, target, defaultSlot(kind), edge);
    requestLibrary(kind, slot, freeCanvasSlot(current, scope.layout, slot, target, edge));
    setView(removeEmptyCanvasSlots(placePaneTab(current, slot, target, edge), scope.layout));
  }
  function dropSlot(source: CanvasSlot, target: Pane, edge?: PaneEdge) {
    const tab = scope.layout.tabs.find(item => item.id === scope.layout.selected[source]);
    const kind = tab?.kind ?? scope.layout.library[source] ?? (isCanvasKind(source) ? source : undefined);
    if (kind) drop(kind, target, edge, tab);
  }
  function showPair() {
    const board = preferred("board"),
      deck = preferred("presentation");
    const boardSlot = board?.slot ?? (deck?.slot === "board" ? "presentation" : "board");
    const deckSlot = deck && deck.slot !== boardSlot ? deck.slot
      : boardSlot === "presentation" ? "board" : "presentation";
    if (board) persist(putCanvasTab(scope.layout, board, "board", boardSlot));
    else requestLibrary("board", boardSlot);
    if (deck)
      persist(putCanvasTab(scope.layout, deck, "presentation", deckSlot));
    else requestLibrary("presentation", deckSlot);
    setView((current) => viewWithColumns([[boardSlot], [deckSlot]], boardSlot, current.tabGroups));
  }
  function modeFor(panes: readonly (Pane | undefined)[]) {
    if (new Set(panes).size !== panes.length) return;
    return (Object.keys(PANES_BY_MODE) as PaneMode[]).find(
      (mode) =>
        mode !== "grid" &&
        PANES_BY_MODE[mode].length === panes.length &&
        PANES_BY_MODE[mode].every((p) => panes.includes(p)),
    );
  }
  function preset(mode: PaneMode, reset = false, editorPane: EditorPane = "sql") {
    if (mode === "grid") return;
    if (mode === "board-presentation") {
      showPair();
      return;
    }
    let panes = PANES_BY_MODE[mode].map((pane) =>
      pane === "sql" && mode !== "editors" ? editorPane : pane,
    );
    const kind = panes.find(isCanvasKind);
    if (kind) {
      const doc = preferred(kind);
      const slot = doc?.slot ?? defaultSlot(kind);
      if (doc) persist(putCanvasTab(scope.layout, doc, kind, slot));
      else requestLibrary(kind, slot);
      panes = panes.map((p) => (p === kind ? slot : p));
    }
    const nextMode = modeFor(panes);
    setView((current) => {
      if (nextMode && !reset) return selectPaneMode(current, nextMode);
      const focus = !reset && current.focusedPane && panes.includes(current.focusedPane)
        ? current.focusedPane : panes[0] ?? null;
      return viewWithColumns(panes.map(pane => [pane]), focus, reset ? undefined : current.tabGroups);
    });
  }
  const editors = visible.filter(isEditorPane);
  const visibleMode = paneColumns(view).some(column => column.length > 1) ? undefined : modeFor(
    visible.map((pane) => {
      if (isCanvasSlot(pane)) return activeKind(pane);
      if (isEditorPane(pane)) return pane === editors[0] ? "sql" : "secondary";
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
    placeTabs(placements: {id: string; slot: CanvasSlot}[]) {
      let next = scope.layout;
      for (const {id, slot} of placements) {
        const doc = next.tabs.find(tab => tab.id === id);
        if (!doc) throw new Error("Вкладка доски уже закрыта.");
        next = putCanvasTab(next, doc, doc.kind, slot);
      }
      persist(next);
    },
    documentBodies,
    create,
    createDialog,
    showPair,
    preset,
    visibleMode,
    activeKind,
    preferred,
    open,
    openInColumn,
    openDocument,
    openCreated,
    changed,
    close,
    drop,
    dropSlot,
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
