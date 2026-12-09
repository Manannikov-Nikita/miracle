import { reconcileFrameNodes } from "../../shared/board-frames";
import { boardKind, emptyPresentationDocument } from "../../shared/presentation";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type {
  Board,
  BoardDocument,
  BoardKind,
  BoardSummary,
  QuerySource,
} from "../../shared/types";
import {
  normalizeTableColumnWidth,
  tableColumnWidths,
} from "../../shared/tableTypes";
import { api } from "../api";
import { useAutosaveInterval } from "../autosave-preferences";
import { readBoardCollection } from "../board-collection";
import { selectedCanvasKey } from "../canvas-tabs";
import { emptyDocument } from "./model";
import { loadDefaultPresentationGrid } from "../presentation-grid-preferences";
import { createCanvasDocument } from "./create-canvas-document";
import { useProjectSync } from "../agents/ProjectSync";
import {
  boardValuesEqual,
  mergeBoardDocuments,
} from "../../shared/board-merge";
import {
  boardWork,
  containsBoardChanges,
  indexBoardWork,
  protectBoardChanges,
} from "./agent-work";
import type { AgentEntityWork } from "../../shared/agent-work";
import { currentAgentWork } from "../agents/useAgentWork";
import { readBoardViewport, saveBoardViewport } from "./viewport";
// Validation rebuilds objects in schema order. Key insertion order is not a document edit.
function contentKey(value: unknown) {
  return JSON.stringify(value, (_key, part) =>
    part && typeof part === "object" && !Array.isArray(part)
      ? Object.fromEntries(
          Object.keys(part)
            .sort()
            .map((key) => [key, part[key]]),
        )
      : part,
  );
}
function differsFromSaved(document: BoardDocument, baseline: string) {
  return !baseline || canvasKey(document) !== canvasKey(JSON.parse(baseline));
}
function canvasKey({ viewport: _, ...content }: BoardDocument) {
  return contentKey(content);
}
function persist(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
export const draftKey = (workspaceId: string, boardId: string) =>
  `miracle:board-draft:${workspaceId}:${boardId}`;
export const agentDraftKey = (workspaceId: string, boardId: string) =>
  `miracle:board-agent-drafts:${workspaceId}:${boardId}`;
type HistoryEntry = { before: BoardDocument; after: BoardDocument };
type Inserted = {
  boardId: string;
  ids: ReadonlySet<string>;
  edgeIds: ReadonlySet<string>;
};
type AddressedWrite = {
  targetId: string | null;
  selectionSequence: number;
  prepared?: {
    target: Board;
    document: BoardDocument;
    ids: ReadonlySet<string>;
    edgeIds: ReadonlySet<string>;
  };
  pending?: Promise<Inserted>;
  outcome?: Inserted;
};
type ParkedDraft = {
  createdAt: string;
  baseRevision: number;
  document: BoardDocument;
};
// Browser drafts bypass server-side compatibility handling. Repair the freshly
// decoded data while preserving local edits, formulas and layout.
function restoreDraftTables(
  document: BoardDocument,
  sources: ReadonlyMap<string, QuerySource>,
) {
  if (!Array.isArray(document?.nodes)) return;
  for (const node of document.nodes) {
    if (node?.data?.kind !== "result") continue;
    if ("sourceRevision" in node.data) delete node.data.sourceRevision;
    const id =
      node.data.visualTable?.sourceResultSetId ?? node.data.resultSetId;
    const source = id && sources.get(id);
    if (source) {
      node.data.resultSetId = id;
      node.data.source = source;
    }
    for (const column of Object.values(node.data.table?.columns ?? {})) {
      if (typeof column?.width !== "number") continue;
      const width = normalizeTableColumnWidth(
        column.width,
        tableColumnWidths.snapshot,
      );
      if (width !== undefined) column.width = width;
    }
  }
}
export function useBoard(
  workspaceId: string,
  notify: (text: string, tone?: "error" | "success" | "info") => void,
  kind: BoardKind = "board",
  registerContext = true,
  pinnedId?: string,
) {
  const projectSync = useProjectSync();
  const autosaveInterval = useAutosaveInterval("boards");
  const selectedKey = selectedCanvasKey(workspaceId, kind);
  const noun = kind === "board" ? "доску" : "презентацию";
  const [list, setList] = useState<BoardSummary[]>([]);
  const [board, setBoard] = useState<Board | null>(null);
  const [persisted, setPersisted] = useState<Board | null>(null);
  const [state, setState] = useState("Загрузка…");
  const [conflict, setConflict] = useState(false);
  const [loading, setLoading] = useState(true);
  const [removed, setRemoved] = useState(false);
  const [collectionLoaded, setCollectionLoaded] = useState(false);
  const [retry, setRetry] = useState(0);
  const current = useRef<Board | null>(null);
  const latestRemote = useRef<Board | null>(null);
  const unknownRestoredBase = useRef(false);
  const creationEvents = useRef(new Set<Map<string, Board>>());
  const addressedWrites = useRef(new Map<string, AddressedWrite>());
  const recordedInsertions = useRef(new WeakSet<Inserted>());
  const saved = useRef("");
  const dirty = useCallback((document: BoardDocument) => differsFromSaved(document, saved.current), []);
  const history = useRef<HistoryEntry[]>([]);
  const future = useRef<HistoryEntry[]>([]);
  const [parkedDrafts, setParkedDrafts] = useState<ParkedDraft[]>([]);
  const parkedRef = useRef<ParkedDraft[]>([]);
  const saving = useRef(false);
  const inFlightDocument = useRef("");
  const pendingMutation = useRef<{
    id: string;
    boardId: string;
    revision: number;
    document: string;
    base: BoardDocument;
    acknowledged?: boolean;
  } | null>(null);
  const savingDone = useRef<Promise<void> | null>(null);
  const pendingDraft = useRef<{
    key: string;
    value: { baseRevision: number; document: BoardDocument };
  } | null>(null);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftNotify = useRef(notify);
  draftNotify.current = notify;
  const cancelDraft = useCallback((key?: string) => {
    if (key !== undefined && pendingDraft.current?.key !== key) return;
    if (draftTimer.current !== null) clearTimeout(draftTimer.current);
    draftTimer.current = null;
    pendingDraft.current = null;
  }, []);
  const flushDraft = useCallback(() => {
    const draft = pendingDraft.current;
    cancelDraft();
    if (draft && !persist(draft.key, draft.value))
      draftNotify.current(
        "Локальный черновик не записан: хранилище браузера недоступно.",
        "error",
      );
  }, [cancelDraft]);
  const persistDraft = useCallback(
    (key: string, value: unknown) => {
      // A save acknowledgement or immediate edit supersedes the queued version.
      cancelDraft(key);
      return persist(key, value);
    },
    [cancelDraft],
  );
  const conflictRef = useRef(false);
  conflictRef.current = conflict;
  const loadSequence = useRef(0);
  const pendingSelection = useRef<{ id: string; updated?: Board } | null>(null);
  const mounted = useRef(true);
  const [historyTick, setHistoryTick] = useState(0);
  const assign = useCallback((value: Board | null) => {
    current.current = value;
    setBoard(value);
  }, []);
  const locks = useCallback(
    (): AgentEntityWork[] => currentAgentWork(projectSync),
    [projectSync],
  );
  const lastWork = useRef<{
    boardId: string; edges: BoardDocument["edges"]; locks: AgentEntityWork[];
    index: ReturnType<typeof indexBoardWork>;
  } | null>(null);
  const getWorkIndex = useCallback((value = current.current) => {
    if (!value) return null;
    const active = locks(), { edges } = value.document, cached = lastWork.current;
    if (cached?.boardId === value.id && cached.edges === edges && cached.locks === active)
      return cached.index;
    const index = indexBoardWork(active, value.id, edges);
    lastWork.current = { boardId: value.id, edges, locks: active, index };
    return index;
  }, [locks]);
  const canEditNode = useCallback(
    (id: string) => !!current.current && !getWorkIndex()?.nodes.has(id),
    [getWorkIndex],
  );
  const canEditEdge = useCallback(
    (id: string) => !!current.current && !getWorkIndex()?.edges.has(id),
    [getWorkIndex],
  );
  const canRemoveNode = useCallback(
    (id: string) => !!current.current && !getWorkIndex()?.protectedNodes.has(id),
    [getWorkIndex],
  );
  const canRename = () =>
    !!current.current && !boardWork(locks(), current.current.id);
  const canDelete = () =>
    !!current.current && !boardWork(locks(), current.current.id, true);
  const parkProtectedDraft = useCallback(() => {
    const value = current.current;
    if (!value || !saved.current || unknownRestoredBase.current) return;
    const base = JSON.parse(saved.current) as BoardDocument;
    let document = protectBoardChanges(value.id, base, value.document, locks());
    if (boardValuesEqual(value.document, document)) return;
    flushDraft();
    const next = [
      ...parkedRef.current,
      {
        createdAt: new Date().toISOString(),
        baseRevision: value.revision,
        document: value.document,
      },
    ];
    // Do not hide the draft unless its recovery copy is durable.
    if (!persist(agentDraftKey(workspaceId, value.id), next)) {
      conflictRef.current = true;
      setConflict(true);
      notify(
        "Черновик не удалось сохранить в браузере. Сохраните его копию перед продолжением.",
        "error",
      );
      return;
    }
    parkedRef.current = next;
    setParkedDrafts(next);
    const rebaseHistory = (entries: HistoryEntry[]) =>
      entries
        .map((entry) => ({
          before: protectBoardChanges(value.id, base, entry.before, locks()),
          after: protectBoardChanges(value.id, base, entry.after, locks()),
        }))
        .filter((entry) => !boardValuesEqual(entry.before, entry.after));
    history.current = rebaseHistory(history.current);
    future.current = rebaseHistory(future.current);
    setHistoryTick((n) => n + 1);
    // Reconnect may deliver board contents before the authoritative work snapshot.
    // Once its conflicting object is parked, resume any disjoint local edits.
    let rebased = value;
    const remote = latestRemote.current;
    if (remote?.id === value.id && remote.revision >= value.revision) {
      const merged = mergeBoardDocuments(base, document, remote.document);
      if (!merged.conflicts.length) {
        document = { ...merged.document, viewport: value.document.viewport };
        rebased = remote;
        saved.current = contentKey(remote.document);
        conflictRef.current = false;
        setConflict(false);
      }
    }
    assign({ ...rebased, document });
    persistDraft(
      draftKey(workspaceId, value.id),
      !dirty(document) ? null : { baseRevision: rebased.revision, document },
    );
    setState("Черновик занятого блока сохранён отдельно");
  }, [assign, locks, workspaceId, flushDraft, persistDraft, notify]);
  useEffect(() => {
    parkProtectedDraft();
    return projectSync?.subscribeWork?.(() => {
      parkProtectedDraft();
      setRetry((n) => n + 1);
    });
  }, [projectSync, parkProtectedDraft]);
  const handleMissingPinned = useCallback(() => {
    if (!pinnedId) return;
    const previous = current.current;
    flushDraft();
    setPersisted(null);
    if (!previous) {
      // A file can disappear while the app is closed. Keep a recoverable local draft.
      try {
        const draft = JSON.parse(
          localStorage.getItem(draftKey(workspaceId, pinnedId)) ?? "null",
        );
        if (
          draft?.document?.schemaVersion === 1 &&
          boardKind(draft.document) === kind &&
          Array.isArray(draft.document.nodes) &&
          Array.isArray(draft.document.edges)
        ) {
          assign({
            id: pinnedId,
            name:
              kind === "board"
                ? "Восстановленная доска"
                : "Восстановленная презентация",
            revision: draft.baseRevision,
            document: draft.document,
            updatedAt: "",
          });
        }
      } catch {}
    }
    const local = current.current;
    if (local && dirty(local.document)) {
      conflictRef.current = true;
      setConflict(true);
      setState("Документ удалён. Локальный черновик сохранён");
    } else {
      assign(null);
      setRemoved(true);
    }
    setLoading(false);
  }, [assign, dirty, flushDraft, kind, pinnedId, workspaceId]);
  const select = useCallback(
    async (
      id: string,
      options: { signal?: AbortSignal; catalogue?: Promise<BoardSummary[]> } = {},
    ) => {
      if (options.signal?.aborted || (pinnedId && pinnedId !== id)) return;
      flushDraft();
      if (saving.current) {
        notify("Дождитесь сохранения доски.", "info");
        return;
      }
      setLoading(true);
      const sequence = ++loadSequence.current;
      const selection: { id: string; updated?: Board } = { id };
      pendingSelection.current = selection;
      try {
        const request = () =>
          api<Board>(`/api/boards/${id}`, { signal: options.signal });
        const [catalogue, detail] = await Promise.allSettled([
          options.catalogue,
          request(),
        ]);
        // The catalogue's caller reports access and connection failures.
        if (
          catalogue.status === "rejected" ||
          sequence !== loadSequence.current ||
          options.signal?.aborted
        ) return;
        const listed = catalogue.value?.find(item => item.id === id);
        let loaded: Board;
        if (detail.status === "rejected") {
          if (!listed || detail.reason?.status !== 404) throw detail.reason;
          loaded = await request();
        } else {
          loaded = detail.value;
          if (selection.updated && selection.updated.revision > loaded.revision)
            loaded = selection.updated;
          if (catalogue.value && (!listed || listed.revision > loaded.revision))
            loaded = await request();
        }
        while (savingDone.current) await savingDone.current;
        if (
          !mounted.current ||
          sequence !== loadSequence.current ||
          options.signal?.aborted
        )
          return;
        if (selection.updated && selection.updated.revision > loaded.revision)
          loaded = selection.updated;
        if (boardKind(loaded.document) !== kind)
          throw new Error("Выбранный документ принадлежит другой панели.");
        flushDraft();
        unknownRestoredBase.current = false;
        latestRemote.current = loaded;
        setPersisted(loaded);
        saved.current = contentKey(loaded.document);
        const sources = new Map<string, QuerySource>();
        for (const { data } of loaded.document.nodes) {
          if (data.kind === "result" && data.resultSetId && data.source)
            sources.set(data.resultSetId, data.source);
        }
        try {
          parkedRef.current = JSON.parse(
            localStorage.getItem(agentDraftKey(workspaceId, id)) || "[]",
          );
          for (const draft of parkedRef.current)
            restoreDraftTables(draft?.document, sources);
        } catch {
          parkedRef.current = [];
        }
        setParkedDrafts(parkedRef.current);
        history.current = [];
        future.current = [];
        let local: Board = loaded;
        let restored = false;
        conflictRef.current = false;
        setConflict(false);
        try {
          const raw = localStorage.getItem(draftKey(workspaceId, id));
          if (raw) {
            const draft = JSON.parse(raw) as {
              document: BoardDocument;
              baseRevision: number;
            };
            if (
              draft.document?.schemaVersion === 1 &&
              boardKind(draft.document) === kind &&
              Array.isArray(draft.document.nodes) &&
              Array.isArray(draft.document.edges)
            ) {
              restoreDraftTables(draft.document, sources);
              if (
                draft.document.viewport &&
                !readBoardViewport(workspaceId, id)
              )
                saveBoardViewport(workspaceId, id, draft.document.viewport);
              local = {
                ...loaded,
                revision: draft.baseRevision,
                document: {
                  ...draft.document,
                  viewport: loaded.document.viewport,
                },
              };
              restored =
                canvasKey(draft.document) !== canvasKey(loaded.document);
              if (!restored) {
                local = loaded;
                persistDraft(draftKey(workspaceId, id), null);
              }
              unknownRestoredBase.current =
                restored && draft.baseRevision !== loaded.revision;
              conflictRef.current = unknownRestoredBase.current;
              setConflict(conflictRef.current);
            }
          } else setConflict(false);
        } catch {
          setConflict(false);
        }
        assign(local);
        parkProtectedDraft();
        try {
          if (!pinnedId) localStorage.setItem(selectedKey, id);
        } catch {}
        setState(restored ? "Восстановлен локальный черновик" : "Сохранено");
      } catch (e) {
        if (sequence === loadSequence.current && !options.signal?.aborted) {
          if (pinnedId && (e as { status?: number }).status === 404) {
            handleMissingPinned();
          } else {
            notify((e as Error).message, "error");
            setState("Не удалось загрузить");
          }
        }
      } finally {
        if (pendingSelection.current === selection) pendingSelection.current = null;
        if (sequence === loadSequence.current) setLoading(false);
      }
    },
    [
      assign,
      workspaceId,
      notify,
      flushDraft,
      persistDraft,
      parkProtectedDraft,
      selectedKey,
      pinnedId,
      handleMissingPinned,
      kind,
    ],
  );
  useEffect(() => {
    mounted.current = true;
    let live = true;
    const controller = new AbortController();
    const { signal } = controller;
    setRemoved(false);
    const catalogue = readBoardCollection(workspaceId, kind, signal, projectSync);
    if (pinnedId) void select(pinnedId, { signal, catalogue });
    catalogue
      .then((items) => {
        if (!live) return;
        setList(items);
        setCollectionLoaded(true);
        if (pinnedId) return;
        let preferred: string | null = null;
        try {
          preferred = localStorage.getItem(selectedKey);
        } catch {}
        const initial = items.find((item) => item.id === preferred) || items[0];
        if (initial) void select(initial.id, { signal });
        else {
          setLoading(false);
          setState(kind === "board" ? "Нет досок" : "Нет презентаций");
        }
      })
      .catch((e) => {
        if (live) {
          controller.abort();
          setState("Ошибка загрузки досок");
          setLoading(false);
          notify(e.message, "error");
        }
      });
    return () => {
      live = false;
      mounted.current = false;
      controller.abort();
    };
  }, [workspaceId, kind, pinnedId]);
  const change = useCallback(
    (
      document: BoardDocument,
      record = true,
      options?: { deferDraft?: boolean },
    ) => {
      const old = current.current;
      if (!old) return;
      const nodes = reconcileFrameNodes(old.document.nodes, document.nodes);
      if (
        nodes.some(
          (node) =>
            (node.width ?? 0) > 10000 ||
            (node.height ?? 0) > 10000 ||
            Math.abs(node.position.x) > 1000000 ||
            Math.abs(node.position.y) > 1000000,
        )
      ) {
        notify(
          "Раскладка выходит за предельный размер холста или блока.",
          "error",
        );
        return;
      }
      document = protectBoardChanges(
        old.id,
        old.document,
        { ...document, nodes },
        locks(),
      );
      // Navigation is personal view state, never a document edit.
      document = { ...document, viewport: old.document.viewport };
      if (canvasKey(document) === canvasKey(old.document)) return;
      if (record) {
        history.current.push({ before: old.document, after: document });
        if (history.current.length > 60) history.current.shift();
        future.current = [];
      }
      const next = { ...old, document };
      assign(next);
      setHistoryTick((n) => n + 1);
      const key = draftKey(workspaceId, old.id);
      const value = { baseRevision: old.revision, document };
      if (options?.deferDraft) {
        if (pendingDraft.current && pendingDraft.current.key !== key)
          flushDraft();
        cancelDraft();
        pendingDraft.current = { key, value };
        draftTimer.current = setTimeout(flushDraft, 200);
      } else if (!persistDraft(key, value))
        notify(
          "Локальный черновик не записан: хранилище браузера недоступно.",
          "error",
        );
      setState("Изменения…");
    },
    [assign, workspaceId, notify, cancelDraft, flushDraft, persistDraft, locks],
  );
  const receive = useCallback(
    (value: Board, acknowledged?: BoardDocument) => {
      if (boardKind(value.document) !== kind) return;
      const selection = pendingSelection.current;
      if (
        selection?.id === value.id &&
        (!selection.updated || selection.updated.revision < value.revision)
      )
        selection.updated = value;
      for (const events of creationEvents.current) {
        const previous = events.get(value.id);
        if (!previous || previous.revision < value.revision)
          events.set(value.id, value);
      }
      setList((items) =>
        items.some((item) => item.id === value.id)
          ? items.map((item) =>
              item.id === value.id && item.revision < value.revision
                ? value
                : item,
            )
          : [value, ...items],
      );
      const old = current.current;
      if (!old || old.id !== value.id || value.revision <= old.revision) return;
      latestRemote.current = value;
      setPersisted(value);
      parkProtectedDraft();
      const local = current.current!;
      const pending = pendingMutation.current;
      const sent =
        pending?.boardId === value.id
          ? (JSON.parse(pending.document) as BoardDocument)
          : undefined;
      const ownEcho =
        sent &&
        pending &&
        !pending.acknowledged &&
        containsBoardChanges(pending.base, sent, value.document);
      if (ownEcho && pending) pending.acknowledged = true;
      const base =
        acknowledged ||
        (ownEcho ? sent : undefined) ||
        (saved.current
          ? (JSON.parse(saved.current) as BoardDocument)
          : old.document);
      const localDocument = protectBoardChanges(
        value.id,
        value.document,
        local.document,
        locks(),
      );
      const merged = mergeBoardDocuments(base, localDocument, value.document);
      if (merged.conflicts.length || conflictRef.current) {
        flushDraft();
        persistDraft(draftKey(workspaceId, value.id), {
          baseRevision: local.revision,
          document: local.document,
        });
        conflictRef.current = true;
        setConflict(true);
        setState("Конфликт версий — локальный черновик сохранён");
        return;
      }
      saved.current = contentKey(value.document);
      const document = {
        ...merged.document,
        viewport: local.document.viewport,
      };
      assign({ ...value, document });
      const hasChanges = canvasKey(document) !== canvasKey(value.document);
      persistDraft(
        draftKey(workspaceId, value.id),
        hasChanges ? { baseRevision: value.revision, document } : null,
      );
      setState(hasChanges ? "Изменения…" : "Сохранено");
      setHistoryTick((n) => n + 1);
    },
    [
      assign,
      flushDraft,
      parkProtectedDraft,
      persistDraft,
      workspaceId,
      locks,
      kind,
    ],
  );
  const save = useCallback(async () => {
    parkProtectedDraft();
    flushDraft();
    const snapshot = current.current;
    if (
      !snapshot ||
      saving.current ||
      conflictRef.current ||
      !dirty(snapshot.document)
    )
      return;
    saving.current = true;
    let finishSave!: () => void;
    savingDone.current = new Promise<void>((resolve) => {
      finishSave = resolve;
    });
    inFlightDocument.current = contentKey(snapshot.document);
    setState("Сохранение…");
    const serialized = contentKey(snapshot.document);
    if (
      pendingMutation.current?.boardId !== snapshot.id ||
      pendingMutation.current.revision !== snapshot.revision ||
      pendingMutation.current.document !== serialized
    )
      pendingMutation.current = {
        id: crypto.randomUUID(),
        boardId: snapshot.id,
        revision: snapshot.revision,
        document: serialized,
        base: JSON.parse(saved.current) as BoardDocument,
      };
    const mutation = pendingMutation.current;
    try {
      const result = await api<Board>(`/api/boards/${snapshot.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          baseRevision: snapshot.revision,
          mutationId: mutation.id,
          document: snapshot.document,
        }),
      });
      receive(result, snapshot.document);
      if (pendingMutation.current?.id === mutation.id)
        pendingMutation.current = null;
      if (
        current.current?.id === snapshot.id &&
        !conflictRef.current &&
        dirty(current.current.document)
      )
        setRetry((n) => n + 1);
    } catch (e) {
      if (current.current?.id !== snapshot.id || !mounted.current) return;
      flushDraft();
      const error = e as Error & { status?: number; code?: string };
      if (error.status === 423 || error.code === "ENTITY_AGENT_LOCKED") {
        parkProtectedDraft();
        setState("Агент работает — черновик сохранён");
      } else if (
        error.status === 409 ||
        /revision|conflict|конфликт/i.test(error.message) ||
        error.code === "REVISION_CONFLICT"
      ) {
        if (
          current.current.revision > snapshot.revision &&
          !conflictRef.current
        ) {
          // A newer event already rebased the local viewport safely.
          setRetry((n) => n + 1);
          return;
        }
        conflictRef.current = true;
        setConflict(true);
        setState("Конфликт версий");
      } else {
        setState("Не сохранено — повторить");
        notify(error.message, "error");
      }
    } finally {
      saving.current = false;
      inFlightDocument.current = "";
      finishSave();
      savingDone.current = null;
    }
  }, [receive, parkProtectedDraft, notify, flushDraft]);
  useEffect(() => {
    if (!projectSync) return;
    const removeRemote = (id: string) => {
      setList((items) => items.filter((b) => b.id !== id));
      if (pinnedId === id) {
        ++loadSequence.current;
        handleMissingPinned();
        return;
      }
      const old = current.current;
      if (old?.id !== id) return;
      setPersisted(null);
      if (dirty(old.document)) {
        flushDraft();
        conflictRef.current = true;
        setConflict(true);
        setState("Доска удалена. Локальный черновик сохранён");
      } else {
        cancelDraft(draftKey(workspaceId, id));
        assign(null);
        saved.current = "";
      }
    };
    const unsubscribe = projectSync.subscribe((event) => {
      if (event.type === "board.updated") receive(event.data as Board);
      if (event.type === "board.deleted")
        removeRemote(event.entityId || (event.data as { id: string }).id);
    });
    let reconnectRequest: AbortController | undefined;
    const reconnect = projectSync.onReconnect(() => {
      reconnectRequest?.abort();
      reconnectRequest = new AbortController();
      const { signal } = reconnectRequest;
      const requestedBoard = current.current;
      void readBoardCollection(workspaceId, kind, signal, projectSync)
        .then((items) => {
          if (signal.aborted) return;
          setList(items);
          const old = current.current;
          if (
            old &&
            old.id === requestedBoard?.id &&
            old.revision === requestedBoard.revision &&
            !items.some((b) => b.id === old.id)
          )
            removeRemote(old.id);
          else if (old)
            return api<Board>(`/api/boards/${old.id}`, { signal }).then(board => {
              if (!signal.aborted) receive(board);
            });
        })
        .catch((e) => {
          if (!signal.aborted) notify(e.message, "error");
        });
    });
    return () => {
      unsubscribe();
      reconnect();
      reconnectRequest?.abort();
    };
  }, [
    projectSync,
    receive,
    assign,
    notify,
    workspaceId,
    cancelDraft,
    flushDraft,
    persistDraft,
    kind,
    pinnedId,
    handleMissingPinned,
  ]);
  const flush = useCallback(async () => {
    const id = current.current?.id;
    flushDraft();
    if (!id) return;
    if (savingDone.current) await savingDone.current;
    for (let attempt = 0; attempt <= 5; attempt++) {
      const value = current.current;
      if (value?.id !== id)
        throw new Error("Документ изменился во время сохранения.");
      if (conflictRef.current)
        throw new Error(
          "Разрешите конфликт версий. Локальный черновик сохранён.",
        );
      if (!dirty(value.document)) return;
      if (attempt < 5) await save();
    }
    throw new Error(`Не удалось сохранить ${noun}.`);
  }, [save, flushDraft, dirty, noun]);
  useEffect(() => {
    if (!projectSync) return;
    return projectSync.register(`canvas-save:${kind}:${pinnedId ?? ""}`, {
      context: () => (registerContext ? { boardId: current.current?.id } : {}),
      flush,
    });
  }, [projectSync, flush, kind, registerContext, pinnedId]);
  const saveOnInterval = useEffectEvent((boardId: string, interval: number) => {
    if (
      mounted.current &&
      current.current?.id === boardId &&
      !pendingSelection.current &&
      autosaveInterval === interval
    )
      void save();
  });
  const boardId = board?.id;
  useEffect(() => () => {
    if (autosaveTimer.current !== null) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = null;
  }, [boardId, autosaveInterval, loading, conflict]);
  useEffect(() => {
    if (
      autosaveTimer.current !== null ||
      autosaveInterval === null ||
      loading || conflict || saving.current ||
      !boardId || !board?.document || !dirty(board.document)
    ) return;
    // Keep the first dirty edit's deadline. Later edits update the snapshot
    // read by save(), without moving that deadline.
    autosaveTimer.current = setTimeout(() => {
      autosaveTimer.current = null;
      saveOnInterval(boardId, autosaveInterval);
    }, autosaveInterval);
  }, [boardId, board?.document, autosaveInterval, loading, conflict, retry, dirty]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      flushDraft();
      if (current.current && dirty(current.current.document)) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") flushDraft();
    };
    window.addEventListener("beforeunload", warn);
    window.addEventListener("pagehide", flushDraft);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      flushDraft();
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("pagehide", flushDraft);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [flushDraft]);
  const create = async (
    name: string,
    document?: BoardDocument,
    preserveSelection = false,
    mutationId?: string,
    selectionSequence = loadSequence.current,
  ) => {
    flushDraft();
    // The new ID is known only after POST returns. Retain events observed while
    // it is pending so a later edit cannot be replaced by the creation snapshot.
    const events = new Map<string, Board>();
    creationEvents.current.add(events);
    let value: Board;
    try {
      const created = await createCanvasDocument(kind, name, document, mutationId);
      const observed = events.get(created.id);
      value =
        observed && observed.revision > created.revision ? observed : created;
    } finally {
      creationEvents.current.delete(events);
    }
    flushDraft();
    // The original conflicting draft remains recoverable after creating a copy.
    // The creation event can arrive before its HTTP response. Keep one entry
    // per board and do not replace a newer event with the creation revision.
    setList((items) =>
      items.some((item) => item.id === value.id)
        ? items.map((item) =>
            item.id === value.id && item.revision < value.revision
              ? value
              : item,
          )
        : [value, ...items],
    );
    if (
      pinnedId ||
      (preserveSelection && selectionSequence !== loadSequence.current)
    )
      return value;
    ++loadSequence.current;
    setLoading(false);
    unknownRestoredBase.current = false;
    latestRemote.current = value;
    setPersisted(value);
    try {
      localStorage.setItem(selectedKey, value.id);
    } catch {}
    saved.current = contentKey(value.document);
    conflictRef.current = false;
    setConflict(false);
    parkedRef.current = [];
    setParkedDrafts([]);
    history.current = [];
    future.current = [];
    assign(value);
    setState("Сохранено");
    return value;
  };
  const rename = async (name: string) => {
    const value = current.current;
    if (!value) return;
    if (!canRename()) throw new Error("Агент работает с названием доски");
    if (saving.current) throw new Error("Дождитесь завершения сохранения.");
    await save();
    if (conflictRef.current)
      throw new Error("Сначала разрешите конфликт версий.");
    const fresh = current.current;
    if (fresh?.id !== value.id)
      throw new Error("Документ изменился перед переименованием.");
    if (!canRename()) throw new Error("Агент работает с названием доски");
    const renamed = await api<Board>(`/api/boards/${fresh.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        baseRevision: fresh.revision,
        mutationId: crypto.randomUUID(),
        name,
        document: fresh.document,
      }),
    });
    receive(renamed, fresh.document);
    setList((items) =>
      items.map((item) =>
        item.id === renamed.id && item.revision < renamed.revision
          ? renamed
          : item,
      ),
    );
  };
  const remove = async () => {
    const value = current.current;
    if (!value) return;
    if (!canDelete())
      throw new Error("Дождитесь завершения работы агента с доской");
    try {
      await api(`/api/boards/${value.id}`, {
        method: "DELETE",
        body: JSON.stringify({
          baseRevision: value.revision,
          mutationId: crypto.randomUUID(),
        }),
      });
    } catch (error) {
      flushDraft();
      if ((error as { status?: number }).status === 409) {
        conflictRef.current = true;
        setConflict(true);
        setState("Доска изменена. Обновите версию перед удалением.");
      }
      throw error;
    }
    persistDraft(draftKey(workspaceId, value.id), null);
    const remaining = list.filter((b) => b.id !== value.id);
    setList((items) => items.filter((board) => board.id !== value.id));
    if (current.current?.id !== value.id && current.current) return;
    ++loadSequence.current;
    assign(null);
    setPersisted(null);
    saved.current = "";
    setConflict(false);
    if (pinnedId) setRemoved(true);
    else if (remaining[0]) await select(remaining[0].id);
  };
  const applyTo = (
    targetId: string | null,
    transform: (board: Board) => BoardDocument,
    actionId: string = crypto.randomUUID(),
  ): Promise<Inserted> => {
    let write = addressedWrites.current.get(actionId);
    if (!write) {
      write = { targetId, selectionSequence: loadSequence.current };
      addressedWrites.current.set(actionId, write);
    }
    if (write.targetId !== targetId)
      return Promise.reject(new Error("Цель добавления изменилась."));
    if (write.outcome) return Promise.resolve(write.outcome);
    if (write.pending) return write.pending;
    const operation = write;
    const execute = async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (!operation.prepared) {
          // Only flush the captured document if it is still the current one.
          // Other targets are updated by ID without switching the canvas.
          const selected = current.current;
          if (
            targetId &&
            selected?.id === targetId &&
            (dirty(selected.document) || savingDone.current)
          )
            await flush();
          const target = targetId
            ? await api<Board>(`/api/boards/${encodeURIComponent(targetId)}`)
            : {
                id: "",
                name: kind === "board" ? "Новая доска" : "Новая презентация",
                document: kind === "presentation"
                  ? emptyPresentationDocument(await loadDefaultPresentationGrid())
                  : emptyDocument(),
                revision: 0,
                updatedAt: "",
              };
          if (
            (targetId && target.id !== targetId) ||
            boardKind(target.document) !== kind
          )
            throw new Error("Выбранный документ принадлежит другой панели.");
          const document = transform(target);
          const addedIds = (
            before: { id: string }[],
            after: { id: string }[],
          ) => {
            const previous = new Set(before.map((item) => item.id));
            return new Set(
              after
                .filter((item) => !previous.has(item.id))
                .map((item) => item.id),
            );
          };
          operation.prepared = {
            target,
            document,
            ids: addedIds(target.document.nodes, document.nodes),
            edgeIds: addedIds(target.document.edges, document.edges),
          };
        }
        const { target, document, ids, edgeIds } = operation.prepared;
        try {
          const board = targetId
            ? await api<Board>(`/api/boards/${encodeURIComponent(targetId)}`, {
                method: "PATCH",
                body: JSON.stringify({
                  baseRevision: target.revision,
                  mutationId: actionId,
                  document,
                }),
              })
            : await create(
                target.name,
                document,
                true,
                actionId,
                operation.selectionSequence,
              );
          if (
            (targetId && board.id !== targetId) ||
            boardKind(board.document) !== kind
          )
            throw new Error("Сервер вернул другой документ.");
          if (targetId) receive(board);
          const inserted = { boardId: board.id, ids, edgeIds };
          recordInsertion(inserted);
          return inserted;
        } catch (error) {
          // Only a rejected version check permits changing the payload.
          // An ambiguous response must replay the identical mutation.
          if (
            targetId &&
            (error as { code?: string }).code === "REVISION_CONFLICT"
          ) {
            operation.prepared = undefined;
            if (attempt < 2) continue;
          }
          throw error;
        }
      }
      throw new Error(`Не удалось сохранить ${noun}.`);
    };
    operation.pending = execute()
      .then((result) => {
        operation.outcome = result;
        operation.prepared = undefined;
        if (addressedWrites.current.size > 100) {
          const oldest = [...addressedWrites.current].find(
            ([key, item]) => key !== actionId && item.outcome,
          );
          if (oldest) addressedWrites.current.delete(oldest[0]);
        }
        return result;
      })
      .finally(() => {
        operation.pending = undefined;
      });
    return operation.pending;
  };
  const reload = async () => {
    if (!current.current) return;
    persistDraft(draftKey(workspaceId, current.current.id), null);
    conflictRef.current = false;
    setConflict(false);
    await select(current.current.id);
  };
  const recordHistory = useCallback(
    (
      document: BoardDocument,
      touched?: { nodeIds: string[]; edgeIds: string[] },
    ) => {
      if (current.current && touched) {
        const after = current.current.document;
        const restore = <T extends { id: string }>(
          before: T[],
          current: T[],
          touched: string[],
        ) => {
          const values = new Map(current.map((value) => [value.id, value]));
          for (const id of touched) {
            const original = before.find((value) => value.id === id);
            if (original) values.set(id, original);
            else values.delete(id);
          }
          const order = current
            .map((value) => value.id)
            .filter((id) => values.has(id));
          for (let index = 0; index < before.length; index++) {
            const id = before[index].id;
            if (!values.has(id) || order.includes(id)) continue;
            const successor = before
              .slice(index + 1)
              .find((value) => order.includes(value.id));
            if (successor) order.splice(order.indexOf(successor.id), 0, id);
            else order.push(id);
          }
          return order.map((id) => values.get(id)!);
        };
        document = {
          ...after,
          nodes: restore(document.nodes, after.nodes, touched.nodeIds),
          edges: restore(document.edges, after.edges, touched.edgeIds),
        };
      }
      if (
        !current.current ||
        boardValuesEqual(document, current.current.document)
      )
        return;
      history.current.push({
        before: document,
        after: current.current.document,
      });
      if (history.current.length > 60) history.current.shift();
      future.current = [];
      setHistoryTick((n) => n + 1);
    },
    [],
  );
  const recordInsertion = (inserted: Inserted) => {
    const value = current.current;
    if (
      value?.id !== inserted.boardId ||
      recordedInsertions.current.has(inserted)
    )
      return;
    const document = value.document;
    if (
      ![...inserted.ids].some((id) =>
        document.nodes.some((node) => node.id === id),
      )
    )
      return;
    // Build the undo entry from the merged current document so unrelated
    // changes that arrived during the addressed write remain in both states.
    recordHistory({
      ...document,
      nodes: document.nodes.filter((node) => !inserted.ids.has(node.id)),
      edges: document.edges.filter((edge) => !inserted.edgeIds.has(edge.id)),
    });
    recordedInsertions.current.add(inserted);
  };
  const travel = (backwards: boolean) => {
    const source = backwards ? history : future;
    const destination = backwards ? future : history;
    const entry = source.current.at(-1);
    const value = current.current;
    if (!entry || !value) return;
    const merged = mergeBoardDocuments(
      backwards ? entry.after : entry.before,
      backwards ? entry.before : entry.after,
      value.document,
    );
    if (
      merged.conflicts.length ||
      !boardValuesEqual(
        merged.document,
        protectBoardChanges(value.id, value.document, merged.document, locks()),
      )
    ) {
      notify(
        "Это изменение затрагивает обновлённый или занятый агентом блок. Остальные блоки доступны.",
        "info",
      );
      return;
    }
    source.current.pop();
    change(merged.document, false);
    const after = current.current!.document;
    destination.current.push(
      backwards
        ? { before: after, after: value.document }
        : { before: value.document, after },
    );
  };
  const tabDocument = board?.document;
  const baseline = saved.current;
  const hasChanges = useMemo(
    () => !!tabDocument && differsFromSaved(tabDocument, baseline),
    [tabDocument, baseline],
  );
  const undo = () => travel(true);
  const redo = () => travel(false);
  return {
    list,
    removed,
    board,
    persisted,
    current,
    loading,
    ready: !loading && collectionLoaded && (!!board || !list.length),
    state,
    hasChanges,
    saving: saving.current,
    manualSavePending:
      autosaveInterval === null && !!board && !loading && !conflict &&
      !saving.current && hasChanges,
    conflict,
    editable: true,
    getWorkIndex,
    canEditNode,
    canRemoveNode,
    canEditEdge,
    canRename,
    canDelete,
    parkedDrafts,
    change,
    receive,
    select,
    create,
    applyTo,
    rename,
    remove,
    reload,
    save,
    flush,
    flushDraft,
    undo,
    redo,
    recordHistory,
    recordInsertion,
    selectionSequence: () => loadSequence.current,
    canUndo: history.current.length > 0,
    canRedo: future.current.length > 0,
    historyTick,
  };
}
