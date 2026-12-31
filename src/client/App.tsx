import { CommentProvider, draftAddress } from "./comments/Comments";
import {
  memo,
  type ReactElement,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { DeleteShelf } from "./components/DeleteUndo";
import { WorkspaceGrid, resetGridSizes, type WorkspaceGridHandle } from "./components/WorkspaceGrid";
import type {
  Board,
  BoardKind,
  Connection,
  QueryDocument,
  QueryRun,
} from "../shared/types";
import { catalogDragType, readCatalogDrag, type CatalogFile } from "./catalog-drag";
import { duckDBExportFolder } from "../shared/query-exports";
import { LOCAL_DUCKDB_ID, localTableSql } from "../shared/local-duckdb";
import { projectDocumentFileKind, type ProjectDocumentRef, type ProjectTextFile } from "../shared/project-files";
import { isSqlProjectFile, projectPathContains } from "./project-file-drafts";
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
import { workspaceStorageId } from "./workspace-storage";
import { closedDocuments, type ClosedDocument } from "./closed-documents";
import { Brand, ErrorBox, Spinner, Toasts, type ToastItem } from "./components/UI";
import { NotifyContext } from "./notifications";
import { deferredDocument } from "./components/DeferredContent";
import { prepareSqlEditor } from "./components/DeferredEditor";
import Connections from "./components/Connections";
import ProjectOnboarding from "./components/ProjectOnboarding";
import Explorer, {
  type ExplorerSourceView,
  type ProjectExplorerView,
} from "./components/Explorer";
import SqlWorkspace, { type SqlSourceRequest } from "./components/SqlWorkspace";
import type { SqlExplorerEditor, SqlExplorerTarget, SqlWorkspaceProps } from "./components/sql-workspace-types";
import { useCanvasTabs } from "./useCanvasTabs";
import {
  isCanvasSlot,
  canvasSlots,
  readCanvasTabs,
  removeEmptyCanvasSlots,
  type CanvasSlot,
} from "./canvas-tabs";
import { ProjectSyncProvider, useProjectSync } from "./agents/ProjectSync";
import { AgentWindowBridge, visibleAgentTarget, type WindowRevealTarget } from "./agents/AgentWindowBridge";
import type { WindowControls, WindowSnapshot } from "./agents/window-arrangement";
import { requireWindow, windowPosition } from "./agents/window-layout";
import type { AgentPanel, AgentWindow } from "../shared/agent-windows";
import type { AgentObjectLink } from "../shared/agent-object-link";
import type { EditorLinkNavigation } from "./components/text-editor-reveal";
import AgentAssistant from "./agents/AgentAssistant";
import AgentHistoryPanel from "./agents/AgentHistoryPanel";
import { useAgentTabs } from "./agents/useAgentTabs";
import { WorkspaceDocumentBody } from "./components/WorkspaceDocumentBody";
import { CanvasLibrary } from "./components/CanvasLibrary";
import { WorkspaceCanvasTab, WorkspaceFileTab } from "./components/WorkspaceFileTab";
import { useJupyterFileTabs } from "./jupyter/JupyterFileTabs";
import type { JupyterDirectoryRename, JupyterFileTarget, JupyterNotebookRename } from "../shared/jupyter";
import WorkspaceRail, { type RailSection } from "./components/WorkspaceRail";
import WorkspaceColumn, {
  focusPaneContent,
  paneTabDragType,
  type NewDocumentKind,
} from "./components/WorkspaceColumn";
import {
  SQL_TAB_DRAG_TYPE as editorTabDragType,
  type SqlDocumentDrop,
  SQL_COLUMN_IDS, sqlColumnValues,
  type SqlColumnId as EditorGroup,
} from "./components/sql-column-layout";
import WorkspaceSearch, {
  type SearchNavigation,
} from "./components/WorkspaceSearch";
import SettingsDialog from "./components/SettingsDialog";
import { ProjectSettingsSync } from "./components/ProjectSettingsSync";
import ShortcutHelp from "./components/ShortcutHelp";
import ProjectGitButton, {
  type ProjectGitEditorState,
} from "./git/ProjectGitButton";
import ExplorerPanel from "./components/ExplorerPanel";
import { type NotebookDirectoryListing } from "./jupyter/notebook-search";
import { resolveWikiFile, type MarkdownFileLinks, type WikiLocation } from "./wiki-files";
import type { NotebookSearchNavigation } from "../shared/workspace-search";
import { useJupyterProfiles } from "./jupyter/useJupyterProfiles";
import { useNotebookTabs } from "./jupyter/useNotebookTabs";
import { JupyterProjectSync } from "./jupyter/JupyterProjectSync";
import { applyJupyterDirectoryRename, JupyterDirectory, type JupyterDirectoryCache } from "./jupyter/JupyterDirectory";
import { isNotebookSaveShortcut, saveNotebookFromKey } from "./jupyter/notebook-shortcuts";
import { JupyterNotebookRenameDialog } from "./jupyter/JupyterNotebookRenameDialog";
import { CanvasWorkspaceProvider, type CanvasWorkspace } from "./canvas-workspace";
import {
  PANE_MIN_WIDTH,
  PANE_ORDER,
  orderedPanes,
  placePaneTab,
  panesInTabGroup,
  readPaneView,
  paneColumns,
  isEditorPane,
  editorPanes,
  chatPanes,
  neighborPane,
  canSplitPane,
  swapPaneColumns,
  gridPreset,
  type PaneEdge,
  type EditorPane,
  openBeside,
  PANES_BY_MODE,
  isPairMode,
  isChatPane,
  type ChatPane,
  isPaneMode,
  resetPaneLayout,
  setPaneVisible,
  selectPaneMode,
  type PairMode,
  type Pane,
  type PaneMode,
  type PaneView,
} from "./workspace-panes";

const BoardWorkspace = deferredDocument(() => import("./board/BoardWorkspace").then(module => module.default));
const ProjectTerminal = deferredDocument(() => import("./terminal/ProjectTerminal").then(module => module.default));
const NotebookPane = deferredDocument(() => import("./jupyter/NotebookPane").then(module => module.NotebookPane));

const PANE_DIVIDER_LABEL: Partial<Record<PairMode, string>> = {
  split: "Размер SQL и доски",
  "sql-presentation": "Размер SQL и презентации",
  "board-presentation": "Размер доски и презентации",
};

const editorIndex = (pane: EditorPane) => editorPanes.indexOf(pane) as EditorGroup;
const indexOfPane = (panes: readonly Pane[], pane?: Pane | null) =>
  Math.max(0, pane ? panes.indexOf(pane) : 0) as EditorGroup;
const windowNumbers = [1, 2, 3, 4] as const;

function usePaneHosts() {
  const [hosts, setHosts] = useState<Partial<Record<Pane, HTMLDivElement | null>>>({});
  const refs = useMemo(() => new Map(PANE_ORDER.map(pane => [
    pane,
    (node: HTMLDivElement | null) => setHosts(previous =>
      previous[pane] === node ? previous : { ...previous, [pane]: node }),
  ])), []);
  return { hosts, refs };
}

function tabHost() {
  const node = document.createElement("span");
  node.className = "sql-tab-host";
  return node;
}

const TabSlot = memo(function TabSlot({ host }: { host: HTMLElement }) {
  return <span className="sql-tab-host" ref={node => {
    if (node && host.parentNode !== node) node.appendChild(host);
  }} />;
});

// Different panes can own the same strip as selection changes. Keep the order
// with the entire group and append newly seen keys after its surviving tabs.
function OrderedTabs({ panes, history, tabs }: {
  panes: Pane[];
  history: Map<Pane, Map<string, number>>;
  tabs: ReactElement[];
}) {
  const previous = history.get(panes[0]);
  // Header updates for dirty state, query progress and focus do not change
  // tab order. Place existing tabs directly at their saved positions.
  let ordered = tabs;
  let positions = previous;
  if (previous) {
    ordered = new Array<ReactElement>(previous.size);
    for (const tab of tabs) {
      const index = previous.get(tab.key!);
      if (index === undefined) ordered.push(tab);
      else ordered[index] = tab;
    }
    // Closed tabs leave holes. Compact only when some keys disappeared.
    if (ordered.length !== tabs.length) {
      ordered = ordered.filter(Boolean);
      positions = undefined;
    } else if (tabs.length !== previous.size) positions = undefined;
  }
  useLayoutEffect(() => {
    const next = positions ?? new Map(ordered.map((tab, index) => [tab.key!, index]));
    for (const pane of panes) if (history.get(pane) !== next) history.set(pane, next);
  });
  return ordered;
}

type WorkspaceFileTarget =
  | SqlExplorerTarget
  | { canvas: BoardKind; id: string }
  | { notebook: string; connectionId?: string }
  | { remote: JupyterFileTarget };

type OpenTab =
  | { kind: "sql" | "notebook" | "remote"; id: string; group: EditorGroup }
  | { kind: "canvas"; id: string; canvas: BoardKind };

export default function App() {
  // A standalone agent window has its own layout, even on reload.
  const [chatWindow] = useState(() => window.location.hash === "#agent-chat");
  const viewStorage = chatWindow ? sessionStorage : localStorage;
  const [workspaceId, setWorkspaceId] = useState("");
  const closed = useMemo(() => closedDocuments(workspaceId), [workspaceId]);
  const [initialEventCursor, setInitialEventCursor] = useState(0);
  const jupyterProfiles = useJupyterProfiles(workspaceId);
  const notebooks = useNotebookTabs(
    workspaceId,
    jupyterProfiles.ready ? jupyterProfiles.profiles : undefined,
    updateRenamedListing,
  );
  const [lastEditor, setLastEditor] = useState<EditorGroup>(0);
  const selectedNotebook = notebooks.selected;
  const jupyter = notebooks.workspace(selectedNotebook[lastEditor]);
  const notebookTabs = (jupyter.connection ? notebooks.tabs : []).map(
    ({ key, path, column }) => {
      const editor = notebooks.editors.get(path);
      return {
        id: path,
        key,
        path,
        column,
        name: editor?.document?.name ?? path.split("/").pop() ?? path,
        dirty: !!editor?.dirty,
        busy: !!editor?.busy,
        work: editor?.tabWork,
        status: editor?.tabStatus,
      };
    },
  );
  const [notebookShown, setNotebookShown] = useState(() => sqlColumnValues(() => false));
  const { hosts, refs: hostRefs } = usePaneHosts();
  const { hosts: sqlHosts, refs: sqlHostRefs } = usePaneHosts();
  // Counts are unknown until the server editors and local file drafts have loaded.
  const [sqlCounts, setSqlCounts] = useState(() => sqlColumnValues<number | null>(() => null));
  const latestSqlCounts = useRef(sqlCounts);
  const [closingSqlHeaders, setClosingSqlHeaders] = useState<
    { workspaceId: string; group: EditorGroup; id: string }[]
  >([]);
  const [createQueryRequest, setCreateQueryRequest] =
    useState<SqlWorkspaceProps["createQueryRequest"]>();
  const reportSqlCount = useCallback((column: EditorGroup, count: number) => {
    if (latestSqlCounts.current[column] === count) return;
    const next: typeof sqlCounts = [...latestSqlCounts.current];
    next[column] = count;
    latestSqlCounts.current = next;
    setSqlCounts(next);
  }, []);
  const documentHosts = editorPanes.map(pane => hosts[pane] ?? null);
  const tabHistory = useMemo(() => new Map<Pane, Map<string, number>>(), [workspaceId]);
  const [tabHosts] = useState(() => sqlColumnValues(tabHost));
  const [tabSlots, setTabSlots] = useState(() => sqlColumnValues(() => new Map<string, HTMLElement>()));
  const reportTabIds = useCallback((column: EditorGroup, ids: string[]) => {
    setTabSlots(previous => {
      const current = previous[column];
      if (current.size === ids.length && ids.every(id => current.has(id))) return previous;
      const next: typeof previous = [...previous];
      next[column] = new Map(ids.map(id => [id, current.get(id) ?? tabHost()]));
      return next;
    });
  }, []);
  const remote = useJupyterFileTabs(workspaceId, jupyter.connection);
  const [activeRemote, setActiveRemote] = useState(() => sqlColumnValues<string | null>(() => null));
  const [terminals, setTerminals] = useState<{ id: string; name: string; column: EditorGroup }[]>([]);
  const [selectedTerminal, setSelectedTerminal] = useState(() => sqlColumnValues<string | null>(() => null));
  const nextTerminal = useRef(0);
  function selectTerminal(column: EditorGroup, id: string | null) {
    setSelectedTerminal(previous => {
      if (previous[column] === id) return previous;
      const next = sqlColumnValues(i => id && previous[i] === id
        ? (terminals.find(t => t.column === i && t.id !== id)?.id ?? null)
        : previous[i]);
      next[column] = id;
      return next;
    });
  }
  function activateTerminal(column: EditorGroup, id: string) {
    showEditor(column, false);
    selectTerminal(column, id);
  }
  function closeTerminal(column: EditorGroup, id: string) {
    setTerminals(previous => previous.filter(tab => tab.id !== id));
    if (selectedTerminal[column] === id)
      selectTerminal(column, terminals.filter(tab => tab.column === column && tab.id !== id).at(-1)?.id ?? null);
  }
  function selectRemote(group: EditorGroup, id: string | null) {
    selectTerminal(group, null);
    setActiveRemote((previous) => {
      if (previous[group] === id) return previous;
      return sqlColumnValues(i => {
        if (i === group) return id;
        if (id && previous[i] === id)
          return remote.tabs.find(t => t.id !== id && t.column === i)?.id ?? null;
        return previous[i];
      });
    });
  }
  function remoteActive(group: EditorGroup) {
    return remote.tabs.find(
      (tab) => tab.id === activeRemote[group] && tab.column === group,
    );
  }
  function openRemoteFile(
    file: JupyterFileTarget,
    target: EditorGroup,
    beside = false,
  ) {
    const id = remote.open(file, target);
    showEditor(target, false, beside);
    selectRemote(target, id);
  }
  function moveRemoteFile(id: string, target: EditorGroup) {
    remote.move(id, target);
    showEditor(target, false);
    selectRemote(target, id);
  }
  async function closeRemoteFile(id: string, group: EditorGroup, explicit = false) {
    const file = remote.tabs.find((tab) => tab.id === id);
    if (!(await remote.close(id))) return;
    if (explicit && file && !file.deleted)
      closed.remember({ kind: "remote-file", path: file.path, connectionId: file.connectionId });
    setActiveRemote((previous) => {
      if (previous[group] !== id) return previous;
      const next: typeof previous = [...previous];
      next[group] =
        remote.tabs.find((tab) => tab.id !== id && tab.column === group)?.id ??
        null;
      return next;
    });
  }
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
  const [renameTarget, setRenameTarget] = useState<{
    workspaceId: string;
    connectionId: string;
    path: string;
    lastModified?: string;
    restoreFocus: (path: string) => void;
  }>();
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
            otherDocuments: Array.from(notebooks.editors.values()),
          }
        : undefined,
    [
      jupyter.connection,
      jupyter.document,
      jupyter.cellKeys,
      jupyter.dirty,
      notebookDirectory,
      notebooks.editors,
    ],
  );
  function selectNotebook(group: EditorGroup, show: boolean) {
    selectRemote(group, null);
    setNotebookShown((previous) => {
      if (previous[group] === show) return previous;
      const next: typeof previous = [...previous];
      next[group] = show;
      return next;
    });
  }
  const notebookActive = (group: EditorGroup) =>
    notebookShown[group] && !!selectedNotebook[group];
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<Error>();
  const [workspaceError, setWorkspaceError] = useState<ApiRequestError>();
  const [connections, setConnections] = useState<Connection[]>([]);
  const [connectionId, setConnectionId] = useState("");
  const metadata = useMemo(
    () => createMetadataStore(api, (id, signal) =>
      api(`/api/connections/${encodeURIComponent(id)}/metadata/refresh`, { method: "POST", signal }),
      "on-demand",
    ),
    [workspaceId],
  );
  const notebookSqlSource = useMemo(() => {
    const connection = connections.find(item => item.id === connectionId);
    return connection && { connection, metadata };
  }, [connections, connectionId, metadata]);
  const sourceViews = useMemo(
    () => new Map<string, ExplorerSourceView>(),
    [workspaceId],
  );
  const projectFileView = useMemo<ProjectExplorerView>(
    () => ({ listings: new Map(), selected: "", selectedDirectory: "", scrollTop: 0 }),
    [workspaceId],
  );
  const jupyterListings = useMemo<JupyterDirectoryCache>(
    () => new Map(),
    [workspaceId, jupyter.connection?.id],
  );
  useEffect(() => {
    const updateVisibility = () =>
      metadata.setBackgroundPaused(document.hidden);
    updateVisibility();
    document.addEventListener("visibilitychange", updateVisibility);
    return () => {
      document.removeEventListener("visibilitychange", updateVisibility);
      metadata.dispose();
    };
  }, [metadata]);
  const [explorer, setExplorer] = useState<RailSection | null>("sources");
  const [explorerDrawer, setExplorerDrawer] = useState(false);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [onboarding, setOnboarding] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sharedSettingsAvailable, setSharedSettingsAvailable] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [emptySearchHost, setEmptySearchHost] = useState<HTMLDivElement | null>(null);
  const [launcher, setLauncher] = useState<{
    pane: Pane;
    trigger?: HTMLButtonElement;
    returnFocus?: HTMLElement;
    recent: ClosedDocument[];
  }>();
  function changeSearchOpen(open: boolean) {
    setSearchOpen(open);
    if (!open) setLauncher(undefined);
  }
  const [searchNavigation, setSearchNavigation] = useState<SearchNavigation>();
  const [linkNavigation, setLinkNavigation] = useState<EditorLinkNavigation>();
  useEffect(() => {
    setSearchOpen(false);
    setLauncher(undefined);
    setTerminals([]);
    setSelectedTerminal(sqlColumnValues(() => null));
    nextTerminal.current = 0;
    setSearchNavigation(undefined);
    setNotebookNavigation(undefined);
    setNotebookDirectory(undefined);
    setNotebookShown(sqlColumnValues(() => false));
  }, [workspaceId]);
  const [queryRevision, setQueryRevision] = useState(0);
  const [sourceToOpen, setSourceToOpen] = useState<SqlSourceRequest | null>(
    null,
  );
  const [savedToOpen, setSavedToOpen] = useState<QueryDocument | null>(null);
  const [fileToOpen, setFileToOpen] = useState<ProjectTextFile | null>(null);
  const [fileTargetColumn, setFileTargetColumn] = useState<EditorGroup>();
  const [revealNotebookMount, setRevealNotebookMount] = useState(0);
  const [savedTargetColumn, setSavedTargetColumn] = useState<EditorGroup>();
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
    return fileMover.current(input).then((moved) => {
      closed.changePath(moved.from, moved.path);
      return moved;
    });
  }, [closed]);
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
    return fileDeleter.current(input).then((deleted) => {
      closed.changePath(deleted.path);
      return deleted;
    });
  }, [closed]);
  const [gitEditorState, setGitEditorState] =
    useState<ProjectGitEditorState | null>(null);
  const projectFilesChanged = useCallback(
    () => setFileRevision((value) => value + 1),
    [],
  );
  useEffect(() => {
    window.addEventListener(
      "miracle:project-folders-changed",
      projectFilesChanged,
    );
    return () =>
      window.removeEventListener(
        "miracle:project-folders-changed",
        projectFilesChanged,
      );
  }, [projectFilesChanged]);
  const [narrow, setNarrow] = useState(() => window.innerWidth < 1024);
  const [paneView, setPaneView] = useState<PaneView>({
    mode: "split",
    focusedPane: null,
  });
  const { mode: paneMode, focusedPane } = paneView;
  const visiblePanes = orderedPanes(paneView);
  const lastContentPane = useRef<Pane | null>(null);
  const activePane = focusedPane ?? visiblePanes[0];
  const sqlVisible = sqlColumnValues(i => visiblePanes.includes(editorPanes[i]) &&
    !notebookActive(i) && !remoteActive(i) && !selectedTerminal[i]);
  const activeColumn = indexOfPane(visiblePanes, activePane);
  const searchColumn = launcher ? indexOfPane(visiblePanes, launcher.pane) : activeColumn;
  const emptyEditors = useRef(new Set<EditorPane>());
  if (!isChatPane(activePane)) lastContentPane.current = activePane;
  function showLauncher(pane: Pane, trigger?: HTMLButtonElement, returnFocus?: HTMLElement) {
    if (paneMode === "none" && emptySearchHost) {
      emptySearchHost.querySelector("input")?.focus();
      return;
    }
    setLauncher({
      pane, trigger, returnFocus,
      recent: closed.suggestions(listWorkspaceWindows(), jupyter.connection?.id),
    });
    setSearchOpen(true);
  }
  const launcherShortcut = useEffectEvent((event: Event) => {
    if (!workspaceId || chatWindow || event.defaultPrevented) return;
    if (event instanceof KeyboardEvent) {
      if (event.metaKey === event.ctrlKey || event.altKey || event.shiftKey ||
          event.isComposing || !event.cancelable ||
          (event.code ? event.code !== "KeyT" : event.key.toLowerCase() !== "t")) return;
      if (event.ctrlKey && event.target instanceof Element && event.target.closest(".project-terminal")) return;
    }
    // Tell the desktop menu that this client supports the command, even
    // when an open dialog prevents it from opening another one.
    event.preventDefault();
    event.stopPropagation();
    if (event instanceof KeyboardEvent && event.repeat) return;
    const overlay = document.querySelector(
      '[role="dialog"]:not([data-state="closed"]), [role="alertdialog"], ' +
      '[role="menu"][data-state="open"], [role="listbox"][data-state="open"]',
    );
    if (overlay) {
      if (overlay.matches(".workspace-launcher"))
        overlay.querySelector<HTMLInputElement>('[role="combobox"]')?.focus();
      return;
    }
    const trigger = document.querySelector<HTMLButtonElement>(
      `.pane-host[data-pane="${activePane}"]:not([inert]) .column-create-document`,
    );
    const focus = document.activeElement;
    showLauncher(activePane ?? "sql", trigger ?? undefined,
      focus instanceof HTMLElement && focus !== document.body ? focus : undefined);
  });
  useLayoutEffect(() => {
    window.addEventListener("keydown", launcherShortcut, true);
    window.addEventListener("miracle:open-launcher", launcherShortcut);
    return () => {
      window.removeEventListener("keydown", launcherShortcut, true);
      window.removeEventListener("miracle:open-launcher", launcherShortcut);
    };
  }, []);
  const saveNotebookShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!isNotebookSaveShortcut(event)) return;
    const target = event.target instanceof Element ? event.target : document.activeElement;
    // Notebook content handles its own capture phase, including editor and output keys.
    if (!target || target.closest(".jupyter-notebook, [inert], [hidden]")) return;
    if (document.querySelector('[role="dialog"]:not([data-state="closed"]), [role="alertdialog"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"]')) return;
    const tabPath = target.closest<HTMLElement>("[data-notebook-path]")?.dataset.notebookPath;
    if (tabPath) {
      saveNotebookFromKey(event, () => notebooks.editors.get(tabPath)?.save());
      return;
    }
    if (target.closest('form, input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], .query-tab')) return;
    const owner = target.closest<HTMLElement>(".pane-host")?.dataset.pane ?? focusedPane ?? visiblePanes[0];
    const column = isEditorPane(owner) ? editorIndex(owner) : undefined;
    if (column === undefined || !visiblePanes.includes(editorPanes[column]) || !notebookActive(column)) return;
    const path = selectedNotebook[column];
    if (path) saveNotebookFromKey(event, () => notebooks.editors.get(path)?.save());
  });
  useLayoutEffect(() => {
    window.addEventListener("keydown", saveNotebookShortcut, true);
    return () => window.removeEventListener("keydown", saveNotebookShortcut, true);
  }, []);
  const canvases = useCanvasTabs(workspaceId, paneView, setPaneView, selectCreatedInColumn);
  const sqlExplorer = useRef<SqlExplorerEditor | null>(null);
  const registerSqlExplorer = useCallback((editor: SqlExplorerEditor | null) => {
    sqlExplorer.current = editor;
  }, []);
  const canvasRegistry = useRef<CanvasWorkspace>(null);
  const fileOpenScope = useRef(new AbortController());
  const pendingOpens = useRef<Array<{
    task: Promise<boolean>;
    canvasReplacement?: AbortController;
  } | undefined>>([]);
  const nextOpenRender = useRef(0);
  const [openRender, setOpenRender] = useState(0);
  const waitingForOpenRender = useRef(new Map<number, () => void>());
  useLayoutEffect(() => {
    for (const [id, resolve] of waitingForOpenRender.current) {
      if (id <= openRender) {
        waitingForOpenRender.current.delete(id);
        resolve();
      }
    }
  }, [openRender]);
  function afterOpenRender() {
    return new Promise<void>((resolve) => {
      const id = ++nextOpenRender.current;
      waitingForOpenRender.current.set(id, resolve);
      setOpenRender(id);
    });
  }
  useEffect(() => {
    const scope = new AbortController();
    fileOpenScope.current = scope;
    pendingOpens.current = [];
    setRenameTarget(undefined);
    return () => {
      scope.abort();
      for (const resolve of waitingForOpenRender.current.values()) resolve();
      waitingForOpenRender.current.clear();
    };
  }, [workspaceId, jupyter.connection?.id]);
  const previousFileCounts = useRef(sqlColumnValues(() => 0));
  const countsWorkspace = useRef(workspaceId);
  useEffect(() => {
    if (countsWorkspace.current !== workspaceId) {
      countsWorkspace.current = workspaceId;
      previousFileCounts.current = sqlColumnValues(() => 0);
    }
    for (const column of SQL_COLUMN_IDS) {
      const remainingNotebooks = notebookTabs.filter(
        (tab) => tab.column === column,
      );
      const remainingFiles = remote.tabs.filter((tab) => tab.column === column);
      const groupTerminals = terminals.filter(tab => tab.column === column);
      const count = groupTerminals.length +
        (sqlCounts[column] ?? 0) + remainingNotebooks.length + remainingFiles.length;
      const lostFile = count < previousFileCounts.current[column];
      previousFileCounts.current[column] = count;
      if (
        !lostFile ||
        selectedTerminal[column] ||
        notebookActive(column) ||
        remoteActive(column) ||
        sqlCounts[column]
      )
        continue;
      if (remainingNotebooks.length) {
        notebooks.open(remainingNotebooks[0].id, column, false);
        selectNotebook(column, true);
      } else if (remainingFiles.length) {
        selectRemote(column, remainingFiles[0].id);
      } else if (groupTerminals.length) {
        selectTerminal(column, groupTerminals[0].id);
      }
    }
  });
  useLayoutEffect(() => {
    let next = paneView;
    for (const column of SQL_COLUMN_IDS) {
      const pane = editorPanes[column];
      // An explicitly opened split stays available until its first document arrives.
      if (emptyEditors.current.has(pane)) {
        const filled = !!latestSqlCounts.current[column] || terminals.some(t => t.column === column) ||
          notebookTabs.some(t => t.column === column) || remote.tabs.some(t => t.column === column);
        if (!filled && (visiblePanes.includes(pane) || maximizedEditor.current?.view === paneView)) continue;
        emptyEditors.current.delete(pane);
      }
      // The SQL child reports group memberships in its layout effect. A move
      // can publish new counts in the same commit that changes the pane view.
      if (
        latestSqlCounts.current[column] !== 0 ||
        terminals.some(tab => tab.column === column) ||
        notebookTabs.some((tab) => tab.column === column) ||
        remote.tabs.some((tab) => tab.column === column) ||
        (sourceToOpen && lastEditor === column) ||
        (savedToOpen && (savedTargetColumn ?? lastEditor) === column) ||
        (fileToOpen && (fileTargetColumn ?? lastEditor) === column)
      ) continue;
      next = setPaneVisible(next, editorPanes[column], false);
    }
    if (next !== paneView) setPaneView((current) => current === paneView ? next : current);
  });
  const activeCanvas =
    focusedPane && isCanvasSlot(focusedPane)
      ? focusedPane
      : visiblePanes.find(isCanvasSlot);
  const agents = useAgentTabs(paneView, setPaneView, hideChatSlot, () => {
    lastWithoutChat.current = paneView;
  });
  const { docked } = agents;
  const maximizedEditor = useRef<{ view: PaneView; previous: PaneView } | null>(
    null,
  );
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const dismissQueryError = useCallback((tabId: string) => {
    setToasts((items) => items.some(item => item.queryTabId === tabId)
      ? items.filter(item => item.queryTabId !== tabId)
      : items);
  }, []);
  const notify = useCallback(
    (
      message: string,
      tone: "error" | "success" | "info" = "info",
      context?: ToastItem["context"],
      queryTabId?: string,
    ) => {
      const id = Date.now() + Math.random();
      setToasts((s) => [...s.slice(-3), { id, message, tone, context, queryTabId }]);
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
        const serialized = viewStorage.getItem(`miracle:view:${next}`);
        const saved = serialized ? JSON.parse(serialized) : chatWindow ? {
          paneMode: "chat", focusedPane: "chat", explorer: null,
          agentTabs: { tabs: [{ key: crypto.randomUUID(), slot: "chat", chatId: "" }] },
        } : {};
        const restored = removeEmptyCanvasSlots(
          readPaneView({ ...saved, mode: saved.paneMode }),
          readCanvasTabs(next),
        );
        agents.restore(saved.agentTabs, restored);
        emptyEditors.current = new Set(restored.mode === "grid"
          ? orderedPanes(restored).filter(isEditorPane) : []);
        setPaneView(restored);
        setLastEditor(isEditorPane(restored.focusedPane) ? editorIndex(restored.focusedPane) :
          SQL_COLUMN_IDS.includes(saved.lastEditor) ? saved.lastEditor : 0);
        const prior = isPaneMode(saved.beforeChat?.mode) ? readPaneView(saved.beforeChat) : null;
        lastWithoutChat.current = prior && !orderedPanes(prior).some(isChatPane) ? prior : null;
        setExplorer(
          saved.explorer === null ||
            ["sources", "queries", "history", "agents"].includes(saved.explorer)
            ? saved.explorer
            : "sources",
        );
      } catch {
        agents.restore(null, { mode: "split", focusedPane: null });
        setPaneView({ mode: "split", focusedPane: null });
        setExplorer("sources");
      }
    }
    if (next !== workspaceId) {
      setActiveRemote(sqlColumnValues(() => null));
      setTabSlots(sqlColumnValues(() => new Map()));
      latestSqlCounts.current = sqlColumnValues(() => null);
      setSqlCounts(latestSqlCounts.current);
      setCreateQueryRequest(undefined);
    }
    setWorkspaceId(next);
  }
  useEffect(() => {
    if (workspaceId)
      viewStorage.setItem(
        `miracle:view:${workspaceId}`,
        JSON.stringify({
          paneMode,
          focusedPane,
          explorer,
          reversed: paneView.reversed,
          columns: paneView.columns,
          tabGroups: paneView.tabGroups,
          lastEditor,
          agentTabs: agents.layout,
          beforeChat: docked ? lastWithoutChat.current : undefined,
        }),
      );
  }, [
    workspaceId,
    paneMode,
    focusedPane,
    paneView.reversed,
    paneView.columns,
    paneView.tabGroups,
    lastEditor,
    docked,
    agents.layout,
    viewStorage,
    explorer,
  ]);
  async function loadWorkspace() {
    setLoading(true);
    setLoadError(undefined);
    try {
      const session = await openLocalSession();
      setOnboarding(!chatWindow && !!session.onboardingPending);
      setSharedSettingsAvailable(!!session.sharedSettings);
      setInitialEventCursor(session.eventCursor);
      acceptWorkspace(workspaceStorageId(session));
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
  function connectionChanged(id?: string) {
    if (id) {
      metadata.invalidate(id);
      sourceViews.delete(id);
    }
    void loadConnections();
  }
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
  function presetEditorGroup(): EditorGroup {
    const hasFile = (column: EditorGroup) =>
      (latestSqlCounts.current[column] ?? 0) > 0 ||
      terminals.some(tab => tab.column === column) ||
      notebookTabs.some((tab) => tab.column === column) ||
      remote.tabs.some((tab) => tab.column === column);
    return SQL_COLUMN_IDS.find(hasFile) ?? 0;
  }
  function changePaneMode(mode: PaneMode) {
    canvases.preset(mode, false, editorPanes[presetEditorGroup()]);
  }
  function toggleEditorMaximized(index: EditorGroup = 0) {
    const target = editorPanes[index];
    if (visiblePanes.length > 1 && visiblePanes.includes(target)) {
      const view = selectPaneMode(paneView, target);
      maximizedEditor.current = { view, previous: paneView };
      setPaneView(view);
    } else if (
      maximizedEditor.current?.view === paneView &&
      paneMode === target
    ) {
      setPaneView(
        removeEmptyCanvasSlots(
          maximizedEditor.current.previous,
          canvases.layout,
        ),
      );
      maximizedEditor.current = null;
    }
  }
  function setPaneVisibility(pane: Pane, visible?: boolean) {
    setPaneView((view) => setPaneVisible(view, pane, visible));
  }
  function focusPane(pane: Pane) {
    if (isEditorPane(pane)) setLastEditor(editorIndex(pane));
    setPaneView((view) =>
      view.focusedPane !== pane && orderedPanes(view).includes(pane)
        ? { ...view, focusedPane: pane }
        : view,
    );
  }
  const paneInputs = useRef(new Map<Pane, WeakRef<HTMLElement>>());
  function cyclePane(step: -1 | 1) {
    const current = document.activeElement;
    if (current instanceof HTMLElement &&
        current.closest(`.pane-host[data-pane="${activePane}"] .column-body`) &&
        current.matches('input, textarea, [contenteditable="true"], .native-edit-context')) {
      paneInputs.current.set(activePane, new WeakRef(current));
    } else {
      paneInputs.current.delete(activePane);
    }
    const target = visiblePanes[(activeColumn + step + visiblePanes.length) % visiblePanes.length];
    focusPane(target);
    focusPaneContent(target, paneInputs.current.get(target)?.deref());
  }
  function showEditor(group: EditorGroup, notebook: boolean, beside = false, placement?: DropPlacement) {
    setExplorerDrawer(false);
    selectNotebook(group, notebook);
    setLastEditor(group);
    const pane = editorPanes[group];
    setPaneView((view) => {
      if (placement) return placePaneTab(view, pane, placement.pane, placement.edge);
      const current = orderedPanes(view);
      const owner = current.find(p => panesInTabGroup(view, p).includes(pane));
      const anchor = view.focusedPane ?? current[0];
      const neighbor = anchor && neighborPane(view, anchor);
      const next = beside && !owner && anchor
        ? placePaneTab(view, pane, neighbor ?? anchor, neighbor ? undefined : "right")
        : setPaneVisible(view, pane, true);
      return orderedPanes(next).includes(pane) ? { ...next, focusedPane: pane } : view;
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
    setRevealNotebookMount((sequence) => sequence + 1);
    setExplorer("queries");
    setExplorerDrawer(narrow);
  }
  function openNotebook(path: string, group: EditorGroup, beside: boolean) {
    const target = notebooks.open(path, group, beside);
    showEditor(target, true, beside);
  }
  async function createNotebook(directory: string) {
    try {
      const model = await notebooks.create(directory);
      if (model) {
        const column = activeColumn;
        const group = editorGroupForColumn(visiblePanes[column], lastEditor);
        notebooks.open(model.path, group, true, model);
        showFileInColumn(column, { kind: "notebook", id: model.path, group });
      }
    } catch (error) {
      notify((error as Error).message, "error");
    }
  }
  function activateNotebook(id: string, group: EditorGroup) {
    notebooks.open(id, group, false);
    showEditor(group, true);
  }
  function moveNotebook(id: string, group: EditorGroup) {
    notebooks.open(id, group, true);
    showEditor(group, true);
  }
  async function closeNotebook(id: string) {
    const connectionId = jupyter.connection?.id;
    if (await notebooks.close(id) && connectionId)
      closed.remember({ kind: "notebook", connectionId, path: id });
  }
  function showNotebookRename(
    path: string,
    lastModified: string | undefined,
    restoreFocus: (path: string) => void,
  ) {
    if (!jupyter.connection) return;
    setRenameTarget({
      workspaceId,
      connectionId: jupyter.connection.id,
      path,
      lastModified,
      restoreFocus,
    });
  }
  function updateRenamedListing(connectionId: string, change: JupyterNotebookRename): void {
    if (connectionId !== jupyter.connection?.id) return;
    const { path, name, previousPath } = change;
    applyJupyterDirectoryRename(jupyterListings, change);
    setNotebookDirectory((current) => {
      if (current?.connectionId !== connectionId || !current.entries.some((entry) => entry.path === previousPath))
        return current;
      const entries = current.entries.map((entry) =>
        entry.path === previousPath ? { path, name } : entry,
      );
      return { ...current, entries };
    });
  }
  function applyDirectoryRename(connectionId: string, change: JupyterDirectoryRename) {
    if (connectionId !== jupyter.connection?.id || change.path === change.previousPath) return;
    applyJupyterDirectoryRename(jupyterListings, change);
    notebooks.applyDirectoryRename(connectionId, change);
    remote.applyDirectoryRename(connectionId, change);
    closed.changePath(change.previousPath, change.path, connectionId);
    const remap = (path: string) => path.startsWith(change.previousPath + "/")
      ? change.path + path.slice(change.previousPath.length)
      : path;
    setNotebookDirectory((current) => current?.connectionId === connectionId
      ? { ...current, entries: current.entries.map(entry => ({ ...entry, path: remap(entry.path) })) }
      : current);
    setRenameTarget(current => current?.connectionId === connectionId
      ? { ...current, path: remap(current.path) }
      : current);
  }
  async function showAgentPanel(panel: AgentPanel, signal: AbortSignal) {
    signal.throwIfAborted();
    switch (panel) {
      case "search":
        setSearchOpen(true);
        break;
      case "connections":
        setConnectionsOpen(true);
        break;
      case "settings":
        setSettingsOpen(true);
        break;
      case "help":
        setHelpOpen(true);
        break;
      default:
        setExplorer(panel);
        setExplorerDrawer(narrow);
    }
    await afterOpenRender();
    signal.throwIfAborted();
  }
  const gridRef = useRef<WorkspaceGridHandle>(null);
  const windowHistory = useMemo<WindowSnapshot[]>(() => [], [workspaceId]);
  const windowControls: WindowControls = {
    history: windowHistory,
    view: paneView,
    floatingKey: agents.floating?.key,
    grid: () => gridRef.current,
    async preflight(item, target, signal) {
      if ((item.kind !== "board" && item.kind !== "presentation") ||
          (!target.nodeId && !target.edgeId && !target.slideId)) return;
      const id = "documentId" in item ? item.documentId : item.id;
      // Use the live document first. It can contain unsaved changes.
      const doc = canvasRegistry.current?.getCanvas(item.kind, id)?.currentDocument?.() ??
        (await api<Board>("/api/boards/" + encodeURIComponent(id), {signal})).document;
      const node = target.nodeId && doc.nodes.find(n => n.id === target.nodeId);
      const edge = target.edgeId && doc.edges.find(e => e.id === target.edgeId);
      if ((doc.kind ?? "board") !== item.kind ||
          (target.nodeId && !node) || (target.edgeId && !edge) ||
          (target.slideId && (!doc.slides?.some(slide => slide.id === target.slideId) ||
            (node && node.slideId !== target.slideId) || (edge && edge.slideId !== target.slideId))))
        throw new Error("Выбранный объект больше не доступен на этой доске или слайде.");
    },
    async apply({ view, placements }, signal, restore) {
      signal.throwIfAborted();
      const available = listWorkspaceWindows();
      const canvas: {id:string; slot:CanvasSlot}[] = [];
      const chats: {key:string; slot:ChatPane | null}[] = [];
      for (const {windowId, pane} of placements) {
        if (isChatPane(pane)) {
          const tab = agents.tabs.find(t => "chat:" + t.key === windowId);
          if (!tab) throw new Error("Вкладка чата уже закрыта.");
          chats.push({key: tab.key, slot: restore?.floatingKey === tab.key ? null : pane});
          continue;
        }
        const item = requireWindow(available, windowId);
        const id = item.documentId;
        if (isCanvasSlot(pane)) {
          canvas.push({id, slot:pane});
          continue;
        }
        const group = editorIndex(pane);
        if (item.kind === "terminal") {
          setTerminals(prev => prev.map(t => t.id === id ? {...t, column:group} : t));
          selectTerminal(group, id);
        } else if (item.kind === "remote-file") {
          const tab = remote.tabs.find(t => "remote:" + t.windowKey === windowId);
          if (!tab) throw new Error("Файл уже закрыт.");
          remote.move(tab.id, group);
          selectRemote(group, tab.id);
        } else {
          const notebook = item.kind === "notebook";
          if (notebook) notebooks.open(id, group, true);
          else if (!sqlExplorer.current?.place(id, group))
            throw new Error("Вкладка редактора уже закрыта.");
          selectNotebook(group, notebook);
        }
      }
      canvases.placeTabs(canvas);
      if (chats.length) agents.placeTabs(chats);
      // The floating chat must not cover the documents a user has asked to compare.
      if (!restore && agents.launcher && !chats.some(t => t.key === agents.launcher?.key))
        agents.handles.current.get(agents.launcher.key)?.collapse();
      if (restore) {
        for (const p of orderedPanes(view))
          if (isEditorPane(p) && !restore.windows.some(w => w.visible && w.pane === p))
            emptyEditors.current.add(p);
      }
      setPaneView(view);
      await afterOpenRender();
      signal.throwIfAborted();
      if (restore) {
        const chat = restore.windows.find(w => w.visible && w.kind === "chat" && !w.column);
        if (chat) agents.handles.current.get(chat.windowId.slice(5))?.open();
        if (view.focusedPane && !chat?.focused) focusPaneContent(view.focusedPane);
        await afterOpenRender();
      }
    },
    async close(item, signal) {
      const id = item.documentId;
      const group = isEditorPane(item.pane) ? editorIndex(item.pane) : 0;
      const blocked = () => new Error("Вкладка занята или содержит несохранённые данные. Завершите работу с ней перед закрытием.");
      signal.throwIfAborted();
      switch (item.kind) {
        case "board":
        case "presentation": {
          const handle = canvasRegistry.current?.getCanvas(item.kind, id);
          if (handle && handle.tabSaveState?.() !== "clean") throw blocked();
          canvases.close(id);
          closed.remember({kind:item.kind, id, name:item.name});
          break;
        }
        case "terminal":
          // Closing a terminal also ends its process, which is not a layout change.
          throw new Error("Закройте терминал вручную. Это может остановить работающий процесс.");
        case "notebook": {
          const tab = notebookTabs.find(t => t.id === id);
          if (!tab || tab.dirty || tab.busy || tab.work) throw blocked();
          await closeNotebook(id);
          break;
        }
        case "remote-file": {
          const tab = remote.tabs.find(t => "remote:" + t.windowKey === item.windowId);
          if (!tab || tab.dirty || tab.work) throw blocked();
          await closeRemoteFile(tab.id, group, true);
          break;
        }
        case "chat": {
          const tab = agents.tabs.find(t => "chat:" + t.key === item.windowId);
          if (!tab || agents.handles.current.get(tab.key)?.hasDraft() ||
              agents.catalog.activeTurns.some(turn => turn.chatId === tab.chatId)) throw blocked();
          if (tab.slot) agents.remove(tab);
          else agents.handles.current.get(tab.key)?.collapse();
          break;
        }
        default:
          if (!await sqlExplorer.current?.close(id, group, undefined, signal, true)) throw blocked();
          if (item.queryId && item.path) closed.remember({kind:"query", id:item.queryId, path:item.path});
          else if (item.path) closed.remember({kind:"file", path:item.path});
      }
      await afterOpenRender();
    },
  };
  function listWorkspaceWindows(): AgentWindow[] {
    const sizes = gridRef.current?.sizes() ?? {};
    const windows: AgentWindow[] = [];
    const chatting = document.activeElement?.closest(".agent-panel");
    const add = (data: Omit<AgentWindow, "visible" | "focused" | "column">, selected: boolean) => {
      const index = visiblePanes.findIndex((pane) => panesInTabGroup(paneView, pane).includes(data.pane));
      const visible = selected && visiblePanes.includes(data.pane);
      windows.push({ ...data, name: data.name.slice(0, 512), visible,
        focused: visible && !chatting && data.pane === (focusedPane ?? visiblePanes[0]),
        column: windowNumbers[index], ...windowPosition(paneView, data.pane, sizes) });
    };
    const editors = sqlExplorer.current;
    const active = sqlColumnValues(i => editors?.active(i));
    for (const tab of editors?.windows() ?? [])
      add({ windowId: "editor:" + tab.id, documentId: tab.id, name: tab.name, kind: tab.kind,
        pane: editorPanes[tab.column], path: tab.path, queryId: tab.queryId, deleted: tab.deleted,
        selectedLine: tab.selectedLine }, !selectedTerminal[tab.column] && !remoteActive(tab.column) && !notebookActive(tab.column) && active[tab.column] === tab.id);
    for (const tab of terminals)
      add(
        {
          windowId: "terminal:" + tab.id,
          documentId: tab.id,
          name: tab.name,
          kind: "terminal",
          pane: editorPanes[tab.column],
        },
        selectedTerminal[tab.column] === tab.id,
      );
    for (const tab of canvases.layout.tabs)
      add({ windowId: "canvas:" + tab.id, documentId: tab.id, name: tab.name, kind: tab.kind,
        pane: tab.slot }, canvases.layout.selected[tab.slot] === tab.id);
    for (const tab of notebookTabs)
      add({ windowId: "notebook:" + tab.key, documentId: tab.path, path: tab.path, name: tab.name,
        kind: "notebook", pane: editorPanes[tab.column], connectionId: jupyter.connection?.id },
        notebookActive(tab.column) && selectedNotebook[tab.column] === tab.path);
    for (const tab of remote.tabs)
      add({ windowId: "remote:" + tab.windowKey, documentId: tab.path, path: tab.path,
        name: tab.path.split("/").pop() ?? tab.path, kind: "remote-file",
        pane: editorPanes[tab.column], connectionId: tab.connectionId, deleted: tab.deleted }, remoteActive(tab.column)?.id === tab.id);
    for (const tab of agents.tabs) {
      const windowId = "chat:" + tab.key;
      const column = visiblePanes.findIndex(p => tab.slot && panesInTabGroup(paneView, p).includes(tab.slot));
      const visible = agents.visible(tab);
      if (!tab.slot && !visible) continue;
      windows.push({
        windowId, documentId: tab.chatId || tab.key, name: agents.title(tab).slice(0, 512),
        kind: "chat", pane: tab.slot ?? "chat", visible,
        focused: visible && (chatting ? chatting.getAttribute("data-agent-window") === windowId
          : !!tab.slot && tab.slot === activePane),
        column: windowNumbers[column],
        ...(tab.slot && column >= 0 ? windowPosition(paneView, tab.slot, sizes) : {}),
      });
    }
    return windows;
  }

  async function resolveDocument(link: AgentObjectLink, signal: AbortSignal): Promise<WorkspaceFileTarget> {
    switch (link.kind) {
      case "file": {
        const path = encodeURIComponent(link.path);
        const mapped = isSqlProjectFile(link.path)
          ? await api<{ document: ProjectDocumentRef | null }>(`/api/project/document?path=${path}`, { signal })
          : undefined;
        return mapped?.document?.kind === "query" ? { queryId: mapped.document.id }
          : { file: await api<ProjectTextFile>(`/api/project/file?path=${path}`, { signal }) };
      }
      case "query": return { queryId: link.id };
      case "board":
      case "presentation": return { canvas: link.kind, id: link.id };
      case "notebook": return { notebook: link.path, connectionId: link.connectionId };
      case "remote-file": return { remote: link };
    }
  }

  async function openAgentDocument(link: AgentObjectLink, signal: AbortSignal) {
    const target = await resolveDocument(link, signal);
    const chatPane = agents.currentPane;
    const pane = isChatPane(focusedPane) ? visiblePanes.find(p => !isChatPane(p)) : focusedPane;
    const column = indexOfPane(visiblePanes, pane);
    let openError: unknown;
    if (!(await openWorkspaceFile(target, true, signal, { column, onError: (error) => { openError = error; } }))) {
      signal.throwIfAborted();
      throw openError ?? new Error("Не удалось открыть документ по ссылке.");
    }
    if (chatPane && visiblePanes.every(isChatPane)) {
      setPaneView((view) => {
        const pane = orderedPanes(view).find(p => !isChatPane(p));
        return pane ? openBeside(view, chatPane, pane) : view;
      });
    }
    // The bridge looks up the committed tab, including the new editor or notebook UUID.
    await afterOpenRender();
  }

  function revealLinkedEditor(windowId: string, line: number | undefined, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      const requestId = crypto.randomUUID();
      const clear = () => {
        signal.removeEventListener("abort", abort);
        setLinkNavigation((pending) => pending?.requestId === requestId ? undefined : pending);
      };
      const abort = () => { clear(); reject(signal.reason); };
      signal.addEventListener("abort", abort, { once: true });
      setLinkNavigation({ windowId, line, requestId, signal, complete: (_, found) => {
        clear();
        if (found) resolve();
        else reject(new Error("Эта строка недоступна в открытом документе."));
      } });
    });
  }

  async function revealAgentWindow(item: AgentWindow, target: WindowRevealTarget, signal: AbortSignal, fromLink = false, keepLayout = false) {
    const { pane, kind, documentId } = item;
    if (kind === "chat") {
      const tab = agents.tabs.find(t => "chat:" + t.key === item.windowId);
      if (!tab) throw new Error("Вкладка чата уже закрыта.");
      if (tab.slot && !keepLayout) agents.open({ key: tab.key });
      else agents.handles.current.get(tab.key)?.open();
      await afterOpenRender();
      return visibleAgentTarget(item.windowId, "", signal);
    }
    const group = isEditorPane(pane) ? editorIndex(pane) : 0;
    const overlay = agents.launcher;
    const chatPane = agents.currentPane;
    const showOverlay = !chatPane && overlay && agents.handles.current.get(overlay.key)?.isOpen();
    if (!keepLayout && showOverlay) agents.open({ key: overlay.key });
    if (kind === "board" || kind === "presentation") {
      const tab = canvases.layout.tabs.find(
        (tab) => tab.id === documentId && tab.kind === kind,
      );
      if (!tab) throw new Error("Вкладка уже закрыта.");
      canvases.openDocument(tab, kind, tab.slot);
    } else if (kind === "terminal") {
      if (!terminals.some((t) => t.id === documentId && t.column === group))
        throw new Error("Вкладка уже закрыта.");
      activateTerminal(group, documentId);
    } else if (kind === "notebook") {
      activateNotebook(documentId, group);
    } else if (kind === "remote-file") {
      const tab = remote.tabs.find(
        (entry) => item.windowId === "remote:" + entry.windowKey,
      );
      if (!tab) throw new Error("Вкладка уже закрыта.");
      showEditor(group, false);
      selectRemote(group, tab.id);
    } else {
      if (!sqlExplorer.current?.select(documentId, group, !fromLink && !target.line))
        throw new Error("Вкладка уже закрыта.");
      showEditor(group, false);
    }
    if (!keepLayout && (chatPane || showOverlay)) {
      // Keep the text and Next button alongside the object, also when starting from a floating chat.
      setPaneView((view) => {
        const pair = chatPane
          ? openBeside(paneView, chatPane, pane)
          : openBeside(view, pane, overlay?.slot ?? "chat");
        return { ...pair, focusedPane: pane };
      });
    }
    let child = "";
    if ((kind === "board" || kind === "presentation") && (target.nodeId || target.edgeId || target.slideId)) {
      const registry = canvasRegistry.current;
      await registry?.waitForCanvas(kind, documentId, signal);
      const handle = registry?.getCanvas(kind, documentId);
      if (!handle?.openSearchResult) throw new Error("Холст ещё недоступен.");
      await handle.openSearchResult({ kind, id: documentId, revision: 0, nodeId: target.nodeId,
        edgeId: target.edgeId, slideId: target.slideId }, { signal, exact: true });
      if (target.nodeId) child = ' .react-flow__node[data-id="' + CSS.escape(target.nodeId) + '"]';
      else if (target.edgeId) child = ' .react-flow__edge[data-id="' + CSS.escape(target.edgeId) + '"]';
      else child = ' [data-slide-id="' + CSS.escape(target.slideId!) + '"]';
    } else if (kind === "notebook" && (fromLink || target.cellId)) {
      const notebook = await visibleAgentTarget(item.windowId, " .jupyter-notebook", signal);
      signal.throwIfAborted();
      if (target.cellId) {
        child = ' .jupyter-cell[data-cell-id="' + CSS.escape(target.cellId) + '"]';
        const cell = notebook.querySelector<HTMLElement>(child);
        if (!cell) throw new Error("Эта ячейка больше не доступна в ноутбуке.");
        cell.focus({ preventScroll: true });
        child += '[data-selected="true"]';
      } else {
        notebook.querySelector<HTMLElement>('[data-selected="true"]')?.focus({ preventScroll: true });
      }
    } else if (kind === "board" || kind === "presentation") {
      await canvasRegistry.current?.waitForCanvas(kind, documentId, signal);
      child = " .board-workspace";
    }
    const element = await visibleAgentTarget(item.windowId, child, signal);
    signal.throwIfAborted();
    if (child === " .board-workspace" && element instanceof HTMLElement)
      element.focus({ preventScroll: true });
    if (target.cellId) element.scrollIntoView({ block: "nearest" });
    if ((fromLink || target.line) && (kind === "file" || kind === "sql" || kind === "markdown" || kind === "remote-file"))
      await revealLinkedEditor(item.windowId, target.line, signal);
    else if (!child) focusPaneContent(pane);
    await afterOpenRender();
    return element;
  }
  function fileWikiLinks(location: WikiLocation, column: EditorGroup): MarkdownFileLinks {
    return {
      location,
      open: target => void openWikiLink(
        location, target, indexOfPane(visiblePanes, editorPanes[column]),
      ),
    };
  }
  async function openWikiLink(location: WikiLocation, target: string, column: EditorGroup) {
    const signal = fileOpenScope.current.signal;
    try {
      const { scope, path } = await resolveWikiFile(location, target, signal);
      signal.throwIfAborted();
      let destination: WorkspaceFileTarget;
      if (scope === "jupyter") {
        const { connectionId } = location;
        if (!connectionId || connectionId !== jupyter.connection?.id)
          throw new Error("Для перехода по ссылке подключитесь к Jupyter.");
        destination = /\.ipynb$/i.test(path) ? { notebook: path, connectionId }
          : { remote: { connectionId, path } };
      } else if (projectDocumentFileKind(path)) {
        const { document } = await api<{ document: ProjectDocumentRef | null }>(
          "/api/project/document/open", { method: "POST", body: JSON.stringify({ path }), signal },
        );
        if (!document || document.kind === "query") throw new Error("Не удалось открыть документ по ссылке.");
        destination = { canvas: document.kind, id: document.id };
      } else {
        destination = await resolveDocument({ kind: "file", path }, signal);
      }
      signal.throwIfAborted();
      // Keep the source tab, including any unsaved edits or live kernel.
      await openWorkspaceFile(destination, true, signal, { column });
    } catch (error) {
      if (!signal.aborted) notify(error instanceof Error ? error.message : "Не удалось открыть ссылку.", "error");
    }
  }
  function notebookContent(path: string, key: string, column: EditorGroup, active: boolean) {
    const workspace = notebooks.workspace(path);
    if (!workspace.document)
      return workspace.error ? (
        <div className="jupyter-notice" role="alert">
          {workspace.error}{" "}
          <button
            type="button"
            className="button small"
            onClick={() => void workspace.openNotebook(path)}
          >
            Повторить
          </button>
        </div>
      ) : (
        <Spinner />
      );
    return (
      <NotebookPane
        documentKey={key}
        sqlSource={notebookSqlSource}
        workspace={workspace}
        active
        visible={active}
        focusOnOpen={active && focusedPane === editorPanes[column]}
        onRename={(trigger) => showNotebookRename(path, workspace.document?.last_modified, () => trigger.focus())}
        onOpenNotebook={(path, append) => { void openWorkspaceFile({ notebook: path }, append); }}
        onOpenWiki={workspace.connection
          ? fileWikiLinks({ path, connectionId: workspace.connection.id }, column).open
          : undefined}
        searchNavigation={
          active && notebookNavigation?.target.path === path
            ? notebookNavigation
            : undefined
        }
        onSearchHandled={(requestId, missing) => {
          setNotebookNavigation((current) =>
            current?.requestId === requestId ? undefined : current,
          );
          if (missing)
            notify("Совпадение в ноутбуке изменилось. Повторите поиск.");
        }}
      />
    );
  }
  function swapColumns() {
    setPaneView(swapPaneColumns);
  }
  function splitPane(pane: Pane, edge: "right" | "bottom") {
    if (!canSplitPane(paneView, pane, edge)) return;
    const index = editorGroupForColumn(pane, lastEditor, edge);
    const editor = editorPanes[index];
    emptyEditors.current.add(editor);
    setLastEditor(index);
    setPaneView(placePaneTab(paneView, editor, pane, edge));
  }
  function showGrid(count: 3 | 4) {
    const next = gridPreset(paneView, count);
    for (const pane of orderedPanes(next))
      if (isEditorPane(pane) && !visiblePanes.includes(pane)) emptyEditors.current.add(pane);
    setPaneView(next);
    if (isEditorPane(next.focusedPane)) setLastEditor(editorIndex(next.focusedPane));
    setExplorerDrawer(false);
  }
  function hideChatSlot(slot: ChatPane) {
    const otherChat = visiblePanes.some(p =>
      panesInTabGroup(paneView, p).some(t => isChatPane(t) && t !== slot));
    const anchor = visiblePanes.find(pane => !isChatPane(pane));
    const prior = lastWithoutChat.current;
    if (paneMode !== "grid" && !otherChat && !paneView.tabGroups?.some(group => group.includes(slot))
      && prior && anchor && orderedPanes(prior).includes(anchor)) {
      const original = orderedPanes(prior);
      const reverse = original.length === 2 &&
        original.indexOf(anchor) !== visiblePanes.indexOf(anchor);
      setPaneView(removeEmptyCanvasSlots({
        ...prior, reversed: reverse ? !prior.reversed : prior.reversed,
        focusedPane: anchor,
      }, canvases.layout));
    } else setPaneVisibility(slot, false);
    if (!otherChat) lastWithoutChat.current = null;
  }
  function hideColumn(pane: Pane) {
    if (isChatPane(pane)) hideChatSlot(pane);
    else setPaneVisibility(pane, false);
  }
  function openHistory(chatId?: string) {
    if (chatId) {
      agents.open({ chatId });
      setExplorerDrawer(false);
    } else {
      setExplorer("agents");
      setExplorerDrawer(true);
      requestAnimationFrame(() => document.querySelector<HTMLInputElement>(".chat-history-panel input")?.focus());
    }
  }
  function newChatWindow() {
    const popup = window.open("", "_blank", "popup,width=760,height=860");
    if (!popup) {
      notify("Браузер заблокировал новое окно чата. Разрешите всплывающие окна для Miracle.", "error");
      return;
    }
    popup.opener = null;
    // A popup opened from another chat inherits a copy of its session storage.
    popup.sessionStorage.removeItem(`miracle:view:${workspaceId}`);
    const url = new URL(window.location.href);
    url.hash = "agent-chat";
    popup.location.replace(url.href);
  }
  type DropPlacement = { pane: Pane; edge?: PaneEdge };
  async function openManagedDocument(
    doc: ProjectDocumentRef,
    target: EditorGroup,
    explicit: boolean,
    signal: AbortSignal,
    placement?: DropPlacement,
  ) {
    if (doc.kind !== "query") {
      await canvases.open(doc.kind, doc.id, signal, placement);
      setExplorerDrawer(false);
      return;
    }
    const query = await api<QueryDocument>(
      `/api/queries/${encodeURIComponent(doc.id)}`,
      { signal },
    );
    signal.throwIfAborted();
    setSavedTargetColumn(explicit ? target : undefined);
    setSavedToOpen(query);
    showEditor(target, false, explicit, placement);
  }

  function editorGroupForColumn(
    pane: Pane | undefined,
    fallback: EditorGroup,
    edge?: PaneEdge,
  ): EditorGroup {
    const editor = pane && panesInTabGroup(paneView, pane).find(isEditorPane);
    if (!edge && editor) return editorIndex(editor);
    const taken = visiblePanes.flatMap(p => panesInTabGroup(paneView, p));
    if (!taken.includes(editorPanes[fallback])) return fallback;
    return SQL_COLUMN_IDS.find(i => !taken.includes(editorPanes[i])) ?? fallback;
  }
  function besideEditor() {
    return editorGroupForColumn(neighborPane(paneView, activePane), lastEditor);
  }
  function selectedFile(pane?: Pane): OpenTab | undefined {
    if (!pane) return;
    if (isCanvasSlot(pane)) {
      const tab = canvases.layout.tabs.find(
        (item) => item.id === canvases.layout.selected[pane],
      );
      if (tab) return { kind: "canvas", id: tab.id, canvas: tab.kind };
    }
    if (!isEditorPane(pane)) return;
    const group = editorIndex(pane);
    if (selectedTerminal[group]) return;
    const remoteTab = remoteActive(group);
    if (remoteTab) return { kind: "remote", id: remoteTab.id, group };
    const notebook = selectedNotebook[group];
    if (notebookActive(group) && notebook)
      return { kind: "notebook", id: notebook, group };
    const sql = sqlExplorer.current?.active(group);
    if (sql) return { kind: "sql", id: sql, group };
  }
  function activeExplorerFile() {
    const tab = selectedFile(lastContentPane.current ?? activePane);
    if (!tab) return;
    if (tab.kind === "canvas") return { documentId: tab.id };
    if (tab.kind === "notebook") return { path: tab.id, remote: true };
    if (tab.kind === "remote") {
      const file = remoteActive(tab.group);
      if (file && !file.deleted) return { path: file.path, remote: true };
      return;
    }
    const file = sqlExplorer.current?.windows().find(item => item.id === tab.id);
    if (file?.deleted) return;
    if (file?.path) return { path: file.path };
    if (file?.queryId) return { documentId: file.queryId };
  }
  function showFileInColumn(
    column: EditorGroup,
    tab: Exclude<OpenTab, { kind: "canvas" }>,
  ) {
    setLastEditor(tab.group);
    selectNotebook(tab.group, tab.kind === "notebook");
    if (tab.kind === "remote") selectRemote(tab.group, tab.id);
    setPaneView((current) => {
      const panes = orderedPanes(current);
      const anchor = panes[column] ?? panes[0];
      const editor = editorPanes[tab.group];
      return anchor
        ? placePaneTab(current, editor, anchor)
        : { mode: editor, focusedPane: editor };
    });
  }
  async function openColumnFile(
    column: EditorGroup,
    target: WorkspaceFileTarget,
    append: boolean,
    signal: AbortSignal,
  ): Promise<boolean> {
    signal.throwIfAborted();
    const workspaceSignal = fileOpenScope.current.signal;
    const pane = visiblePanes[column] ?? visiblePanes[0];
    const previous = append ? undefined : selectedFile(pane);
    const group = editorGroupForColumn(pane, lastEditor);
    let next: OpenTab;
    if ("canvas" in target) {
      const outgoing =
        previous?.kind === "canvas" && previous.id !== target.id ? previous : undefined;
      const sql = previous?.kind === "sql" ? { ...previous, workspaceId } : undefined;
      try {
        await canvases.openInColumn(
          target.canvas, target.id, column, signal,
          async (kind, id, pendingSignal) => {
            const registry = canvasRegistry.current;
            if (!registry) throw new Error("Рабочая область ещё загружается.");
            await registry.waitForCanvas(kind, id, pendingSignal);
            if (outgoing) return registry.flushDocument(outgoing.canvas, outgoing.id);
          },
          outgoing?.id,
          sql && (() => setClosingSqlHeaders((current) => [...current, sql])),
        );
        if (sql) {
          workspaceSignal.throwIfAborted();
          setExplorerDrawer(false);
          await sqlExplorer.current?.close(sql.id, sql.group, undefined, workspaceSignal);
          return true;
        }
      } finally {
        if (sql) setClosingSqlHeaders((current) => current.filter((entry) => entry !== sql));
      }
      next = { kind: "canvas", id: target.id, canvas: target.canvas };
    } else {
      if ("notebook" in target) {
        if (target.connectionId && target.connectionId !== jupyter.connection?.id)
          throw new Error("Подключение Jupyter изменилось. Повторите переход по ссылке.");
        if (!(await notebooks.openFromExplorer(target.notebook, group, signal)))
          return false;
        next = { kind: "notebook", id: target.notebook, group };
      } else if ("remote" in target) {
        const id = await remote.openFromExplorer(target.remote, group, signal);
        if (!id) return false;
        next = { kind: "remote", id, group };
      } else {
        const replaceId = previous?.kind === "sql" && previous.group === group
          ? previous.id
          : undefined;
        const id = await sqlExplorer.current?.open(target, group, signal, replaceId);
        if (!id) return false;
        next = { kind: "sql", id, group };
      }
      workspaceSignal.throwIfAborted();
      showFileInColumn(column, next);
    }
    setExplorerDrawer(false);
    if (!previous || (previous.kind === next.kind && previous.id === next.id))
      return true;
    if (previous.kind === "canvas" && next.kind === "canvas") return true;
    if (previous.kind === "sql" && next.kind === "sql" && previous.group === next.group)
      return true;
    workspaceSignal.throwIfAborted();
    switch (previous.kind) {
      case "canvas": {
        const canClose = await canvasRegistry.current?.flushDocument(
          previous.canvas,
          previous.id,
        );
        if (!canClose) break;
        workspaceSignal.throwIfAborted();
        canvases.close(previous.id);
        break;
      }
      case "sql":
        await sqlExplorer.current?.close(
          previous.id,
          previous.group,
          next.kind === "sql" ? next.id : undefined,
          workspaceSignal,
        );
        break;
      case "notebook": {
        // Keep a running notebook even if it finished while the next file loaded.
        const busy = notebooks.editors.get(previous.id)?.busy;
        if (busy !== "execute" && busy !== "runAll")
          await notebooks.close(previous.id);
        break;
      }
      case "remote":
        await closeRemoteFile(previous.id, previous.group);
        break;
    }
    return true;
  }
  const latestColumnOpen = useRef(openColumnFile);
  latestColumnOpen.current = openColumnFile;
  function openWorkspaceFile(
    target: WorkspaceFileTarget,
    append = false,
    external?: AbortSignal,
    options?: { column: EditorGroup; onError?: (error: unknown) => void },
  ) {
    const column = options?.column ?? activeColumn;
    const scope = fileOpenScope.current.signal;
    if (!append) pendingOpens.current[column]?.canvasReplacement?.abort();
    const canvasReplacement = !append && "canvas" in target ? new AbortController() : undefined;
    const signals = [scope];
    if (external) signals.push(external);
    if (canvasReplacement) signals.push(canvasReplacement.signal);
    const signal = AbortSignal.any(signals);
    return queueColumnAction(
      column,
      signal,
      () => latestColumnOpen.current(column, target, append, signal),
      canvasReplacement,
      options?.onError,
    );
  }
  function openSearchFile(target: WorkspaceFileTarget, append?: boolean, signal?: AbortSignal) {
    return openWorkspaceFile(target, append, signal, { column: searchColumn });
  }
  async function selectCreatedInColumn(column: EditorGroup, select: () => void) {
    pendingOpens.current[column]?.canvasReplacement?.abort();
    await queueColumnAction(column, fileOpenScope.current.signal, () => {
      select();
      return true;
    });
  }
  function queueColumnAction(
    column: EditorGroup,
    signal: AbortSignal,
    action: () => boolean | Promise<boolean>,
    canvasReplacement?: AbortController,
    onError = (error: unknown) => notify(error instanceof Error ? error.message : String(error), "error"),
  ) {
    const queued = pendingOpens.current[column];
    async function run() {
      if (queued) {
        await queued.task;
        signal.throwIfAborted();
        // The preceding promise can settle before React commits the active tab.
        await afterOpenRender();
      }
      signal.throwIfAborted();
      return action();
    }
    const task = run().catch(
      (error: unknown) => {
        if (!signal.aborted) onError(error);
        return false;
      },
    );
    pendingOpens.current[column] = { task, canvasReplacement };
    void task.finally(() => {
      if (pendingOpens.current[column]?.task === task)
        pendingOpens.current[column] = undefined;
    });
    return task;
  }
  function createInColumn(kind: NewDocumentKind | "terminal" | "chat", pane: Pane, trigger?: HTMLButtonElement) {
    if (kind === "chat") {
      agents.open({ target: paneMode === "none" ? undefined : pane });
      setExplorerDrawer(false);
      return;
    }
    if (kind === "terminal") {
      const column = editorGroupForColumn(pane, lastEditor);
      const id = crypto.randomUUID();
      const number = ++nextTerminal.current;
      setTerminals(previous => [...previous, { id, column, name: number === 1 ? "Терминал" : "Терминал " + number }]);
      setExplorerDrawer(false);
      selectNotebook(column, false);
      setLastEditor(column);
      selectTerminal(column, id);
      setPaneView(view => view.mode === "none"
        ? setPaneVisible(view, editorPanes[column], true)
        : placePaneTab(view, editorPanes[column], pane));
      return;
    }
    if (kind !== "sql") {
      canvases.create(kind, pane, trigger);
      return;
    }
    prepareSqlEditor();
    const column = editorGroupForColumn(pane, lastEditor);
    setCreateQueryRequest({
      id: crypto.randomUUID(),
      column,
      onOpen: () => {
        selectNotebook(column, false);
        setLastEditor(column);
        setPaneView((view) => {
          if (paneMode === "none" && view.mode === "none")
            return setPaneVisible(view, editorPanes[column], true);
          const anchor = orderedPanes(view).find((active) =>
            panesInTabGroup(view, active).includes(pane),
          );
          return anchor ? placePaneTab(view, editorPanes[column], anchor) : view;
        });
      },
    });
  }

  const catalogRequest = useRef<AbortController | null>(null);
  useEffect(() => () => catalogRequest.current?.abort(), [workspaceId]);
  async function dropCatalogFile(file: CatalogFile, placement?: DropPlacement) {
    catalogRequest.current?.abort();
    const controller = new AbortController();
    catalogRequest.current = controller;
    const { signal } = controller;
    const target = editorGroupForColumn(placement?.pane, lastEditor, placement?.edge);
    try {
      if (file.kind === "project") {
        const path = encodeURIComponent(file.path);
        const { document } = await api<{ document: ProjectDocumentRef | null }>(
          "/api/project/document/open",
          {
            method: "POST",
            body: JSON.stringify({ path: file.path }),
            signal,
          },
        );
        signal.throwIfAborted();
        if (document) {
          await openManagedDocument(document, target, true, signal, placement);
          if (document.kind !== "query") return;
        } else if (
          file.path.startsWith(duckDBExportFolder(connections) + "/") &&
          /\.parquet$/i.test(file.path)
        ) {
          const table = await api<{ schema: string; name: string }>(
            `/api/connections/${LOCAL_DUCKDB_ID}/local-table?path=${path}`,
            { signal },
          );
          signal.throwIfAborted();
          setSourceToOpen({
            source: {
              connectionId: LOCAL_DUCKDB_ID,
              sql: localTableSql(table),
            },
          });
          showEditor(target, false, false, placement);
        } else {
          const text = await api<ProjectTextFile>(
            `/api/project/file?path=${path}`,
            { signal },
          );
          signal.throwIfAborted();
          setFileTargetColumn(target);
          setFileToOpen(text);
          showEditor(target, false, false, placement);
        }
      } else {
        if (file.connectionId !== jupyter.connection?.id) return;
        if (file.kind === "notebook") {
          notebooks.open(file.path, target, true);
          showEditor(target, true, false, placement);
        } else {
          const id = remote.open(file, target);
          showEditor(target, false, false, placement);
          selectRemote(target, id);
        }
      }
    } catch (error) {
      if (!signal.aborted) notify((error as Error).message, "error");
    }
  }
  function onColumnDrop(
    data: DataTransfer,
    pane: Pane,
    edge?: PaneEdge,
  ) {
    if (data.types.includes(catalogDragType)) {
      const file = readCatalogDrag(data, workspaceId);
      if (file) void dropCatalogFile(file, { pane, edge });
      return;
    }
    if (data.types.includes(paneTabDragType)) {
      const source = PANE_ORDER.find(
        (item) => item === data.getData(paneTabDragType),
      );
      if (!source) return;
      if (isCanvasSlot(source)) {
        canvases.dropSlot(source, pane, edge);
        return;
      }
      if (isChatPane(source)) {
        if (agents.launcher) agents.open({ key: agents.launcher.key, target: pane, edge });
        return;
      }
      const tabs = panesInTabGroup(paneView, pane);
      const effective = (!edge && tabs.find(isEditorPane)) || source;
      setPaneView(placePaneTab(paneView, effective, pane, edge));
      if (isEditorPane(effective)) setLastEditor(editorIndex(effective));
      return;
    }
    if (!data.types.includes(editorTabDragType)) return;
    try {
      const {
        id,
        workspaceId: origin,
        group,
        kind,
      } = JSON.parse(data.getData(editorTabDragType));
      if (
        typeof id !== "string" ||
        origin !== workspaceId ||
        !SQL_COLUMN_IDS.includes(group)
      )
        return;
      if (kind === "chat") {
        const tab = agents.tabs.find(t => t.key === id && t.slot === chatPanes[group]);
        if (tab) agents.open({ key: id, target: pane, edge });
        return;
      }
      if (kind === "canvas") {
        const tab = canvases.layout.tabs.find((item) => item.id === id);
        if (tab && canvasSlots.indexOf(tab.slot) === group)
          canvases.drop(tab.kind, pane, edge, tab);
        return;
      }
      const target = editorGroupForColumn(pane, group, edge);
      if (kind === "terminal") {
        if (!terminals.some(tab => tab.id === id && tab.column === group)) return;
        setTerminals(previous => previous.map(tab => tab.id === id ? { ...tab, column: target } : tab));
        activateTerminal(target, id);
      } else if (kind === "notebook") {
        if (!notebookTabs.some((tab) => tab.id === id && tab.column === group))
          return;
        moveNotebook(id, target);
      } else if (kind === "remote") {
        if (!remote.tabs.some((tab) => tab.id === id && tab.column === group))
          return;
        moveRemoteFile(id, target);
      } else if (!kind && dropDocument.current) {
        if (!dropDocument.current(id, target)) return;
      } else return;
      setPaneView(placePaneTab(paneView, editorPanes[target], pane, edge));
    } catch {
      /* Ignore unrecognized document drags. */
    }
  }

  function columnTabs(pane: Pane) {
    const tabs = panesInTabGroup(paneView, pane);
    const headers = tabs.flatMap((tab) => {
      if (isCanvasSlot(tab))
        return canvases.layout.tabs
          .filter((doc) => doc.slot === tab)
          .map((doc) => (
            <WorkspaceCanvasTab
              key={"canvas:" + doc.id}
              boardId={doc.id}
              onError={(message) => notify(message, "error")}
              canvasKind={doc.kind}
              path={doc.name}
              name={doc.name}
              active={pane === tab && canvases.layout.selected[tab] === doc.id}
              onSelect={() => canvases.openDocument(doc, doc.kind, tab)}
              onClose={() => {
                canvases.close(doc.id);
                closed.remember({ kind: doc.kind, id: doc.id, name: doc.name });
              }}
              onDragStart={(event) => {
                event.dataTransfer.setData(
                  editorTabDragType,
                  JSON.stringify({
                    workspaceId,
                    kind: "canvas",
                    id: doc.id,
                    group: canvasSlots.indexOf(tab),
                  }),
                );
                event.dataTransfer.effectAllowed = "move";
              }}
            />
          ));
      if (isChatPane(tab))
        return agents.tabs.filter(item => item.slot === tab).map(item => (
          <WorkspaceFileTab key={"chat:" + item.key} chat chatId={item.chatId} path={agents.title(item)}
            chatStatus={agents.status(item)}
            name={agents.title(item)} dirty={false}
            active={pane === tab && agents.selected[tab] === item.key}
            onSelect={() => agents.open({ key: item.key })}
            pendingClose={agents.pendingClose(item.key)}
            onClose={() => agents.remove(item)}
            onDragStart={event => {
              event.dataTransfer.setData(editorTabDragType, JSON.stringify({
                workspaceId, kind: "chat", id: item.key, group: chatPanes.indexOf(tab),
              }));
              event.dataTransfer.effectAllowed = "move";
            }} />
        ));
      const column = editorIndex(tab);
      function dragFile(
        event: React.DragEvent,
        id: string,
        kind: "notebook" | "remote" | "terminal",
      ) {
        event.dataTransfer.setData(
          editorTabDragType,
          JSON.stringify({ workspaceId, id, group: column, kind }),
        );
        event.dataTransfer.effectAllowed = "move";
      }
      return [
          ...Array.from(tabSlots[column], ([id, host]) => <TabSlot key={"editor:" + id} host={host} />),
          ...terminals.filter(item => item.column === column).map(item => (
            <WorkspaceFileTab key={"terminal:" + item.id} path={item.name} name={item.name} terminal dirty={false}
              active={pane === tab && selectedTerminal[column] === item.id}
              onSelect={() => activateTerminal(column, item.id)}
              onClose={() => closeTerminal(column, item.id)}
              onDragStart={event => dragFile(event, item.id, "terminal")} />
          )),
          ...notebookTabs
            .filter((item) => item.column === column)
            .map((item) => (
              <WorkspaceFileTab
                key={"notebook:" + item.key}
                notebook
                notebookStatus={item.status}
                path={item.path}
                name={item.name}
                dirty={item.dirty}
                busy={item.busy}
                work={item.work}
                active={
                  pane === tab &&
                  notebookActive(column) &&
                  selectedNotebook[column] === item.id
                }
                onSelect={() => activateNotebook(item.id, column)}
                onClose={() => void closeNotebook(item.id)}
                onDragStart={(event) => dragFile(event, item.id, "notebook")}
              />
            )),
          ...remote.tabs
            .filter((item) => item.column === column)
            .map((item) => (
              <WorkspaceFileTab
                work={item.work}
                key={"remote:" + item.windowKey}
                path={item.path}
                name={item.path.split("/").pop() || item.path}
                dirty={item.dirty}
                active={pane === tab && remoteActive(column)?.id === item.id}
                onSelect={() => moveRemoteFile(item.id, column)}
                onClose={() => void closeRemoteFile(item.id, column, true)}
                onDragStart={(event) => dragFile(event, item.id, "remote")}
              />
            )),
      ];
    });
    const editor = tabs.find(isEditorPane);
    return <>
      <OrderedTabs panes={tabs} history={tabHistory} tabs={headers} />
      {editor && <TabSlot key={"new:" + editor} host={tabHosts[editorIndex(editor)]} />}
    </>;
  }
  function renderCanvas(
    slot: CanvasSlot,
    kind: BoardKind,
    documentId?: string,
  ) {
    const selected = canvases.layout.selected[slot] === (documentId ?? null);
    return (
      <WorkspaceDocumentBody
        key={documentId ? "canvas:" + documentId : "library:" + slot + kind}
        windowId={documentId ? "canvas:" + documentId : undefined}
        host={hosts[slot] ?? null}
        active={selected}
      >
        {documentId ? (
          <BoardWorkspace
            workspaceId={workspaceId}
            visible={selected && visiblePanes.includes(slot)}
            kind={kind}
            documentId={documentId}
            onDocumentChange={(doc) =>
              canvases.changed(doc, kind, slot, documentId)
            }
            onDocumentsChanged={(docs) => canvases.setCatalog(kind, docs)}
            onDocumentDeleted={(_, id) => {
              closed.forgetCanvas(id);
              canvases.close(id);
            }}
            onOpenDocument={(doc, append) => {
              if (append === undefined) void canvases.openCreated(doc, kind, slot);
              else void openWorkspaceFile({ canvas: kind, id: doc.id }, append);
            }}
            active={
              selected && visiblePanes.includes(slot) && activeCanvas === slot
            }
            onActivate={() => focusPane(slot)}
            onDiscussSelection={() => {
              focusPane(slot);
              agents.openComposer();
            }}
            onOpenSource={(source, name, boardSource) => {
              setSourceToOpen({ source, name, boardSource });
              showSql();
            }}
            onNotify={notify}
          />
        ) : (
          <CanvasLibrary
            workspaceId={workspaceId}
            kind={kind}
            onLoad={(docs, selected) => {
              canvases.setCatalog(kind, docs, slot);
              if (selected) canvases.changed(selected, kind, slot);
            }}
            onError={(message) => notify(message, "error")}
          />
        )}
      </WorkspaceDocumentBody>
    );
  }
  function resetLayout() {
    if (workspaceId) {
      for (const mode of (Object.keys(PANES_BY_MODE) as PaneMode[]).filter(
        isPairMode,
      )) {
        resetPaneLayout(workspaceId, mode);
      }
      resetGridSizes(workspaceId);
      localStorage.removeItem(`miracle:explorer-width:${workspaceId}`);
    }
    const editor = presetEditorGroup();
    canvases.preset("split", true, editorPanes[editor]);
    setLastEditor(editor);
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
  const reloadActions = (
    <>
      <a
        className="button primary"
        href={window.location.href}
        target="_blank"
        rel="noopener"
      >
        Открыть в новой вкладке
      </a>
      <button type="button" className="button" onClick={() => location.reload()}>
        Перезагрузить страницу
      </button>
    </>
  );
  if (loadError)
    return (
      <div className="app-loading">
        <Brand large />
        <ErrorBox
          error={loadError}
          actions={
            requiresSessionReload(loadError) ? (
              reloadActions
            ) : (
              <button className="button primary" onClick={loadWorkspace}>
                Подключиться снова
              </button>
            )
          }
        />
      </div>
    );
  return <NotifyContext.Provider value={notify}>
    <ProjectSyncProvider
      workspaceId={workspaceId}
      initialEventCursor={initialEventCursor}
      reloadRequired={!!workspaceError}
    >
      <CommentProvider key={workspaceId} workspaceId={workspaceId} activeDraft={() => {
        const tab = agents.current ?? agents.launcher;
        return tab && (agents.handles.current.get(tab.key)?.commentDraft ?? draftAddress(tab.key, tab.chatId));
      }}>
      <AgentWindowBridge controls={windowControls} panel={showAgentPanel} list={listWorkspaceWindows} reveal={revealAgentWindow} open={openAgentDocument} jupyterConnection={jupyter.connection} />
      {notebooks.controllers}
      {terminals.map(({ id, column }) => {
        const active = selectedTerminal[column] === id && visiblePanes.includes(editorPanes[column]);
        return (
          <WorkspaceDocumentBody
            key={id}
            windowId={"terminal:" + id}
            host={documentHosts[column]}
            active={active}
          >
            <ProjectTerminal
              active={
                active &&
                (focusedPane ?? visiblePanes[0]) === editorPanes[column]
              }
            />
          </WorkspaceDocumentBody>
        );
      })}
      {notebookTabs.map(({ id, key, column }) => {
        const active =
          notebookActive(column) &&
          selectedNotebook[column] === id &&
          visiblePanes.includes(editorPanes[column]);
        return (
          <WorkspaceDocumentBody
            key={JSON.stringify(["notebook", jupyter.connection?.id, key])}
            windowId={"notebook:" + key}
            host={documentHosts[column]}
            active={active}
          >
            {notebookContent(id, key, column, active)}
          </WorkspaceDocumentBody>
        );
      })}
      {remote.tabs.map(({ id, column, windowKey, path, connectionId }) => {
        const active =
          remoteActive(column)?.id === id &&
          visiblePanes.includes(editorPanes[column]);
        return (
          <WorkspaceDocumentBody
            key={id}
            windowId={"remote:" + windowKey}
            host={documentHosts[column]}
            active={active}
          >
            {remote.render(
              id,
              active && focusedPane === editorPanes[column],
              active && linkNavigation?.windowId === "remote:" + windowKey ? linkNavigation : undefined,
              active ? { engine: notebookSqlSource?.connection.engine, onNotify: notify } : undefined,
              fileWikiLinks({ scope: "jupyter", path, connectionId }, column),
            )}
          </WorkspaceDocumentBody>
        );
      })}
      <JupyterProjectSync
        directory={notebookDirectory}
        onDeleted={remote.markDeleted}
        onFileWork={remote.onFileWork}
        onRenamed={notebooks.applyRename}
        onDirectoryRenamed={applyDirectoryRename}
        workspace={jupyter}
        otherWorkspaces={[...notebooks.editors.entries()]
          .filter(([path]) => path !== selectedNotebook[lastEditor])
          .map(([, editor]) => editor)}
        visible={
          notebookActive(lastEditor) &&
          lastContentPane.current === editorPanes[lastEditor] &&
          visiblePanes.includes(editorPanes[lastEditor])
        }
      />
      <QueryEvents
        onChanged={() => setQueryRevision((r) => r + 1)}
        onDuckDBChanged={() => {
          void loadConnections();
          metadata.refresh(LOCAL_DUCKDB_ID);
          sourceViews.delete(LOCAL_DUCKDB_ID);
          projectFilesChanged();
        }}
      />
      <div className="app-shell">
        {workspaceError && (
          <ErrorBox error={workspaceError} actions={reloadActions} />
        )}
        <div className="workspace-body"
          data-tab-strip={visiblePanes.length && (!explorer || narrow)
            ? visiblePanes.length > 1 && activeColumn === 0 ? "active" : "normal"
            : undefined}>
          <WorkspaceRail
            mode={paneMode}
            viewMode={canvases.visibleMode ?? ""}
            explorer={narrow && !explorerDrawer ? null : explorer}
            connectionCount={
              connections.length + jupyterProfiles.profiles.length
            }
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
            onGrid={showGrid}
            onSwapColumns={swapColumns}
            onOpenChat={() => agents.open(docked ? {} : { key: agents.launcher?.key })}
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
                paneColumns(paneView).reduce((width, column) =>
                  width + Math.max(...column.map(pane => PANE_MIN_WIDTH[pane])), 0) +
                  (paneColumns(paneView).length > 1 ? 5 : 0)
              }
            >
              {explorer === "agents" ? (
                <AgentHistoryPanel
                  catalog={agents.catalog}
                  recentlyClosed={agents.layout.recentlyClosed}
                  onNewWindow={newChatWindow}
                  selected={agents.current?.chatId}
                  onNew={beside => {
                    agents.open({ beside });
                    setExplorerDrawer(false);
                  }}
                  onOpen={(chatId, beside) => {
                    agents.open({ chatId, beside });
                    setExplorerDrawer(false);
                  }}
                  onRetry={() => agents.handles.current.get(agents.tabs[0]?.key)?.refresh()}
                  onClose={narrow ? () => setExplorerDrawer(false) : undefined}
                />
              ) : <Explorer
                onClose={narrow ? () => setExplorerDrawer(false) : undefined}
                key={workspaceId}
                kind={explorer}
                workspaceId={workspaceId}
                fileView={projectFileView}
                activeFile={activeExplorerFile}
                connections={connections}
                activeConnectionId={connectionId}
                onConnectionChange={setConnectionId}
                metadata={metadata}
                sourceViews={sourceViews}
                onOpenConnections={() => setConnectionsOpen(true)}
                revealNotebookMount={revealNotebookMount}
                onOpenDocument={async (document, beside, signal, append) => {
                  if (!beside) {
                    await openWorkspaceFile(document.kind === "query"
                      ? { queryId: document.id } : { canvas: document.kind, id: document.id }, append, signal);
                    return;
                  }
                  await openManagedDocument(
                    document,
                    besideEditor(),
                    true,
                    signal,
                    document.kind !== "query" && visiblePanes.length
                      ? {
                          pane: neighborPane(paneView, activePane) ?? activePane,
                          edge: visiblePanes.length > 1 ? undefined : "right",
                        }
                      : undefined,
                  );
                }}
                onOpenFile={(file, append) => { void openWorkspaceFile({ file }, append); }}
                onOpenFileBeside={(file) => {
                  const target = besideEditor();
                  setFileTargetColumn(target);
                  setFileToOpen(file);
                  openSqlBeside(target);
                }}
                remoteConnected={!!jupyter.connection}
                remoteFiles={(filter, level, onSearchStatus, mount) => (
                  <JupyterDirectory
                    key={jupyter.connection?.id ?? "disconnected"}
                    workspace={notebooks.workspace(null)}
                    isNotebookBusy={(path) => notebookTabs.some(tab => tab.busy && projectPathContains(path, tab.path))}
                    listingCache={jupyterListings}
                    workspaceId={workspaceId}
                    level={level}
                    mount={mount}
                    reveal={mount?.reveal}
                    onNotify={notify}
                    filter={filter}
                    onSearchStatus={onSearchStatus}
                    onConnect={() => setConnectionsOpen(true)}
                    onDisconnect={() => remote.disconnect(jupyter.disconnect)}
                    onOpened={showNotebook}
                    onCreateNotebook={createNotebook}
                    onDirectoryRenamed={applyDirectoryRename}
                    onRenameNotebook={(entry, restoreFocus) => showNotebookRename(entry.path, entry.last_modified, restoreFocus)}
                    onOpenNotebook={async (path, append) => {
                      await openWorkspaceFile({ notebook: path }, append);
                    }}
                    onOpenBeside={(path) =>
                      void openNotebook(path, besideEditor(), true)
                    }
                    onOpenFile={async (file, append) => {
                      await openWorkspaceFile({ remote: file }, append);
                    }}
                    onOpenFileBeside={(file) =>
                      openRemoteFile(file, besideEditor(), true)
                    }
                    onDeleted={({ connectionId, path }) => {
                      closed.changePath(path, undefined, connectionId);
                      remote.markDeleted(connectionId, path);
                      for (const [file, editor] of notebooks.editors)
                        if (projectPathContains(path, file))
                          editor.onRemoteChange(connectionId, { path, deleted: true });
                    }}
                    onListed={setNotebookDirectory}
                  />
                )}
                fileRevision={fileRevision}
                onMoveFile={moveProjectFile}
                onDeleteFile={deleteProjectFile}
                onOpenSource={(q, run, append) => {
                  if (append !== undefined) {
                    void openWorkspaceFile({ source: q }, append);
                    return;
                  }
                  setExplorerDrawer(false);
                  setSourceToOpen({ source: q, run });
                  showSql();
                }}
                queryRevision={queryRevision}
                onNotify={notify}
              />}
            </ExplorerPanel>
          )}
          <main className="workbench">
            {paneMode === "none" && (
              <div
                className="workbench-empty"
                onDragOver={(event) => {
                  if (
                    [paneTabDragType, catalogDragType].some((type) =>
                      event.dataTransfer.types.includes(type),
                    )
                  )
                    event.preventDefault();
                }}
                onDrop={(event) => {
                  const file = readCatalogDrag(event.dataTransfer, workspaceId);
                  if (file) {
                    event.preventDefault();
                    void dropCatalogFile(file);
                    return;
                  }
                  const pane = PANE_ORDER.find(
                    (p) => p === event.dataTransfer.getData(paneTabDragType),
                  );
                  if (pane) {
                    event.preventDefault();
                    if (isCanvasSlot(pane)) void canvases.open(canvases.activeKind(pane) ?? "board");
                    else if (isChatPane(pane)) agents.open({ key: agents.launcher?.key });
                    else setPaneVisibility(pane, true);
                  }
                }}
              >
                <div className="macos-empty-titlebar" data-tauri-drag-region="" />
                <div className="workbench-search-host" ref={setEmptySearchHost} />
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
                documentTabs
                registryRef={canvasRegistry}
                onOpen={async (kind, id, signal, append) => {
                  if (id && append !== undefined) {
                    if (!(await openSearchFile({ canvas: kind, id }, append, signal)))
                      throw new Error("Не удалось открыть документ.");
                  } else {
                    await canvases.open(kind, id, signal);
                  }
                }}
                onTransferOpen={canvases.showPair}
                onNotify={notify}
              >
                {canvases.createDialog}
                {canvases.documentBodies.map((doc) =>
                  renderCanvas(doc.slot, doc.kind, doc.id),
                )}
                {canvasSlots.map((slot) => {
                  const kind = canvases.layout.library[slot];
                  return kind ? renderCanvas(slot, kind) : null;
                })}
                <WorkspaceSearch
                  key={`search:${workspaceId}`}
                  workspaceId={workspaceId}
                  inlineHost={paneMode === "none" ? emptySearchHost : null}
                  open={searchOpen}
                  onOpenChange={changeSearchOpen}
                  launcher={launcher || paneMode === "none" ? {
                    trigger: launcher?.trigger,
                    returnFocus: launcher?.returnFocus,
                    recent: launcher?.recent ?? closed.suggestions(listWorkspaceWindows(), jupyter.connection?.id),
                    reopen: async (document, signal) => {
                      const target = await resolveDocument(document, signal);
                      return openSearchFile(target, true, signal);
                    },
                    create: kind => createInColumn(kind, launcher?.pane ?? "sql", launcher?.trigger),
                  } : undefined}
                  onFileCreated={projectFilesChanged}
                  onNavigate={() => setExplorerDrawer(false)}
                  notebookContext={notebookContext}
                  onOpenNotebook={async (navigation, append) => {
                    if (
                      jupyter.connection?.id !== navigation.target.connectionId
                    ) {
                      notify(
                        "Подключение Jupyter изменилось. Повторите поиск.",
                        "error",
                      );
                      return;
                    }
                    if (await openSearchFile({ notebook: navigation.target.path }, append))
                      setNotebookNavigation(navigation);
                  }}
                  onOpenFile={async (file, navigation, append) => {
                    if (await openSearchFile({ file }, append)) setSearchNavigation(navigation);
                  }}
                  onOpenQuery={async (query, navigation, append) => {
                    if (await openSearchFile({ queryId: query.id }, append)) setSearchNavigation(navigation);
                  }}
                />
                <WorkspaceGrid
                  gridRef={gridRef}
                  workspaceId={workspaceId}
                  view={paneView}
                  dividerLabel={PANE_DIVIDER_LABEL[canvases.visibleMode as PairMode] ?? "Ширина колонок"}
                >
                  {(pane) => {
                    const editor = isEditorPane(pane) ? editorIndex(pane) : 0;
                    const visible = visiblePanes.includes(pane);
                    const remoteFile = remoteActive(editor);
                    const empty = isEditorPane(pane) && emptyEditors.current.has(pane) &&
                      !sqlCounts[editor] && !notebookActive(editor) && !remoteFile && !selectedTerminal[editor];
                    return (
                      <WorkspaceColumn
                        pane={pane}
                        title={
                          isCanvasSlot(pane)
                            ? canvases.layout.tabs.find(
                                (doc) =>
                                  doc.id === canvases.layout.selected[pane],
                              )?.name
                            : undefined
                        }
                        tabs={visible ? columnTabs(pane) : null}
                        onMaximize={
                          isEditorPane(pane) &&
                          (visiblePanes.length > 1 ||
                            maximizedEditor.current?.view === paneView)
                            ? () => toggleEditorMaximized(editor)
                            : undefined
                        }
                        visible={visible}
                        leading={pane === visiblePanes[0]}
                        activeColumn={pane === activePane}
                        fileDestination={pane === visiblePanes[searchColumn]}
                        paired={visiblePanes.length > 1}
                        horizontal={canSplitPane(paneView, pane, "right")}
                        vertical={canSplitPane(paneView, pane, "bottom")}
                        onSplit={edge => splitPane(pane, edge)}
                        onFocus={() => focusPane(pane)}
                        onCyclePane={cyclePane}
                        onSwap={swapColumns}
                        onClose={() => hideColumn(pane)}
                        onNewChatBeside={isChatPane(pane) ? () => agents.open({ target: pane, beside: true }) : undefined}
                        onPopOutChat={isChatPane(pane) && !agents.floating ? () => {
                          const tab = agents.tabs.find(t => t.key === agents.selected[pane]);
                          if (tab) agents.remove(tab, true);
                        } : undefined}
                        onLauncher={trigger => showLauncher(pane, trigger)}
                        onDrop={(data, edge) =>
                          onColumnDrop(data, pane, edge)
                        }
                      >
                        {isEditorPane(pane) ? (
                          <>
                            <div
                              className="workspace-document-host"
                              ref={hostRefs.get(pane)}
                              hidden={
                                !notebookActive(editor) && !remoteFile && !selectedTerminal[editor]
                              }
                            />
                            {empty && (
                              <div className="workspace-empty-cell">
                                <button type="button" onClick={event => showLauncher(pane, event.currentTarget)}>
                                  Найти или создать файл
                                </button>
                                <span>Или перетащите сюда вкладку</span>
                              </div>
                            )}
                            <div
                              className="workspace-file-content"
                              hidden={
                                empty || notebookActive(editor) || !!remoteFile || !!selectedTerminal[editor]
                              }
                            >
                              {pane !== "sql" ? (
                                <div
                                  className="secondary-sql-host"
                                  ref={sqlHostRefs.get(pane)}
                                />
                              ) : (
                                <SqlWorkspace
                                  columns={{
                                    hosts: editorPanes.map(slot => sqlHosts[slot] ?? null),
                                    tabHosts,
                                    tabSlots,
                                    onTabIdsChange: reportTabIds,
                                    hiddenTabHeaders: closingSqlHeaders.filter((entry) => entry.workspaceId === workspaceId),
                                    onDocumentCountChange: reportSqlCount,
                                    onSelectFile: (group) =>
                                      showEditor(group, false),
                                    notebookActive: sqlVisible.map(shown => !shown),
                                    visible: sqlVisible,
                                    focused: lastEditor,
                                    onFocus: (group) =>
                                      focusPane(editorPanes[group]),
                                    onOpenBeside: openSqlBeside,
                                    onRegisterDocumentDrop:
                                      registerDocumentDrop,
                                  }}
                                  workspaceId={workspaceId}
                                  key={workspaceId}
                                  visible={sqlVisible[0]}
                                  connections={connections}
                                  activeConnectionId={connectionId}
                                  onConnectionChange={setConnectionId}
                                  metadata={metadata}
                                  sourceToOpen={sourceToOpen}
                                  onExplorerEditorChange={registerSqlExplorer}
                                  onQueryVisible={dismissQueryError}
                                  fileWikiLinks={(path, column) => fileWikiLinks({
                                    scope: "project", path, connectionId: jupyter.connection?.id,
                                  }, column)}
                                  createQueryRequest={createQueryRequest}
                                  onCreateQueryConsumed={(id) =>
                                    setCreateQueryRequest((current) =>
                                      current?.id === id ? undefined : current,
                                    )
                                  }
                                  savedToOpen={savedToOpen}
                                  savedTargetColumn={savedTargetColumn}
                                  fileToOpen={fileToOpen}
                                  fileTargetColumn={fileTargetColumn}
                                  searchNavigation={searchNavigation}
                                  linkNavigation={linkNavigation}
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
                                  onFileClosed={(path, queryId) => closed.remember(queryId
                                    ? { kind: "query", id: queryId, path }
                                    : { kind: "file", path })}
                                  onFileMoverChange={registerFileMover}
                                  onFileDeleterChange={registerFileDeleter}
                                  onGitEditorStateChange={setGitEditorState}
                                  onSourceConsumed={() =>
                                    setSourceToOpen(null)
                                  }
                                  onSavedConsumed={() => {
                                    setSavedToOpen(null);
                                    setSavedTargetColumn(undefined);
                                  }}
                                  onQueriesChanged={() =>
                                    setQueryRevision((r) => r + 1)
                                  }
                                  resultCanvases={canvases.layout.tabs}
                                  onNotify={notify}
                                  onOpenConnections={() =>
                                    setConnectionsOpen(true)
                                  }
                                  onMaximize={toggleEditorMaximized}
                                  onCollapse={(index = 0) =>
                                    setPaneVisibility(
                                      editorPanes[index],
                                      false,
                                    )
                                  }
                                />
                              )}
                            </div>
                          </>
                        ) : isChatPane(pane) ? (
                          <div
                            className="docked-chat-host"
                            ref={hostRefs.get(pane)}
                          />
                        ) : (
                          <div
                            className="workspace-document-host"
                            ref={hostRefs.get(pane)}
                          />
                        )}
                      </WorkspaceColumn>
                    );
                  }}
                </WorkspaceGrid>
              </CanvasWorkspaceProvider>
            </div>
          </main>
        </div>
        {onboarding && !workspaceError && (
          <ProjectOnboarding
            key={`onboarding:${workspaceId}`}
            agents={agents.catalog}
            connections={connections}
            jupyter={jupyter}
            savedJupyter={jupyterProfiles}
            onChanged={connectionChanged}
            onNotify={notify}
            onFinish={(board) => {
              if (board) canvases.openDocument(board, "board", "board");
              setOnboarding(false);
            }}
          />
        )}
        <Connections
          key={workspaceId}
          jupyter={jupyter}
          savedJupyter={jupyterProfiles}
          onJupyterOpened={() => {
            setConnectionsOpen(false);
            showJupyterDirectory();
          }}
          open={connectionsOpen}
          onClose={() => setConnectionsOpen(false)}
          connections={connections}
          onChanged={connectionChanged}
          onNotify={notify}
        />
        {sharedSettingsAvailable && !workspaceError && <ProjectSettingsSync settingsOpen={settingsOpen} />}
        <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
        <ShortcutHelp open={helpOpen} onOpenChange={setHelpOpen} />
        {renameTarget && renameTarget.workspaceId === workspaceId && renameTarget.connectionId === jupyter.connection?.id && (
          <JupyterNotebookRenameDialog
            key={renameTarget.path}
            connectionId={renameTarget.connectionId}
            path={renameTarget.path}
            onClose={() => setRenameTarget(undefined)}
            onRestoreFocus={renameTarget.restoreFocus}
            onRename={async (name) => {
              await notebooks.rename(renameTarget.path, name, renameTarget.lastModified);
            }}
          />
        )}
        <DeleteShelf />
        <Toasts
          items={toasts}
          onDismiss={(id) => setToasts((s) => s.filter((t) => t.id !== id))}
        />
        {agents.tabs.map((tab, index) => {
          const slot = tab.slot;
          const inColumn = !!slot && visiblePanes.some(p => panesInTabGroup(paneView, p).includes(slot));
          const launcher = tab === agents.launcher;
          return (
            <AgentAssistant
              key={tab.key}
              tab={tab}
              canvasTabs={canvases.layout.tabs}
              notebookConnectionId={jupyter.connection?.id}
              composerRef={handle => {
                if (handle) agents.handles.current.set(tab.key, handle);
                else agents.handles.current.delete(tab.key);
              }}
              launcher={launcher}
              docked={inColumn}
              inactive={inColumn ? !agents.visible(tab) : !launcher}
              dockHost={slot ? hosts[slot] ?? null : null}
              onDockChange={show => {
                if (show) agents.open({ key: tab.key });
                else agents.remove(tab);
              }}
              onDockFocus={() => { if (slot) focusPane(slot); }}
              onIdentify={agents.identify}
              onTabStatus={agents.reportStatus}
              onCatalog={index === 0 ? agents.setCatalog : undefined}
              onNewChat={profileId => agents.open({ profileId, target: inColumn && slot ? slot : undefined })}
              onOpenHistory={openHistory}
              onOpenRun={async (id) => {
                const run = await api<QueryRun>(
                  `/api/query-runs/${encodeURIComponent(id)}`,
                );
                setExplorerDrawer(false);
                setSourceToOpen({ source: run.source, run });
                showSql();
              }}
            />
          );
        })}
      </div>
      </CommentProvider>
    </ProjectSyncProvider>
  </NotifyContext.Provider>;
}

function QueryEvents({ onChanged, onDuckDBChanged }: { onChanged: () => void; onDuckDBChanged: () => void }) {
  const sync = useProjectSync();
  const callbacks = useRef({ onChanged, onDuckDBChanged });
  callbacks.current = { onChanged, onDuckDBChanged };
  useEffect(() => {
    if (!sync) return;
    const events = sync.subscribe((event) => {
      if (event.type === "duckdb.exports.changed") callbacks.current.onDuckDBChanged();
      if (["queries.changed", "board.updated", "board.deleted", "project.file.changed", "project.folders.changed", "settings.shared.changed"].includes(event.type)) callbacks.current.onChanged();
    });
    const reconnect = sync.onReconnect((firstConnection) => {
      if (firstConnection) return;
      callbacks.current.onDuckDBChanged();
      callbacks.current.onChanged();
    });
    return () => {
      events();
      reconnect();
    };
  }, [sync]);
  return null;
}
