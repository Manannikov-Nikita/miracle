import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Group, Panel, Separator, useGroupRef } from "react-resizable-panels";
import type {
  BoardKind,
  Connection,
  QueryDocument,
  QueryRun,
  ResultSet,
} from "../shared/types";
import type { ProjectTextFile } from "../shared/project-files";
import type {
  ProjectFileDeleter,
  ProjectFileMover,
} from "./project-file-drafts";
import {
  api,
  openLocalSession,
  requiresSessionReload,
  type ApiRequestError,
} from "./api";
import { createMetadataStore } from "./metadata-store";
import { Brand, ErrorBox, Modal, Spinner, Toasts } from "./components/UI";
import Connections from "./components/Connections";
import Explorer, {
  type ExplorerKind,
  type ExplorerSourceView,
} from "./components/Explorer";
import SqlWorkspace, { type SqlSourceRequest } from "./components/SqlWorkspace";
import BoardWorkspace from "./board/BoardWorkspace";
import { ProjectSyncProvider, useProjectSync } from "./agents/ProjectSync";
import AgentAssistant from "./agents/AgentAssistant";
import WorkspaceRail from "./components/WorkspaceRail";
import WorkspaceColumn, {
  columnDragType,
  startColumnDrag,
  paneLabels,
} from "./components/WorkspaceColumn";
import {
  SQL_TAB_DRAG_TYPE as editorTabDragType,
  type SqlDocumentDrop,
} from "./components/sql-column-layout";
import WorkspaceSearch, {
  type SearchNavigation,
} from "./components/WorkspaceSearch";
import SettingsDialog from "./components/SettingsDialog";
import ProjectGitButton, {
  type ProjectGitEditorState,
} from "./git/ProjectGitButton";
import ExplorerPanel from "./components/ExplorerPanel";
import {
  openNotebookSearchResult,
  type NotebookDirectoryListing,
} from "./jupyter/notebook-search";
import type { NotebookSearchNavigation } from "../shared/workspace-search";
import { useJupyterNotebooks } from "./jupyter/useJupyterNotebook";
import { JupyterConnectionDialog } from "./jupyter/JupyterConnectionDialog";
import { JupyterProjectSync } from "./jupyter/JupyterProjectSync";
import { JupyterDirectory } from "./jupyter/JupyterDirectory";
import { NotebookPane } from "./jupyter/NotebookPane";
import { CanvasWorkspaceProvider } from "./canvas-workspace";
import {
  PANE_MIN_WIDTH,
  PANE_ORDER,
  orderedPanes,
  openBeside,
  PANES_BY_MODE,
  isPairMode,
  isPaneMode,
  readPaneLayout,
  resetPaneLayout,
  savePaneLayout,
  selectPaneMode,
  setPaneVisible,
  type PairMode,
  type Pane,
  type PaneMode,
  type PaneView,
} from "./workspace-panes";

const PANE_DIVIDER_LABEL: Partial<Record<PairMode, string>> = {
  split: "Размер SQL и доски",
  "sql-presentation": "Размер SQL и презентации",
  "board-presentation": "Размер доски и презентации",
};

type EditorGroup = 0 | 1;
const editorPanes = ["sql", "secondary"] as const;
const otherGroup = (group: EditorGroup): EditorGroup => (group === 0 ? 1 : 0);
const isEditorPane = (pane: Pane) => pane === "sql" || pane === "secondary";
const isCanvasPane = (pane: Pane) =>
  pane === "board" || pane === "presentation";

export default function App() {
  const agentComposer = useRef<{ open: () => void }>(null);
  const [workspaceId, setWorkspaceId] = useState("");
  const notebooks = useJupyterNotebooks(workspaceId);
  const [flippedNotebooks, setFlippedNotebooks] = useState(false);
  const [lastEditor, setLastEditor] = useState<EditorGroup>(0);
  const notebookFor = (group: EditorGroup) =>
    notebooks[flippedNotebooks ? otherGroup(group) : group];
  const jupyter = notebookFor(lastEditor);
  const siblingNotebook = notebookFor(otherGroup(lastEditor));
  const [notebookShown, setNotebookShown] = useState<[boolean, boolean]>([
    false,
    false,
  ]);
  const [secondaryHost, setSecondaryHost] = useState<HTMLDivElement | null>(
    null,
  );
  const [chatHost, setChatHost] = useState<HTMLDivElement | null>(null);
  const dropDocument = useRef<SqlDocumentDrop | null>(null);
  const registerDocumentDrop = useCallback(
    (handler: typeof dropDocument.current) => {
      dropDocument.current = handler;
    },
    [],
  );
  const lastWithoutChat = useRef<PaneView | null>(null);
  const [notebookDirectory, setNotebookDirectory] =
    useState<NotebookDirectoryListing>();
  const [notebookNavigation, setNotebookNavigation] =
    useState<NotebookSearchNavigation>();
  const notebookContext = useMemo(
    () =>
      jupyter.connection
        ? {
            connectionId: jupyter.connection.id,
            host: jupyter.connection.host,
            document: jupyter.document,
            cellKeys: jupyter.cellKeys,
            dirty: jupyter.dirty,
            directory: notebookDirectory,
            otherDocument: {
              document: siblingNotebook.document,
              cellKeys: siblingNotebook.cellKeys,
              dirty: siblingNotebook.dirty,
            },
          }
        : undefined,
    [
      jupyter.connection,
      jupyter.document,
      jupyter.cellKeys,
      jupyter.dirty,
      notebookDirectory,
      siblingNotebook.document,
      siblingNotebook.cellKeys,
      siblingNotebook.dirty,
    ],
  );
  const [jupyterDialog, setJupyterDialog] = useState(false);
  function selectNotebook(group: EditorGroup, show: boolean) {
    setNotebookShown((previous) => {
      if (previous[group] === show) return previous;
      const next: [boolean, boolean] = [...previous];
      next[group] = show;
      return next;
    });
  }
  const notebookActive = (group: EditorGroup) =>
    notebookShown[group] && !!notebookFor(group).document;
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<Error>();
  const [workspaceError, setWorkspaceError] = useState<ApiRequestError>();
  const [connections, setConnections] = useState<Connection[]>([]);
  const [connectionId, setConnectionId] = useState("");
  const metadata = useMemo(() => createMetadataStore(api), [workspaceId]);
  const sourceViews = useMemo(
    () => new Map<string, ExplorerSourceView>(),
    [workspaceId],
  );
  useEffect(() => () => metadata.dispose(), [metadata]);
  const [explorer, setExplorer] = useState<ExplorerKind | null>("sources");
  const [explorerDrawer, setExplorerDrawer] = useState(false);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchNavigation, setSearchNavigation] = useState<SearchNavigation>();
  useEffect(() => {
    setSearchOpen(false);
    setSearchNavigation(undefined);
    setNotebookNavigation(undefined);
    setNotebookDirectory(undefined);
    setFlippedNotebooks(false);
    setNotebookShown([false, false]);
  }, [workspaceId]);
  const [queryRevision, setQueryRevision] = useState(0);
  const [sourceToOpen, setSourceToOpen] = useState<SqlSourceRequest | null>(
    null,
  );
  const [savedToOpen, setSavedToOpen] = useState<QueryDocument | null>(null);
  const [fileToOpen, setFileToOpen] = useState<ProjectTextFile | null>(null);
  const [fileTargetColumn, setFileTargetColumn] = useState<EditorGroup>();
  const [fileRevision, setFileRevision] = useState(0);
  const fileMover = useRef<ProjectFileMover | null>(null);
  const registerFileMover = useCallback((move: ProjectFileMover | null) => {
    fileMover.current = move;
  }, []);
  const moveProjectFile = useCallback<ProjectFileMover>((input) => {
    if (!fileMover.current)
      throw new Error(
        "Редактор ещё загружается. Повторите перемещение через несколько секунд.",
      );
    return fileMover.current(input);
  }, []);
  const fileDeleter = useRef<ProjectFileDeleter | null>(null);
  const registerFileDeleter = useCallback(
    (remove: ProjectFileDeleter | null) => {
      fileDeleter.current = remove;
    },
    [],
  );
  const deleteProjectFile = useCallback<ProjectFileDeleter>((input) => {
    if (!fileDeleter.current)
      throw new Error(
        "Редактор ещё загружается. Повторите удаление через несколько секунд.",
      );
    return fileDeleter.current(input);
  }, []);
  const [gitEditorState, setGitEditorState] =
    useState<ProjectGitEditorState | null>(null);
  const projectFilesChanged = useCallback(
    () => setFileRevision((value) => value + 1),
    [],
  );
  const [incomingResult, setIncomingResult] = useState<ResultSet | null>(null);
  const [narrow, setNarrow] = useState(() => window.innerWidth < 1024);
  const [paneView, setPaneView] = useState<PaneView>({
    mode: "split",
    focusedPane: null,
  });
  const { mode: paneMode, focusedPane } = paneView;
  const visiblePanes = orderedPanes(paneView);
  const activeCanvas =
    focusedPane && isCanvasPane(focusedPane)
      ? focusedPane
      : visiblePanes.find(isCanvasPane);
  const docked = visiblePanes.includes("chat");
  // A pane keeps its React identity when the two visible siblings exchange places.
  const panelOrder =
    paneView.reversed && visiblePanes.length === 2
      ? PANE_ORDER.map((pane) =>
          pane === visiblePanes[0]
            ? visiblePanes[1]
            : pane === visiblePanes[1]
              ? visiblePanes[0]
              : pane,
        )
      : PANE_ORDER;
  const lastEditorPair = useRef<[PaneView, PaneView]>([
    { mode: "split", focusedPane: "sql" },
    { mode: "editors", focusedPane: "secondary" },
  ]);
  const [toasts, setToasts] = useState<
    { id: number; message: string; tone: string }[]
  >([]);
  const group = useGroupRef();
  const toastTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const notify = useCallback(
    (message: string, tone: "error" | "success" | "info" = "info") => {
      const id = Date.now() + Math.random();
      setToasts((s) => [...s.slice(-3), { id, message, tone }]);
      const timer = setTimeout(
        () => {
          setToasts((s) => s.filter((t) => t.id !== id));
          toastTimers.current.delete(timer);
        },
        tone === "error" ? 10000 : 5000,
      );
      toastTimers.current.add(timer);
    },
    [],
  );
  function acceptWorkspace(next: string) {
    if (next) {
      try {
        const saved = JSON.parse(
          localStorage.getItem(`miracle:view:${next}`) || "{}",
        );
        const savedMode: unknown = saved.paneMode;
        const mode = isPaneMode(savedMode) ? savedMode : "split";
        setPaneView({
          mode,
          reversed: saved.reversed === true && isPairMode(mode),
          focusedPane: PANES_BY_MODE[mode].includes(saved.focusedPane)
            ? saved.focusedPane
            : null,
        });
        setLastEditor(
          saved.lastEditor === 1 || saved.focusedPane === "secondary" ? 1 : 0,
        );
        lastWithoutChat.current =
          isPaneMode(saved.beforeChat?.mode) &&
          !PANES_BY_MODE[saved.beforeChat.mode as PaneMode].includes("chat")
            ? {
                mode: saved.beforeChat.mode,
                reversed: saved.beforeChat.reversed === true,
                focusedPane: null,
              }
            : null;
        setExplorer(
          saved.explorer === null ||
            ["sources", "queries", "history"].includes(saved.explorer)
            ? saved.explorer
            : "sources",
        );
      } catch {
        setPaneView({ mode: "split", focusedPane: null });
        setExplorer("sources");
      }
    }
    setWorkspaceId(next);
  }
  useEffect(() => {
    if (workspaceId)
      localStorage.setItem(
        `miracle:view:${workspaceId}`,
        JSON.stringify({
          paneMode,
          focusedPane,
          explorer,
          reversed: paneView.reversed,
          lastEditor,
          beforeChat: docked ? lastWithoutChat.current : undefined,
        }),
      );
  }, [
    workspaceId,
    paneMode,
    focusedPane,
    paneView.reversed,
    lastEditor,
    docked,
    explorer,
  ]);
  async function loadWorkspace() {
    setLoading(true);
    setLoadError(undefined);
    try {
      const session = await openLocalSession();
      acceptWorkspace(session.workspaceId);
    } catch (e) {
      setLoadError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    const changed = (event: Event) =>
      setWorkspaceError((event as CustomEvent<ApiRequestError>).detail);
    window.addEventListener("miracle:workspace-changed", changed);
    void loadWorkspace();
    return () => {
      window.removeEventListener("miracle:workspace-changed", changed);
      for (const timer of toastTimers.current) clearTimeout(timer);
    };
  }, []);
  const loadConnections = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const c = await api<Connection[]>("/api/connections");
      setConnections(c);
      setConnectionId((id) =>
        c.some((x) => x.id === id)
          ? id
          : localStorage.getItem(`miracle:connection:${workspaceId}`) &&
              c.some(
                (x) =>
                  x.id ===
                  localStorage.getItem(`miracle:connection:${workspaceId}`),
              )
            ? localStorage.getItem(`miracle:connection:${workspaceId}`)!
            : c[0]?.id || "",
      );
    } catch (e) {
      notify((e as Error).message, "error");
    }
  }, [workspaceId, notify]);
  useEffect(() => {
    if (workspaceId) void loadConnections();
    else {
      setConnections([]);
    }
  }, [workspaceId, loadConnections]);
  useEffect(() => {
    if (workspaceId && connectionId)
      localStorage.setItem(`miracle:connection:${workspaceId}`, connectionId);
  }, [workspaceId, connectionId]);
  useEffect(() => {
    const media = window.matchMedia("(max-width:1023px)");
    const handler = () => setNarrow(media.matches);
    media.addEventListener("change", handler);
    return () => media.removeEventListener("change", handler);
  }, []);
  useLayoutEffect(() => {
    if (isPairMode(paneMode)) {
      for (const index of [0, 1] as const) {
        const pane = editorPanes[index];
        if (PANES_BY_MODE[paneMode].includes(pane)) {
          lastEditorPair.current[index] = {
            mode: paneMode,
            reversed: paneView.reversed,
            focusedPane: pane,
          };
        }
      }
    }
    if (!workspaceId || paneMode === "none") return;
    const handle = requestAnimationFrame(() => {
      group.current?.setLayout(readPaneLayout(workspaceId, paneMode));
    });
    return () => cancelAnimationFrame(handle);
  }, [group, paneMode, paneView.reversed, workspaceId]);
  function changePaneMode(mode: PaneMode) {
    setPaneView((view) => selectPaneMode(view, mode));
  }
  function setPaneVisibility(pane: Pane, visible?: boolean) {
    setPaneView((view) => setPaneVisible(view, pane, visible));
  }
  function focusPane(pane: Pane) {
    if (pane === "sql" || pane === "secondary")
      setLastEditor(pane === "sql" ? 0 : 1);
    setPaneView((view) =>
      view.focusedPane !== pane && PANES_BY_MODE[view.mode].includes(pane)
        ? { ...view, focusedPane: pane }
        : view,
    );
  }
  function showEditor(group: EditorGroup, notebook: boolean, beside = false) {
    setExplorerDrawer(false);
    selectNotebook(group, notebook);
    setLastEditor(group);
    const pane = editorPanes[group];
    setPaneView((view) => {
      const current = orderedPanes(view);
      const anchor = view.focusedPane ?? current[0];
      const next =
        beside && !current.includes(pane) && anchor
          ? openBeside(view, anchor, pane)
          : setPaneVisible(view, pane, true);
      return { ...next, focusedPane: pane };
    });
  }
  function showSql() {
    showEditor(lastEditor, false);
  }
  function showNotebook() {
    showEditor(lastEditor, true);
  }
  function openSqlBeside(target: EditorGroup) {
    showEditor(target, false, true);
  }
  function showJupyterDirectory() {
    setExplorer("queries");
    setExplorerDrawer(narrow);
  }
  async function openNotebook(
    path: string,
    target: EditorGroup,
    beside: boolean,
  ) {
    const sibling = otherGroup(target);
    if (notebookFor(target).document?.path === path) {
      showEditor(target, true, beside);
    } else if (notebookFor(sibling).document?.path === path) {
      if (beside) {
        setFlippedNotebooks((previous) => !previous);
        selectNotebook(sibling, notebookActive(target));
        showEditor(target, true, true);
      } else showEditor(sibling, true);
    } else if (await notebookFor(target).openNotebook(path)) {
      showEditor(target, true, beside);
    }
  }
  const openCanvas = useCallback((kind: BoardKind) => {
    setPaneView((view) => {
      const panes = orderedPanes(view);
      if (panes.includes(kind)) return view;
      const anchor =
        (view.focusedPane &&
          isEditorPane(view.focusedPane) &&
          view.focusedPane) ||
        panes.find(isEditorPane);
      return anchor
        ? openBeside(view, anchor, kind)
        : setPaneVisible(view, kind, true);
    });
  }, []);
  const openCanvasPair = useCallback(() => {
    setPaneView((view) => selectPaneMode(view, "board-presentation"));
  }, []);
  function swapColumns() {
    setPaneView((view) =>
      isPairMode(view.mode) ? { ...view, reversed: !view.reversed } : view,
    );
  }
  function dockChat(show: boolean) {
    if (show === docked) return;
    if (show) {
      lastWithoutChat.current = paneView;
      const anchor = focusedPane ?? visiblePanes[0];
      setPaneView(
        anchor
          ? openBeside(paneView, anchor, "chat")
          : { mode: "chat", focusedPane: "chat" },
      );
    } else {
      const anchor = visiblePanes.find((pane) => pane !== "chat");
      const prior = lastWithoutChat.current;
      if (prior && (!anchor || orderedPanes(prior).includes(anchor))) {
        const original = orderedPanes(prior);
        const reverse =
          !!anchor &&
          original.length === 2 &&
          original.indexOf(anchor) !== visiblePanes.indexOf(anchor);
        setPaneView({
          ...prior,
          reversed: reverse ? !prior.reversed : prior.reversed,
          focusedPane: anchor ?? prior.focusedPane,
        });
      } else setPaneVisibility("chat", false);
      lastWithoutChat.current = null;
    }
  }
  function hideColumn(pane: Pane) {
    if (pane === "chat") dockChat(false);
    else setPaneVisibility(pane, false);
  }
  function onColumnDrop(event: React.DragEvent, pane: Pane) {
    const data = event.dataTransfer;
    if (
      !data.types.includes(columnDragType) &&
      !data.types.includes(editorTabDragType)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (data.types.includes(columnDragType)) {
      const source = data.getData(columnDragType);
      if (source !== pane && visiblePanes.some((item) => item === source))
        swapColumns();
      return;
    }
    try {
      const {
        id,
        workspaceId: origin,
        group,
      } = JSON.parse(data.getData(editorTabDragType));
      if (typeof id !== "string" || origin !== workspaceId) return;
      const target =
        pane === "sql"
          ? 0
          : pane === "secondary"
            ? 1
            : otherGroup(group === 1 ? 1 : group === 0 ? 0 : lastEditor);
      dropDocument.current?.(id, target);
    } catch {
      /* An unrelated tab drag has no editor document in this workspace. */
    }
  }
  function resetCurrentSplit() {
    if (workspaceId && isPairMode(paneMode)) {
      resetPaneLayout(workspaceId, paneMode);
      group.current?.setLayout(readPaneLayout(workspaceId, paneMode));
    }
  }
  function resetLayout() {
    if (workspaceId) {
      for (const mode of (Object.keys(PANES_BY_MODE) as PaneMode[]).filter(
        isPairMode,
      )) {
        resetPaneLayout(workspaceId, mode);
      }
      localStorage.removeItem(`miracle:explorer-width:${workspaceId}`);
    }
    if (paneMode === "split")
      group.current?.setLayout(readPaneLayout(workspaceId, "split"));
    setPaneView({ mode: "split", focusedPane: "sql" });
    setLastEditor(0);
    window.dispatchEvent(new Event("miracle:reset-layout"));
  }
  if (loading)
    return (
      <div className="app-loading">
        <Brand large />
        <span>
          <Spinner />
          Открываем рабочую область…
        </span>
      </div>
    );
  const reloadAction = (
    <button
      type="button"
      className="button primary"
      onClick={() => location.reload()}
    >
      Перезагрузить страницу
    </button>
  );
  if (loadError)
    return (
      <div className="app-loading">
        <Brand large />
        <ErrorBox
          error={loadError}
          actions={
            requiresSessionReload(loadError) ? (
              reloadAction
            ) : (
              <button className="button primary" onClick={loadWorkspace}>
                Подключиться снова
              </button>
            )
          }
        />
      </div>
    );
  return (
    <ProjectSyncProvider
      workspaceId={workspaceId}
      reloadRequired={!!workspaceError}
    >
      <JupyterProjectSync
        workspace={jupyter}
        otherWorkspace={siblingNotebook}
        visible={
          notebookActive(lastEditor) &&
          visiblePanes.includes(editorPanes[lastEditor])
        }
      />
      <QueryEvents onChanged={() => setQueryRevision((r) => r + 1)} />
      <div className="app-shell">
        {workspaceError && (
          <ErrorBox error={workspaceError} actions={reloadAction} />
        )}
        <div className="workspace-body">
          <WorkspaceRail
            mode={paneMode}
            explorer={narrow && !explorerDrawer ? null : explorer}
            connectionCount={connections.length}
            gitControl={
              <ProjectGitButton
                workspaceId={workspaceId}
                hasUnsavedFiles={gitEditorState?.hasUnsavedFiles ?? false}
                onBeforeMutation={async () => {
                  if (!gitEditorState)
                    throw new Error(
                      "Дождитесь загрузки файлов редактора перед действием Git.",
                    );
                  await gitEditorState.onBeforeMutation();
                }}
                onBranchChanged={async () => {
                  if (gitEditorState) await gitEditorState.onBranchChanged();
                  else projectFilesChanged();
                }}
                onNotify={notify}
              />
            }
            onSelectMode={(mode) => {
              changePaneMode(mode);
              setExplorerDrawer(false);
            }}
            onTogglePane={(pane) =>
              setPaneVisibility(
                pane === "sql" &&
                  !visiblePanes.includes("sql") &&
                  visiblePanes.includes("secondary")
                  ? "secondary"
                  : pane,
              )
            }
            onSwapColumns={swapColumns}
            onOpenChat={() => dockChat(true)}
            onToggleExplorer={(kind) => {
              if (narrow) {
                setExplorerDrawer(explorer !== kind || !explorerDrawer);
                setExplorer(kind);
              } else setExplorer(explorer === kind ? null : kind);
            }}
            onResetLayout={() => {
              resetLayout();
              notify("Размеры панелей восстановлены", "success");
            }}
            onConnections={() => setConnectionsOpen(true)}
            onHelp={() => setHelpOpen(true)}
            onSettings={() => setSettingsOpen(true)}
            onSearch={() => setSearchOpen(true)}
          />
          {explorer && (!narrow || explorerDrawer) && (
            <ExplorerPanel
              key={workspaceId}
              workspaceId={workspaceId}
              drawer={narrow}
              minWorkspaceWidth={
                visiblePanes.reduce(
                  (width, pane) => width + PANE_MIN_WIDTH[pane],
                  0,
                ) + (isPairMode(paneMode) ? 5 : 0)
              }
            >
              <Explorer
                onClose={narrow ? () => setExplorerDrawer(false) : undefined}
                key={workspaceId}
                kind={explorer}
                workspaceId={workspaceId}
                connections={connections}
                activeConnectionId={connectionId}
                onConnectionChange={setConnectionId}
                metadata={metadata}
                sourceViews={sourceViews}
                onOpenConnections={() => setConnectionsOpen(true)}
                onOpenQuery={(q) => {
                  setExplorerDrawer(false);
                  setSavedToOpen(q);
                  showSql();
                }}
                onOpenFile={(file) => {
                  setExplorerDrawer(false);
                  setFileTargetColumn(undefined);
                  setFileToOpen(file);
                  showSql();
                }}
                onOpenFileBeside={(file) => {
                  const target = otherGroup(lastEditor);
                  setFileTargetColumn(target);
                  setFileToOpen(file);
                  openSqlBeside(target);
                }}
                remoteFiles={(filter) => (
                  <JupyterDirectory
                    key={jupyter.connection?.id ?? "disconnected"}
                    workspace={jupyter}
                    filter={filter}
                    onConnect={() => setJupyterDialog(true)}
                    onOpened={showNotebook}
                    onOpenNotebook={(path) =>
                      void openNotebook(path, lastEditor, false)
                    }
                    onOpenBeside={(path) =>
                      void openNotebook(path, otherGroup(lastEditor), true)
                    }
                    onListed={setNotebookDirectory}
                  />
                )}
                fileRevision={fileRevision}
                onMoveFile={moveProjectFile}
                onDeleteFile={deleteProjectFile}
                onOpenSource={(q, run) => {
                  setExplorerDrawer(false);
                  setSourceToOpen({ source: q, run });
                  showSql();
                }}
                queryRevision={queryRevision}
                onNotify={notify}
              />
            </ExplorerPanel>
          )}
          <main className="workbench">
            {paneMode === "none" && (
              <div className="workbench-empty" role="status">
                <p>Области скрыты</p>
                <span>
                  Включите редактор, доску или презентацию кнопками слева.
                </span>
              </div>
            )}
            <div
              className="workbench-panes"
              hidden={paneMode === "none"}
              inert={paneMode === "none"}
            >
              <CanvasWorkspaceProvider
                key={workspaceId}
                workspaceId={workspaceId}
                onOpen={openCanvas}
                onTransferOpen={openCanvasPair}
                onNotify={notify}
              >
                <WorkspaceSearch
                  key={`search:${workspaceId}`}
                  workspaceId={workspaceId}
                  open={searchOpen}
                  onOpenChange={setSearchOpen}
                  onNavigate={() => setExplorerDrawer(false)}
                  notebookContext={notebookContext}
                  onOpenNotebook={async (navigation) => {
                    const target =
                      siblingNotebook.document?.path === navigation.target.path
                        ? otherGroup(lastEditor)
                        : lastEditor;
                    try {
                      await openNotebookSearchResult(
                        notebookFor(target),
                        navigation.target,
                      );
                    } catch (error) {
                      notify((error as Error).message, "error");
                      return;
                    }
                    setNotebookNavigation(navigation);
                    showEditor(target, true);
                  }}
                  onOpenFile={(file, navigation) => {
                    setSavedToOpen(null);
                    setSourceToOpen(null);
                    setFileTargetColumn(undefined);
                    setFileToOpen(file);
                    setSearchNavigation(navigation);
                    showSql();
                  }}
                  onOpenQuery={(query, navigation) => {
                    setFileToOpen(null);
                    setSourceToOpen(null);
                    setSavedToOpen(query);
                    setSearchNavigation(navigation);
                    showSql();
                  }}
                />
                <Group
                  orientation="horizontal"
                  groupRef={group}
                  className="main-split"
                  defaultLayout={readPaneLayout(workspaceId, paneMode)}
                  disabled={!isPairMode(paneMode)}
                  onLayoutChanged={(
                    layout,
                    { isUserInteraction, requestedLayout },
                  ) => {
                    if (
                      isUserInteraction &&
                      workspaceId &&
                      isPairMode(paneMode)
                    ) {
                      savePaneLayout(
                        workspaceId,
                        paneMode,
                        requestedLayout ?? layout,
                      );
                    }
                  }}
                >
                  {panelOrder.map((pane) => {
                    const editor: EditorGroup = pane === "secondary" ? 1 : 0;
                    const paneTitle =
                      isEditorPane(pane) && notebookActive(editor)
                        ? notebookFor(editor).document?.name
                        : paneLabels[pane];
                    const visible = visiblePanes.includes(pane);
                    return (
                      <Fragment key={pane}>
                        <Panel
                          id={pane}
                          defaultSize={visible ? undefined : "0%"}
                          minSize={visible ? `${PANE_MIN_WIDTH[pane]}px` : "0%"}
                          maxSize={visible ? "100%" : "0%"}
                          disabled={!visible}
                        >
                          <WorkspaceColumn
                            pane={pane}
                            title={paneTitle}
                            visible={visible}
                            paired={visiblePanes.length === 2}
                            onFocus={() => focusPane(pane)}
                            onSwap={swapColumns}
                            onClose={() => hideColumn(pane)}
                            onDrop={(event) => onColumnDrop(event, pane)}
                          >
                            {isEditorPane(pane) ? (
                              <NotebookPane
                                workspace={notebookFor(editor)}
                                active={notebookActive(editor)}
                                onSelect={(show) => {
                                  selectNotebook(editor, show);
                                  focusPane(pane);
                                }}
                                onTabDragStart={
                                  visible && visiblePanes.length === 2
                                    ? (event) => {
                                        selectNotebook(editor, true);
                                        focusPane(pane);
                                        startColumnDrag(
                                          event.dataTransfer,
                                          pane,
                                        );
                                      }
                                    : undefined
                                }
                                onOpenBeside={(path) =>
                                  void openNotebook(
                                    path,
                                    otherGroup(editor),
                                    true,
                                  )
                                }
                                searchNavigation={
                                  notebookFor(editor).document?.path ===
                                  notebookNavigation?.target.path
                                    ? notebookNavigation
                                    : undefined
                                }
                                onSearchHandled={(requestId, missing) => {
                                  setNotebookNavigation((current) =>
                                    current?.requestId === requestId
                                      ? undefined
                                      : current,
                                  );
                                  if (missing)
                                    notify(
                                      "Совпадение в ноутбуке изменилось. Повторите поиск.",
                                    );
                                }}
                              >
                                {pane === "secondary" ? (
                                  <div
                                    className="secondary-sql-host"
                                    ref={setSecondaryHost}
                                  />
                                ) : (
                                  <SqlWorkspace
                                    columns={{
                                      hosts: [null, secondaryHost],
                                      visible: [
                                        visiblePanes.includes("sql") &&
                                          !notebookActive(0),
                                        visiblePanes.includes("secondary") &&
                                          !notebookActive(1),
                                      ],
                                      focused: lastEditor,
                                      onFocus: (group) =>
                                        focusPane(editorPanes[group]),
                                      onOpenBeside: openSqlBeside,
                                      onRegisterDocumentDrop:
                                        registerDocumentDrop,
                                    }}
                                    workspaceId={workspaceId}
                                    key={workspaceId}
                                    visible={visible && !notebookActive(0)}
                                    connections={connections}
                                    activeConnectionId={connectionId}
                                    onConnectionChange={setConnectionId}
                                    metadata={metadata}
                                    sourceToOpen={sourceToOpen}
                                    savedToOpen={savedToOpen}
                                    fileToOpen={fileToOpen}
                                    fileTargetColumn={fileTargetColumn}
                                    searchNavigation={searchNavigation}
                                    onSearchNavigationConsumed={(requestId) =>
                                      setSearchNavigation((current) =>
                                        current?.requestId === requestId
                                          ? undefined
                                          : current,
                                      )
                                    }
                                    onFileConsumed={() => {
                                      setFileToOpen(null);
                                      setFileTargetColumn(undefined);
                                    }}
                                    onProjectFileSaved={projectFilesChanged}
                                    onFileMoverChange={registerFileMover}
                                    onFileDeleterChange={registerFileDeleter}
                                    onGitEditorStateChange={setGitEditorState}
                                    onSourceConsumed={() =>
                                      setSourceToOpen(null)
                                    }
                                    onSavedConsumed={() => setSavedToOpen(null)}
                                    onQueriesChanged={() =>
                                      setQueryRevision((r) => r + 1)
                                    }
                                    onResult={(r) => {
                                      setIncomingResult(r);
                                      openCanvas("board");
                                    }}
                                    onNotify={notify}
                                    onOpenConnections={() =>
                                      setConnectionsOpen(true)
                                    }
                                    onMaximize={(index = 0) => {
                                      const target = editorPanes[index];
                                      if (paneMode === target)
                                        setPaneView(
                                          lastEditorPair.current[index],
                                        );
                                      else changePaneMode(target);
                                    }}
                                    onCollapse={(index = 0) =>
                                      setPaneVisibility(
                                        editorPanes[index],
                                        false,
                                      )
                                    }
                                  />
                                )}
                              </NotebookPane>
                            ) : pane === "chat" ? (
                              <div
                                className="docked-chat-host"
                                ref={setChatHost}
                              />
                            ) : (
                              <BoardWorkspace
                                workspaceId={workspaceId}
                                key={workspaceId}
                                kind={pane as BoardKind}
                                active={visible && activeCanvas === pane}
                                onActivate={() => focusPane(pane)}
                                onDiscussSelection={() => {
                                  focusPane(pane);
                                  agentComposer.current?.open();
                                }}
                                incomingResult={
                                  pane === "board" ? incomingResult : null
                                }
                                onIncomingConsumed={() =>
                                  setIncomingResult(null)
                                }
                                onOpenSource={(source, name) => {
                                  setSourceToOpen({ source, name });
                                  showSql();
                                }}
                                onNotify={notify}
                              />
                            )}
                          </WorkspaceColumn>
                        </Panel>
                        {isPairMode(paneMode) && visiblePanes[0] === pane && (
                          <Separator
                            className="resize-separator vertical"
                            aria-label={
                              PANE_DIVIDER_LABEL[paneMode] ?? "Ширина колонок"
                            }
                            disableDoubleClick
                            onDoubleClick={resetCurrentSplit}
                          />
                        )}
                      </Fragment>
                    );
                  })}
                </Group>
              </CanvasWorkspaceProvider>
            </div>
          </main>
        </div>
        {jupyterDialog && (
          <JupyterConnectionDialog
            workspace={jupyter}
            onClose={() => setJupyterDialog(false)}
            onConnected={() => {
              setJupyterDialog(false);
              showJupyterDirectory();
            }}
          />
        )}
        <Connections
          onJupyter={() => {
            setConnectionsOpen(false);
            if (jupyter.connection) showJupyterDirectory();
            else setJupyterDialog(true);
          }}
          open={connectionsOpen}
          onClose={() => setConnectionsOpen(false)}
          connections={connections}
          onChanged={(id) => {
            if (id) {
              metadata.invalidate(id);
              sourceViews.delete(id);
            }
            void loadConnections();
          }}
          onNotify={notify}
        />
        <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
        <Modal
          open={helpOpen}
          onOpenChange={setHelpOpen}
          title="Сочетания клавиш"
        >
          <p className="muted">
            Чтобы вставить изображение из буфера, щёлкните по доске или слайду и
            нажмите ⌘ / Ctrl + V.
          </p>
          <div className="shortcut-list">
            {[
              ["Поиск по проекту", "⌘ / Ctrl + K"],
              [
                "Справка по управлению ячейками Jupyter",
                "Esc, затем H в ноутбуке",
              ],
              [
                "Выполнить запрос под курсором или выделение",
                "⌘ / Ctrl + Enter",
              ],
              ["Найти в SQL-запросе", "⌘F / Ctrl+F"],
              ["Форматировать SQL", "⌥⌘L / Ctrl+Alt+L"],
              ["Подсказки SQL", "⌘I / Ctrl+Space"],
              ["Перейти по словам", "⌥ / Ctrl + ← / →"],
              ["Начало / конец строки", "⌘← / ⌘→ · Home / End"],
              ["Начало / конец файла", "⌘↑ / ⌘↓ · Ctrl+Home / End"],
              ["Сохранить SQL-файл", "⌘ / Ctrl + S"],
              ["Найти в редакторе", "⌘ / Ctrl + F"],
              ["Отменить действие", "⌘ / Ctrl + Z"],
              ["Перемещать доску", "Пробел + перетаскивание"],
              ["Выбрать несколько блоков", "Shift + клик или рамка"],
              ["Копировать выбранные блоки", "⌘ / Ctrl + C"],
              ["Вставить блоки или изображение из буфера", "⌘ / Ctrl + V"],
              ["Скопировать перетаскиванием", "Option / Alt + перетаскивание"],
              ["Менять размер без прилипания", "Option / Alt + край блока"],
              ["Сохранять пропорции графика", "Shift + угол графика"],
              ["Удалить выбранный объект", "Delete / Backspace"],
              ["Настроить объект или редактировать текст слайда", "Enter"],
              ["Меню выбранного элемента", "Shift + F10"],
              ["Новый слайд", "⌘ / Ctrl + M"],
              [
                "Предыдущий / следующий слайд в редакторе",
                "Page Up / Page Down",
              ],
              ["Показ с выбранного слайда", "Shift + F5"],
              ["Листать во время показа", "← / → · Пробел"],
              ["Завершить показ", "Esc"],
              ["Изменить размеры панелей", "Стрелки на разделителе"],
            ].map(([label, key]) => (
              <div key={label}>
                <span>{label}</span>
                <kbd>{key}</kbd>
              </div>
            ))}
          </div>
        </Modal>
        <Toasts
          items={toasts}
          onDismiss={(id) => setToasts((s) => s.filter((t) => t.id !== id))}
        />
        <AgentAssistant
          composerRef={agentComposer}
          docked={docked}
          dockHost={chatHost}
          onDockChange={dockChat}
          onDockFocus={() => focusPane("chat")}
          onOpenRun={async (id) => {
            const run = await api<QueryRun>(
              `/api/query-runs/${encodeURIComponent(id)}`,
            );
            setExplorerDrawer(false);
            setSourceToOpen({ source: run.source, run });
            showSql();
          }}
        />
      </div>
    </ProjectSyncProvider>
  );
}

function QueryEvents({ onChanged }: { onChanged: () => void }) {
  const sync = useProjectSync();
  const callback = useRef(onChanged);
  callback.current = onChanged;
  useEffect(
    () =>
      sync?.subscribe((event) => {
        if (event.type === "queries.changed") callback.current();
      }),
    [sync],
  );
  return null;
}
