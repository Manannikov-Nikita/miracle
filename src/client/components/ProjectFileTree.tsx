import { useTimedDelete } from "./DeleteUndo";
import { fileRowLabel, ModifiedTime, ProjectSortContext, ProjectSortHeader, sortEntries, useModifiedTime, useProjectSort } from "./ProjectFileSort";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  CaretRight,
  Code,
  Database,
  FileText,
  Notebook,
  PresentationChart,
  SquaresFour,
  Folder,
  FolderOpen,
  FolderPlus,
  FilePlus,
  FileMd,
  FileCode,
  FileCsv,
  CrosshairSimple,
  ArrowsInLineVertical,
  DotsThree,
  DownloadSimple,
  ClipboardText,
  Check,
  X,
} from "@phosphor-icons/react";
import type {
  ProjectTextFile,
  ProjectTree,
  ProjectTreeEntry,
  ProjectDocumentRef,
  ProjectFolderKind,
} from "../../shared/project-files";
import type {
  ProjectFileMover,
  ProjectFileDeleter,
} from "../project-file-drafts";
import ProjectFileContextMenu, {
  type ProjectFileAction,
  type ProjectMenuAction,
} from "./ProjectFileContextMenu";
import ProjectFileActionDialog, {
  type ProjectFileOperation,
} from "./ProjectFileActionDialog";
import { api, type ApiRequestError } from "../api";
import { isSqlProjectFile } from "../project-file-drafts";
import { prepareSqlEditor } from "./DeferredEditor";
import { DEFAULT_EXPORT_FOLDER } from "../../shared/query-exports";
import { LOCAL_DUCKDB_ID, localTableSql } from "../../shared/local-duckdb";
import type { QuerySource } from "../../shared/types";
import { ErrorBox, IconButton } from "./UI";
import { useAgentWorkLocks } from "../agents/useAgentWork";
import type { AgentEntityWork } from "../../shared/agent-work";
import { AgentEmblem, AgentFileLock, workStyle, workTitle } from "../agents/AgentWorkIndicator";
import { projectDocumentFileKind } from "../../shared/project-files";
import { fileOpenEvents } from "../file-open-events";
import { readCatalogDrag, startCatalogDrag } from "../catalog-drag";
import type { JupyterFileTarget } from "../../shared/jupyter";
import { jupyterFileUrl } from "../jupyter/jupyter-files";
import { connectionPath } from "../jupyter/useJupyterConnection";
import { writeClipboardText } from "../clipboard-text";
import SearchHighlight from "./SearchHighlight";
import {
  ancestors,
  canCopy,
  canPaste,
  copyFile,
  nameEnd,
  openTreeMenu,
  parentPath,
  topLevelEntries,
  treeRows,
  within,
  type ExplorerFile,
  type FileClipboard,
} from "./project-tree-actions";
import "./project-files.css";

const browserDownload = Symbol("browserDownload");

const documentIcons = {
  query: Code,
  board: SquaresFour,
  presentation: PresentationChart,
  notebook: Notebook,
  exports: Database,
};

function fileIconKind({ kind, document, name }: ProjectTreeEntry) {
  if (kind === "directory") return;
  if (document) return document.kind;
  if (isSqlProjectFile(name)) return "query";
  if (/\.ipynb$/i.test(name)) return "notebook";
  if (/\.parquet$/i.test(name)) return "exports";
  return projectDocumentFileKind(name);
}

// Keep collapsed folders useful without searching every lock for every row.
function indexWork(locks: AgentEntityWork[]) {
  const files = new Map<string, AgentEntityWork>();
  const documents = new Map<string, AgentEntityWork>();
  const folders = new Map<string, Map<string, AgentEntityWork>>();
  for (const work of locks) {
    const target = work.target;
    if (target.kind === "file") {
      files.set(target.id, work);
      for (const directory of ancestors(parentPath(target.id))) {
        let owners = folders.get(directory);
        if (!owners) {
          owners = new Map();
          folders.set(directory, owners);
        }
        owners.set(work.chatId, work);
      }
    } else if (target.kind === "board" || target.kind === "query") {
      documents.set(target.kind + "/" + target.id, work);
    } else if ("boardId" in target && !documents.has("board/" + target.boardId)) {
      documents.set("board/" + target.boardId, work);
    }
  }
  const file = (path: string, document?: ProjectDocumentRef) => {
    const kind = document?.kind === "presentation" ? "board" : document?.kind;
    return files.get(path) ?? (document && documents.get(kind + "/" + document.id));
  };
  return { file, folders };
}

function FolderOwners({ owners }: { owners?: Map<string, AgentEntityWork> }) {
  if (!owners?.size) return null;
  const active = [...owners.values()];
  const label = "Редактирование · " + active.map(w => w.chatTitle || "Агент").join(", ");
  return (
    <span className="agent-folder-owners" role="status" title={label} aria-label={label}>
      {active.slice(0, 3).map(w => <AgentEmblem key={w.chatId} chatId={w.chatId} size={13} />)}
      {owners.size > 3 && <span>+{owners.size - 3}</span>}
    </span>
  );
}
const folderLabels: Record<ProjectFolderKind, string> = {
  query: "Сохранённые SQL",
  board: "Доски",
  presentation: "Презентации",
  notebook: "Jupyter",
};

export type ProjectDocumentOpener = (
  document: ProjectDocumentRef,
  beside: boolean,
  signal: AbortSignal,
  append?: boolean,
) => Promise<void>;

export interface ProjectFileTreeView {
  listings: Map<string, ProjectTree>;
  selected: string;
  selectedDirectory: string;
  clipboard?: FileClipboard;
}
export type RemoteFileSearchStatus =
  "loading" | "matches" | "empty" | "error" | "disconnected";
export interface RemoteFileMount {
  actionsTarget: HTMLElement | null;
  reveal?: { path: string; sequence: number };
}
export type RemoteFileTreeRenderer = (
  filter: string,
  level: number,
  onSearchStatus?: (filter: string, status: RemoteFileSearchStatus) => void,
  mount?: RemoteFileMount,
) => ReactNode;

type DirectoryState = {
  tree?: ProjectTree;
  stale?: boolean;
  loading?: boolean;
  error?: Error;
};
type SearchState = {
  files: string[];
  folders?: string[];
  documents?: Record<string, ProjectDocumentRef>;
  truncated: boolean;
  loading?: boolean;
  error?: string;
};

function cachedDirectories(
  listings: Map<string, ProjectTree>,
): Record<string, DirectoryState> {
  return Object.fromEntries(
    Array.from(listings, ([path, tree]) => [path, { tree, stale: true }]),
  );
}

export default function ProjectFileTree({
  workspaceId,
  view,
  activeFile,
  exportFolder = DEFAULT_EXPORT_FOLDER,
  filter,
  revision,
  onOpenFile,
  onOpenFileBeside,
  onOpenDocument,
  remoteFiles,
  remoteConnected = false,
  revealNotebookMount,
  onOpenSource,
  onMoveFile,
  onDeleteFile,
  onNotify,
  onClearFilter,
  onResultsReady,
  actionsTarget,
}: {
  workspaceId: string;
  view?: ProjectFileTreeView;
  activeFile?: () => ExplorerFile | undefined;
  exportFolder?: string;
  filter: string;
  revision: number;
  onOpenFile: (file: ProjectTextFile, append?: boolean) => void;
  onOpenFileBeside?: (file: ProjectTextFile) => void;
  onOpenDocument?: ProjectDocumentOpener;
  revealNotebookMount?: number;
  remoteFiles?: RemoteFileTreeRenderer;
  remoteConnected?: boolean;
  onOpenSource?: (source: QuerySource, append?: boolean) => void;
  onMoveFile?: ProjectFileMover;
  onDeleteFile?: ProjectFileDeleter;
  onNotify: (message: string, tone?: "error" | "success" | "info") => void;
  onClearFilter?: () => void;
  onResultsReady?: () => void;
  actionsTarget?: HTMLElement | null;
}) {
  const sorting = useProjectSort();
  const showModified = useModifiedTime();
  const workLocks = useAgentWorkLocks();
  const fileWork = useMemo(() => indexWork(workLocks), [workLocks]);
  const treeRef = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLElement | null>(null);
  const skipMenuFocus = useRef(false);
  const pendingTreeFocus = useRef(false);
  const revealSequence = useRef(0);
  const [remoteReveal, setRemoteReveal] = useState<RemoteFileMount["reveal"]>();
  const [clipboard, setClipboard] = useState<FileClipboard | undefined>(
    view?.clipboard,
  );
  useLayoutEffect(() => {
    if (view) view.clipboard = clipboard;
  }, [clipboard, view]);
  const [multiple, setMultiple] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef("");
  const keepSelection = useRef(false);
  const [menuEntry, setMenuEntry] = useState<ProjectTreeEntry | null>(null);
  const [menuEntries, setMenuEntries] = useState<ProjectTreeEntry[]>([]);
  const [operation, setOperation] = useState<ProjectFileOperation | null>(null);
  const [renaming, setRenaming] = useState<ProjectTreeEntry | null>(null);
  const [renameName, setRenameName] = useState("");
  const [renameError, setRenameError] = useState("");
  const renameInput = useRef<HTMLInputElement>(null);
  const lockAt = (path: string) => fileWork.folders.get(path)?.values().next().value ??
    fileWork.file(path, workLocks.length ? documentAt(path) : undefined);
  const locked = (path: string) => !!lockAt(path);
  const firstLock = (entries: ProjectTreeEntry[]) => {
    for (const { path } of entries) {
      const owner = lockAt(path);
      if (owner) return owner;
    }
  };
  function selectedRow() {
    return treeRef.current?.querySelector<HTMLElement>(
      'button[data-project-path][aria-selected="true"]',
    );
  }
  function restoreTreeFocus() {
    pendingTreeFocus.current = true;
    const target = selectedRow();
    (target || treeRef.current)?.focus();
    if (target || !selected) pendingTreeFocus.current = false;
  }
  const deletionKey = (entries: ProjectTreeEntry[]) =>
    JSON.stringify(topLevelEntries(entries).map(entry => entry.path).sort());
  // Timers run independently, but the file editor can only reconcile one
  // filesystem mutation at a time. Re-read locks when a queued job starts.
  const removals = useMemo<{ tail: Promise<void>; run?: typeof mutateEntries }>(
    () => ({ tail: Promise.resolve() }), [workspaceId],
  );
  useLayoutEffect(() => {
    removals.run = mutateEntries;
    return () => { removals.run = undefined; };
  });
  const deletion = useTimedDelete<{ entries: ProjectTreeEntry[]; selection: number }>(
    workspaceId,
    ({ entries, selection }) => {
      removals.tail = removals.tail.then(async () => {
        try {
          await removals.run?.(entries, "delete", undefined, undefined, selection);
        } catch (reason) {
          onNotify((reason as Error).message, "error");
        }
      });
    },
  );
  function beginOperation(entry: ProjectTreeEntry, action: ProjectFileAction) {
    const entries = topLevelEntries(selectionFor(entry));
    if (
      movingRef.current ||
      creatingRef.current ||
      entries.some(
        (item) => locked(item.path) || isDedicatedJupyterFolder(item.path),
      )
    )
      return;
    if (
      (action === "delete" && !onDeleteFile) ||
      (action !== "delete" && !onMoveFile)
    )
      return;
    openRequest.current?.abort();
    setOpening("");
    cancelCreate();
    if (action === "rename") {
      if (entries.length > 1 || multiple.size) return;
      setRenameName(entry.name);
      setRenameError("");
      setRenaming(entry);
    } else if (action === "delete") {
      const label = entries.length === 1
        ? (entry.kind === "directory" ? "Папка с содержимым · " : "") + entry.path
        : "Удаление объектов · " + entries.length;
      deletion.start(deletionKey(entries), label, { entries, selection: selectionRevision.current });
    } else {
      setRenaming(null);
      setOperation({ entry: entries[0], entries, action });
    }
  }
  function menuAction(action: ProjectMenuAction) {
    skipMenuFocus.current = true;
    if (action === "paste") {
      if (clipboard) void transfer(clipboard, destinationFor(menuEntry));
    } else if (action === "open-tab" && menuEntry) {
      void open(menuEntry.path, "append");
    } else if (action === "reveal" && menuEntry) {
      revealLocal(menuEntry.path);
    } else if (
      action === "copy-path" ||
      action === "copy" ||
      action === "cut" ||
      action === "duplicate"
    ) {
      skipMenuFocus.current = action === "duplicate";
      if (menuEntry) fileCommand(action, menuEntry);
    } else if (action === "open-beside") {
      if (menuEntry?.kind === "file" && onOpenFileBeside)
        void open(menuEntry.path, "beside");
    } else if (action === "new-file" || action === "new-directory") {
      startCreate(
        action === "new-file" ? "file" : "directory",
        menuEntry?.path || "",
      );
    } else if (
      menuEntry &&
      (action === "rename" || action === "move" || action === "delete")
    )
      beginOperation(menuEntry, action);
  }
  function contextTarget(entry: ProjectTreeEntry | null, target: HTMLElement) {
    skipMenuFocus.current = false;
    menuTrigger.current = target;
    if (!entry || !multiple.has(entry.path))
      select(entry?.path || "", entry?.kind !== "file");
    setMenuEntry(entry);
    setMenuEntries(entry ? selectionFor(entry) : []);
  }
  const storageKey = `miracle:project-tree:${workspaceId}`;
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    try {
      const saved: unknown = JSON.parse(
        localStorage.getItem(storageKey) || "[]",
      );
      return new Set(
        Array.isArray(saved)
          ? saved.filter((p): p is string => typeof p === "string")
          : [],
      );
    } catch {
      return new Set();
    }
  });
  const [listings] = useState(
    () => view?.listings ?? new Map<string, ProjectTree>(),
  );
  const [directories, setDirectories] = useState(() =>
    cachedDirectories(listings),
  );
  const [notebookActionsTarget, setNotebookActionsTarget] =
    useState<HTMLDivElement | null>(null);
  const rootTree = directories[""]?.tree;
  const notebookFolder = rootTree?.notebookFolder;
  const sharedNotebookFolder = !!rootTree?.notebookFolderShared;
  function isJupyterOnlyDirectory(path: string) {
    return (
      remoteConnected &&
      !!notebookFolder &&
      !sharedNotebookFolder &&
      within(path, notebookFolder)
    );
  }
  function isDedicatedJupyterFolder(path: string) {
    return path === notebookFolder && isJupyterOnlyDirectory(path);
  }
  const [selection, setSelection] = useState(() => ({
    selected: view?.selected ?? "",
    selectedDirectory: view?.selectedDirectory ?? "",
  }));
  const { selected, selectedDirectory } = selection;
  const [remoteSelected, setRemoteSelected] = useState(false);
  useEffect(() => {
    setRemoteSelected(false);
  }, [remoteConnected, filter]);
  useLayoutEffect(() => {
    if (view) Object.assign(view, selection);
  }, [selection, view]);
  function rememberSelection(path: string, directory: string) {
    setSelection((previous) =>
      previous.selected === path && previous.selectedDirectory === directory
        ? previous
        : { selected: path, selectedDirectory: directory },
    );
  }
  const [creatingIn, setCreatingIn] = useState<string | null>(null);
  const [createKind, setCreateKind] = useState<"file" | "directory">("file");
  const [newName, setNewName] = useState("");
  const [createError, setCreateError] = useState("");
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const [draggedFile, setDraggedFile] = useState<string | null>(null);
  const draggedFileRef = useRef<string | null>(null);
  const dragEntries = useRef<ProjectTreeEntry[]>([]);
  const [remoteDrag, setRemoteDrag] = useState<JupyterFileTarget>();
  const [dropPath, setDropPath] = useState<string | typeof browserDownload | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const movingRef = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const [opening, setOpening] = useState("");
  const [searchResult, setSearchResult] = useState<SearchState>({
    files: [],
    truncated: false,
  });
  const requests = useRef(new Map<string, AbortController>());
  const openRequest = useRef<AbortController | null>(null);
  const addedOpens = useRef(new Set<AbortController>());
  const generation = useRef(0);
  const selectionRevision = useRef(0);
  const search = filter.trim();
  const latestSearch = useRef(search);
  latestSearch.current = search;
  const [remoteSearch, setRemoteSearch] = useState<{
    query: string;
    status: RemoteFileSearchStatus;
  }>();
  const reportRemoteSearch = useCallback(
    (query: string, status: RemoteFileSearchStatus) => {
      setRemoteSearch((previous) =>
        previous?.query === query && previous.status === status
          ? previous
          : { query, status },
      );
    },
    [],
  );
  const remoteStatus = !remoteFiles
    ? "disconnected"
    : remoteSearch?.query === search
      ? remoteSearch.status
      : "loading";
  const searchFiles = searchResult.files.filter(
    (path) =>
      !remoteConnected ||
      !notebookFolder ||
      !path.startsWith(notebookFolder + "/") ||
      !!documentAt(path) ||
      (sharedNotebookFolder && !/\.ipynb$/i.test(path)),
  );
  const searchFolders =
    searchResult.folders?.filter(
      (path) => !isJupyterOnlyDirectory(path) || path === notebookFolder,
    ) ?? [];
  useEffect(() => {
    if (
      search &&
      !searchResult.loading &&
      (searchFiles.length || searchFolders.length || remoteStatus !== "loading")
    )
      onResultsReady?.();
  }, [search, searchResult, remoteStatus]);
  useLayoutEffect(() => {
    if (!multiple.size || moving) return;
    const remaining = localRows().filter((row) =>
      multiple.has(row.dataset.projectPath!),
    );
    if (remaining.length === multiple.size) return;
    setMultiple(
      new Set(
        remaining.length > 1
          ? remaining.map((row) => row.dataset.projectPath!)
          : [],
      ),
    );
    if (
      remaining.length &&
      !remaining.some((row) => row.dataset.projectPath === selected)
    ) {
      const entry = rowEntry(remaining[0]);
      rememberSelection(entry.path, destinationFor(entry));
    }
  }, [directories, searchResult, moving, expanded, multiple, selected]);

  function localRows() {
    return treeRef.current
      ? treeRows(treeRef.current).filter((row) => !!row.dataset.projectPath)
      : [];
  }
  function rowEntry(row: HTMLElement): ProjectTreeEntry {
    const path = row.dataset.projectPath!;
    return (
      directories[parentPath(path)]?.tree?.entries.find(
        (entry) => entry.path === path,
      ) ?? {
        path,
        name: path.split("/").at(-1)!,
        kind: row.hasAttribute("aria-expanded") ? "directory" : "file",
        document: searchResult.documents?.[path],
      }
    );
  }
  function selectionFor(entry: ProjectTreeEntry) {
    if (!multiple.has(entry.path)) return [entry];
    const entries = localRows()
      .filter((row) => multiple.has(row.dataset.projectPath!))
      .map(rowEntry);
    return entries.length ? entries : [entry];
  }
  function destinationFor(entry: ProjectTreeEntry | null) {
    return !entry
      ? ""
      : entry.kind === "directory"
        ? entry.path
        : parentPath(entry.path);
  }
  function extendSelection(row: HTMLButtonElement, range: boolean) {
    const path = row.dataset.projectPath!;
    const rows = localRows();
    const from = rows.findIndex(
      (item) => item.dataset.projectPath === (anchor.current || selected),
    );
    const to = rows.indexOf(row);
    let paths: Set<string>;
    if (range && from >= 0) {
      paths = new Set(
        rows
          .slice(Math.min(from, to), Math.max(from, to) + 1)
          .map((item) => item.dataset.projectPath!),
      );
      anchor.current = rows[from].dataset.projectPath!;
    } else {
      paths = new Set(
        multiple.size ? multiple : selected && from >= 0 ? [selected] : [],
      );
      if (paths.has(path)) paths.delete(path);
      else paths.add(path);
      anchor.current = path;
    }
    const current = paths.has(path)
      ? row
      : rows.find((item) => paths.has(item.dataset.projectPath!));
    const entry = current && rowEntry(current);
    select(entry?.path || "", entry?.kind !== "file", true);
    setMultiple(paths.size > 1 ? paths : new Set());
    keepSelection.current = true;
    (current ?? treeRef.current)?.focus();
    keepSelection.current = false;
  }
  function fileCommand(
    action: "copy-path" | "copy" | "cut" | "duplicate",
    entry: ProjectTreeEntry,
  ) {
    if (movingRef.current || creatingRef.current) return;
    const items = selectionFor(entry);
    if (action === "copy-path") {
      void writeClipboardText(items.map((item) => item.path).join("\n")).then(
        () =>
          onNotify(
            items.length > 1 ? "Пути скопированы" : "Путь скопирован",
            "success",
          ),
        () => onNotify("Не удалось скопировать путь", "error"),
      );
      return;
    }
    const entries = topLevelEntries(items);
    if (
      entries.some(
        (item) => locked(item.path) || isDedicatedJupyterFolder(item.path),
      )
    ) {
      onNotify(
        "Выбранные объекты сейчас недоступны для этой операции.",
        "info",
      );
      return;
    }
    if (action !== "cut" && !entries.every(canCopy)) {
      onNotify("Копировать можно текстовые файлы проекта до 2 МиБ.", "info");
      return;
    }
    if (action === "duplicate") void transfer({ action: "copy", entries });
    else if (action === "copy" || onMoveFile) {
      setClipboard({ action, entries });
      if (multiple.size) {
        setMultiple(new Set());
        rememberSelection(entry.path, destinationFor(entry));
      }
    }
  }
  function revealLocal(path: string, folder = false) {
    onClearFilter?.();
    select(path, folder);
    const parents = ancestors(folder ? path : parentPath(path));
    setExpanded((previous) => new Set([...previous, ...parents]));
    for (const folder of ["", ...parents]) {
      if (!requests.current.has(folder)) void load(folder);
    }
    pendingTreeFocus.current = true;
  }
  async function revealActive() {
    const current = activeFile?.();
    const sequence = ++revealSequence.current;
    if (!current) {
      onNotify("У активной вкладки нет файла в проводнике.", "info");
      return;
    }
    try {
      if ("path" in current && current.remote) {
        if (!notebookFolder || !remoteConnected) {
          onNotify("Каталог Jupyter недоступен.", "info");
          return;
        }
        onClearFilter?.();
        select("", true);
        const parents = ancestors(notebookFolder);
        setExpanded((previous) => new Set([...previous, ...parents]));
        parents.forEach(loadIfNeeded);
        setRemoteReveal({ path: current.path, sequence });
        return;
      }
      const path =
        "path" in current
          ? current.path
          : (
              await api<{ path: string | null }>(
                `/api/project/document-path?id=${encodeURIComponent(current.documentId)}`,
              )
            ).path;
      if (!mounted.current || sequence !== revealSequence.current) return;
      if (path) revealLocal(path);
      else onNotify("У документа нет файла в проекте.", "info");
    } catch (error) {
      if (mounted.current) onNotify((error as Error).message, "error");
    }
  }
  function collapseAll() {
    onClearFilter?.();
    select("", true);
    setExpanded(new Set());
    treeRef.current?.focus();
  }

  useEffect(() => {
    if (
      !pendingTreeFocus.current ||
      operation ||
      moving ||
      renaming ||
      creatingIn !== null
    )
      return;
    const target = selectedRow();
    if (
      target ||
      !selected ||
      !Object.values(directories).some((state) => state.loading)
    ) {
      pendingTreeFocus.current = false;
      (target || treeRef.current)?.focus();
      target?.scrollIntoView?.({ block: "nearest" });
    }
  }, [
    directories,
    selected,
    operation,
    moving,
    renaming,
    creatingIn,
    search,
    expanded,
  ]);

  function focusRename() {
    if (!renaming) return;
    renameInput.current?.focus();
    renameInput.current?.setSelectionRange(0, nameEnd(renaming));
  }
  useEffect(focusRename, [renaming]);
  useEffect(() => {
    if (renameError && !moving) renameInput.current?.focus();
  }, [renameError, moving]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (creatingIn !== null) nameInput.current?.focus();
  }, [creatingIn, creating]);

  function select(path: string, isDirectory: boolean, extend = false) {
    if (keepSelection.current) return;
    setRemoteSelected(false);
    if (!extend) {
      anchor.current = path;
      if (multiple.size) setMultiple(new Set());
    }
    pendingTreeFocus.current = false;
    revealSequence.current++;
    setRemoteReveal(undefined);
    selectionRevision.current++;
    if (creatingIn !== null && !creatingRef.current) cancelCreate();
    if (renaming && renaming.path !== path && !movingRef.current)
      setRenaming(null);
    openRequest.current?.abort();
    setOpening("");
    rememberSelection(
      path,
      isDirectory ? path : path.slice(0, Math.max(0, path.lastIndexOf("/"))),
    );
  }

  function startCreate(
    kind: "file" | "directory" = "file",
    parent = selectedDirectory,
  ) {
    if (movingRef.current || isJupyterOnlyDirectory(parent)) return;
    if (multiple.size) setMultiple(new Set());
    setRenaming(null);
    if (creatingIn !== null) {
      nameInput.current?.focus();
      return;
    }
    openRequest.current?.abort();
    setOpening("");
    onClearFilter?.();
    const next = new Set(expanded);
    const segments = parent.split("/").filter(Boolean);
    for (let index = 0; index < segments.length; index++) {
      const path = segments.slice(0, index + 1).join("/");
      next.add(path);
      loadIfNeeded(path);
    }
    setExpanded(next);
    setNewName("");
    setCreateError("");
    setCreateKind(kind);
    setCreatingIn(parent);
  }

  function cancelCreate(restore = false) {
    if (creatingRef.current) return;
    if (restore) pendingTreeFocus.current = true;
    setCreatingIn(null);
    setCreateError("");
  }

  async function createFile() {
    if (creatingIn === null || creatingRef.current) return;
    if (
      !newName.trim() ||
      newName === "." ||
      newName === ".." ||
      /[/\\\u0000-\u001f\u007f]/.test(newName)
    ) {
      setCreateError(
        createKind === "directory"
          ? "Введите имя папки без разделителей пути"
          : "Введите имя файла без разделителей пути, например notes.md",
      );
      nameInput.current?.focus();
      return;
    }
    const directory = creatingIn;
    const selectionAtStart = selectionRevision.current;
    creatingRef.current = true;
    setCreating(true);
    setCreateError("");
    try {
      const file = await api<ProjectTextFile | ProjectTreeEntry>(
        `/api/project/${createKind}`,
        {
          method: "POST",
          body: JSON.stringify({ directory, name: newName }),
        },
      );
      if (!mounted.current) return;
      setCreatingIn(null);
      void load(directory);
      if (selectionRevision.current === selectionAtStart) {
        rememberSelection(
          file.path,
          createKind === "directory" ? file.path : directory,
        );
        if (createKind === "file") {
          if (projectDocumentFileKind(file.path) && onOpenDocument)
            await open(file.path, "append");
          else onOpenFile(file as ProjectTextFile, true);
        } else {
          pendingTreeFocus.current = true;
          setExpanded((current) => new Set([...current, file.path]));
          void load(file.path);
        }
      } else
        onNotify(
          `${createKind === "directory" ? "Папка" : "Файл"} ${file.name} ${createKind === "directory" ? "создана" : "создан"}`,
          "success",
        );
    } catch (error) {
      if (mounted.current) setCreateError((error as Error).message);
    } finally {
      creatingRef.current = false;
      if (mounted.current) setCreating(false);
    }
  }

  function newFileRow(path: string, level: number) {
    if (creatingIn !== path) return null;
    const folder = createKind === "directory";
    return (
      <form
        className="project-create-file"
        noValidate
        onContextMenu={(event) => event.stopPropagation()}
        aria-label={`${folder ? "Новая папка" : "Новый файл"}: ${path || "корень проекта"}`}
        style={{ paddingLeft: 12 + (level - 1) * 14 + 18 }}
        onSubmit={(event) => {
          event.preventDefault();
          void createFile();
        }}
      >
        <div className="project-create-row">
          {folder ? (
            <Folder size={15} aria-hidden="true" />
          ) : (
            <FileText size={15} aria-hidden="true" />
          )}
          <input
            ref={nameInput}
            aria-label={folder ? "Имя новой папки" : "Имя нового файла"}
            placeholder={folder ? "имя папки" : "имя.ext"}
            value={newName}
            autoComplete="off"
            autoFocus
            autoCapitalize="off"
            spellCheck={false}
            disabled={creating}
            aria-invalid={!!createError}
            aria-describedby={createError ? "project-create-error" : undefined}
            onChange={(event) => {
              setNewName(event.target.value);
              setCreateError("");
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") {
                event.preventDefault();
                cancelCreate(true);
              }
              if (event.key === "Enter" && event.nativeEvent.isComposing)
                event.preventDefault();
            }}
          />
          <IconButton
            label={
              folder
                ? "Создать папку с этим именем"
                : "Создать файл с этим именем"
            }
            onClick={() => void createFile()}
            data-shortcut="Enter"
            disabled={creating}
          >
            {creating ? <span aria-hidden="true">…</span> : <Check size={13} />}
          </IconButton>
          <IconButton
            label={
              folder ? "Отменить создание папки" : "Отменить создание файла"
            }
            onClick={() => cancelCreate(true)}
            data-shortcut="Escape"
            disabled={creating}
          >
            <X size={13} />
          </IconButton>
        </div>
        {createError && (
          <p
            id="project-create-error"
            className="project-create-error"
            role="alert"
          >
            {createError}
          </p>
        )}
      </form>
    );
  }

  function cancelRename() {
    if (movingRef.current) return;
    setRenaming(null);
    setRenameError("");
    pendingTreeFocus.current = true;
  }

  async function submitRename() {
    if (!renaming || movingRef.current || locked(renaming.path)) return;
    if (
      !renameName.trim() ||
      renameName === "." ||
      renameName === ".." ||
      /[/\\\u0000-\u001f\u007f]/.test(renameName)
    ) {
      setRenameError("Введите имя без разделителей пути");
      renameInput.current?.focus();
      return;
    }
    if (renameName === renaming.name) {
      cancelRename();
      return;
    }
    setRenameError("");
    try {
      await mutateEntries(
        [renaming],
        "move",
        parentPath(renaming.path),
        renameName,
      );
      if (mounted.current) {
        setRenaming(null);
        pendingTreeFocus.current = true;
      }
    } catch (error) {
      if (mounted.current) setRenameError((error as Error).message);
    }
  }

  function renameRow(entry: ProjectTreeEntry, level: number, fullPath = false) {
    const folder = entry.kind === "directory";
    const work = lockAt(entry.path);
    const Icon = folder ? Folder : /\.sql$/i.test(entry.name) ? Code : FileText;
    return (
      <form
        key={entry.path}
        role="treeitem"
        aria-label={entry.name}
        aria-level={level}
        aria-selected={selected === entry.path}
        aria-expanded={folder ? expanded.has(entry.path) : undefined}
        aria-busy={!!moving}
        title={entry.path}
        className="project-rename-file selected"
        style={{
          paddingLeft: 12 + (level - 1) * 14 + (folder || fullPath ? 0 : 18),
        }}
        noValidate
        onContextMenu={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          void submitRename();
        }}
      >
        <div className="project-create-row">
          {folder && (
            <CaretRight
              size={12}
              className={expanded.has(entry.path) ? "expanded" : ""}
              aria-hidden="true"
            />
          )}
          <Icon size={15} aria-hidden="true" />
          <input
            ref={renameInput}
            aria-label="Новое имя"
            value={renameName}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            disabled={!!moving}
            readOnly={!!work}
            aria-invalid={!!renameError}
            aria-describedby={work || renameError ? "project-rename-error" : undefined}
            onChange={(event) => {
              setRenameName(event.target.value);
              setRenameError("");
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") {
                event.preventDefault();
                cancelRename();
              }
              if (event.key === "Enter") {
                event.preventDefault();
                if (!event.nativeEvent.isComposing) void submitRename();
              }
            }}
          />
          <IconButton
            label="Применить имя"
            data-shortcut="Enter"
            onClick={() => void submitRename()}
            disabled={!!moving || !!work}
          >
            {moving ? <span aria-hidden="true">…</span> : <Check size={13} />}
          </IconButton>
          <IconButton
            label="Отменить переименование"
            data-shortcut="Escape"
            onClick={cancelRename}
            disabled={!!moving}
          >
            <X size={13} />
          </IconButton>
        </div>
        {work ? (
          <p id="project-rename-error" role="status">{workTitle(work)}</p>
        ) : renameError && (
          <p
            id="project-rename-error"
            className="project-create-error"
            role="alert"
          >
            {renameError}
          </p>
        )}
      </form>
    );
  }

  async function load(path: string) {
    requests.current.get(path)?.abort();
    const controller = new AbortController();
    requests.current.set(path, controller);
    const version = generation.current;
    setDirectories((state) => ({
      ...state,
      [path]: { ...state[path], loading: true, error: undefined },
    }));
    try {
      const tree = await api<ProjectTree>(
        `/api/project/tree?path=${encodeURIComponent(path)}`,
        { signal: controller.signal },
      );
      if (!controller.signal.aborted && version === generation.current) {
        const kinds = new Map(
          tree.entries.map((entry) => [entry.path, entry.kind]),
        );
        const prefix = path ? path + "/" : "";
        const missing = (
          candidate: string,
          expected: ProjectTreeEntry["kind"] = "directory",
        ) => {
          if (candidate === path || !candidate.startsWith(prefix)) return false;
          const end = candidate.indexOf("/", prefix.length);
          const child = end < 0 ? candidate : candidate.slice(0, end);
          const kind = kinds.get(child);
          return kind
            ? kind !== (end < 0 ? expected : "directory")
            : !tree.truncated;
        };
        const removed = discardListings(missing);
        discardExpansion(missing);
        listings.set(path, tree);
        setSelection((current) =>
          missing(
            current.selected,
            current.selected === current.selectedDirectory
              ? "directory"
              : "file",
          )
            ? { selected: path, selectedDirectory: path }
            : current,
        );
        setDirectories((state) => {
          const next = { ...state, [path]: { tree } };
          for (const key of removed) delete next[key];
          return next;
        });
      }
    } catch (error) {
      if (!controller.signal.aborted && version === generation.current) {
        const failure =
          error instanceof Error ? error : new Error(String(error));
        const { status, code } = failure as Partial<ApiRequestError>;
        const target =
          code === "WORKSPACE_CHANGED" || code === "INSTANCE_CHANGED"
            ? ""
            : path;
        const invalidate =
          !!status && status < 500 && status !== 408 && status !== 429;
        const removed = invalidate
          ? discardListings((candidate) => !target || within(candidate, target))
          : [];
        const tree = listings.get(target);
        if (invalidate) {
          const parent = target.slice(0, Math.max(0, target.lastIndexOf("/")));
          discardExpansion(
            (key) => key !== target && (!target || within(key, target)),
          );
          setSelection((current) =>
            !target || within(current.selected, target)
              ? { selected: parent, selectedDirectory: parent }
              : current,
          );
        }
        setDirectories((state) => {
          const next = { ...state };
          for (const key of removed) delete next[key];
          next[target] = { tree, stale: true, error: failure };
          return next;
        });
      }
    } finally {
      if (requests.current.get(path) === controller)
        requests.current.delete(path);
    }
  }

  function discardListings(matches: (path: string) => boolean) {
    const removed = new Set<string>();
    for (const path of listings.keys()) {
      if (!matches(path)) continue;
      listings.delete(path);
      removed.add(path);
    }
    // A child response can arrive after its parent reported the folder gone.
    for (const [path, controller] of requests.current) {
      if (!matches(path)) continue;
      controller.abort();
      requests.current.delete(path);
      removed.add(path);
    }
    return removed;
  }

  function discardExpansion(matches: (path: string) => boolean) {
    setExpanded((current) => {
      let next: Set<string> | undefined;
      for (const path of current) {
        if (!matches(path)) continue;
        next ??= new Set(current);
        next.delete(path);
      }
      return next ?? current;
    });
  }

  function loadIfNeeded(path: string) {
    const state = directories[path];
    if ((!state?.tree || state.stale) && !requests.current.has(path))
      void load(path);
  }

  useEffect(() => {
    if (!revealNotebookMount) return;
    const controller = new AbortController();
    void api<{ notebook: string }>("/api/project/document-folders", {
      signal: controller.signal,
    })
      .then(({ notebook }) => {
        if (controller.signal.aborted || !notebook) return;
        const parents = notebook
          .split("/")
          .map((_, index, parts) => parts.slice(0, index + 1).join("/"));
        setExpanded((previous) => new Set([...previous, ...parents]));
        parents.forEach((path) => void load(path));
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) onNotify(error.message, "error");
      });
    return () => controller.abort();
  }, [revealNotebookMount]);

  useEffect(() => {
    if (!movingRef.current) {
      // Closed folders keep their last snapshot until they are opened and revalidated.
      setDirectories(cachedDirectories(listings));
      void load("");
      expanded.forEach((path) => void load(path));
    }
    return () => {
      generation.current++;
      requests.current.forEach((request) => request.abort());
      requests.current.clear();
    };
  }, [revision]);
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify([...expanded]));
    } catch {}
  }, [storageKey, expanded]);
  useEffect(
    () => () => {
      openRequest.current?.abort();
      for (const controller of addedOpens.current) controller.abort();
      addedOpens.current.clear();
    },
    [workspaceId],
  );

  useLayoutEffect(() => {
    setMultiple(new Set());
    anchor.current = "";
    setSearchResult({ files: [], truncated: false, loading: !!search });
  }, [workspaceId, search]);

  useEffect(() => {
    if (!search) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void api<SearchState>(
        `/api/project/files?q=${encodeURIComponent(search)}&explorer=1`,
        { signal: controller.signal },
      )
        .then((result) => {
          if (!controller.signal.aborted) setSearchResult(result);
        })
        .catch((error: Error) => {
          if (!controller.signal.aborted)
            setSearchResult({
              files: [],
              truncated: false,
              error: error.message,
            });
        });
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [workspaceId, search, revision]);

  function toggle(path: string) {
    select(path, true);
    const next = new Set(expanded);
    if (next.has(path)) next.delete(path);
    else {
      next.add(path);
      loadIfNeeded(path);
    }
    setExpanded(next);
  }

  function documentAt(path: string) {
    const parent = path.slice(0, Math.max(0, path.lastIndexOf("/")));
    return (
      directories[parent]?.tree?.entries.find((entry) => entry.path === path)
        ?.document ?? searchResult.documents?.[path]
    );
  }

  async function open(path: string, mode: "replace" | "append" | "beside") {
    if (multiple.size) setMultiple(new Set());
    anchor.current = path;
    if (renaming && !movingRef.current) setRenaming(null);
    const selectedAt = ++selectionRevision.current;
    const controller = new AbortController();
    if (mode === "replace") {
      openRequest.current?.abort();
      openRequest.current = controller;
    } else {
      addedOpens.current.add(controller);
    }
    rememberSelection(path, path.slice(0, Math.max(0, path.lastIndexOf("/"))));
    setOpening(path);
    try {
      let document = documentAt(path);
      if (document?.kind === "query" || isSqlProjectFile(path))
        prepareSqlEditor();
      if (!document && onOpenDocument && projectDocumentFileKind(path)) {
        const resolved = await api<{ document: ProjectDocumentRef | null }>(
          "/api/project/document/open",
          {
            method: "POST",
            body: JSON.stringify({ path }),
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted) return;
        document = resolved.document ?? undefined;
      }
      if (document && onOpenDocument) {
        await onOpenDocument(
          document,
          mode === "beside",
          controller.signal,
          mode !== "replace",
        );
        return;
      }
      if (
        onOpenSource &&
        path.startsWith(exportFolder + "/") &&
        /\.parquet$/i.test(path)
      ) {
        const table = await api<{ schema: string; name: string }>(
          `/api/connections/${LOCAL_DUCKDB_ID}/local-table?path=${encodeURIComponent(path)}`,
          { signal: controller.signal },
        );
        if (!controller.signal.aborted)
          onOpenSource(
            { connectionId: LOCAL_DUCKDB_ID, sql: localTableSql(table) },
            mode !== "replace",
          );
        return;
      }
      const file = await api<ProjectTextFile>(
        `/api/project/file?path=${encodeURIComponent(path)}`,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (mode === "beside") onOpenFileBeside?.(file);
      else onOpenFile(file, mode === "append");
    } catch (error) {
      if (!controller.signal.aborted)
        onNotify((error as Error).message, "error");
    } finally {
      addedOpens.current.delete(controller);
      if (openRequest.current === controller) openRequest.current = null;
      if (
        !controller.signal.aborted &&
        selectedAt === selectionRevision.current
      )
        setOpening("");
    }
  }

  // Some browser menus dispatch clipboard events without a preceding keydown.
  // Use only the in-project selection, never clipboard text as a file path.
  function clipboardEvent(event: React.ClipboardEvent<HTMLDivElement>) {
    const source = event.target as HTMLElement;
    const row = source.closest<HTMLElement>("button[data-project-path]");
    if (!row && source !== event.currentTarget) return;
    if (event.type === "paste" ? !clipboard : !row) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.type === "paste" && clipboard) {
      const destination = row ? destinationFor(rowEntry(row)) : "";
      if (allowPaste(destination)) void transfer(clipboard, destination);
    } else if (row)
      fileCommand(event.type === "copy" ? "copy" : "cut", rowEntry(row));
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const source = event.target as HTMLElement;
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      source.closest("input,textarea,form,[contenteditable=true]")
    )
      return;
    const target = source.closest<HTMLButtonElement>("button[role=treeitem]");
    if (!target && source !== event.currentTarget) return;
    const local = target?.dataset.projectPath ? target : undefined;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.code?.startsWith("Key")
      ? event.code.slice(3).toLowerCase()
      : event.key.toLowerCase();
    const handle = (run: () => void) => {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) run();
    };
    if (
      event.key === "ContextMenu" ||
      (event.key === "F10" && event.shiftKey)
    ) {
      const row = target ?? event.currentTarget;
      return handle(() => openTreeMenu(row));
    }
    if (event.key === "Escape")
      return handle(() => {
        if (multiple.size && local)
          select(
            local.dataset.projectPath!,
            local.hasAttribute("aria-expanded"),
          );
        else if (clipboard) setClipboard(undefined);
        else if (search) {
          onClearFilter?.();
          event.currentTarget.focus();
        } else {
          select("", true);
          event.currentTarget.focus();
        }
      });
    if (local && event.key === "F2")
      return handle(() => beginOperation(rowEntry(local), "rename"));
    if (
      local &&
      !event.altKey &&
      !event.shiftKey &&
      ((!mod && event.key === "Delete") ||
        (event.metaKey && event.key === "Backspace"))
    )
      return handle(() => beginOperation(rowEntry(local), "delete"));
    if ((local || !target) && mod && !event.altKey) {
      if (!event.shiftKey && key === "v" && clipboard)
        return handle(() => {
          const directory = local ? destinationFor(rowEntry(local)) : "";
          if (allowPaste(directory)) void transfer(clipboard, directory);
        });
      if (local && key === "c")
        return handle(() =>
          fileCommand(event.shiftKey ? "copy-path" : "copy", rowEntry(local)),
        );
      if (local && !event.shiftKey && (key === "x" || key === "d"))
        return handle(() =>
          fileCommand(key === "x" ? "cut" : "duplicate", rowEntry(local)),
        );
    }
    if (
      mod ||
      event.altKey ||
      ![
        "ArrowDown",
        "ArrowUp",
        "ArrowLeft",
        "ArrowRight",
        "Home",
        "End",
      ].includes(event.key)
    )
      return;
    const items = treeRows(event.currentTarget);
    const index = target ? items.indexOf(target) : -1;
    let next: HTMLButtonElement | undefined;
    if (event.key === "ArrowDown")
      next = items[Math.min(index + 1, items.length - 1)];
    else if (event.key === "ArrowUp")
      next = index < 0 ? items.at(-1) : items[Math.max(0, index - 1)];
    else if (event.key === "Home") next = items[0];
    else if (event.key === "End") next = items.at(-1);
    else if (event.key === "ArrowRight" && target) {
      if (target.getAttribute("aria-expanded") === "false") target.click();
      else if (target.getAttribute("aria-expanded") === "true") {
        const candidate = items[index + 1];
        if (
          candidate &&
          Number(candidate.getAttribute("aria-level")) >
            Number(target.getAttribute("aria-level"))
        )
          next = candidate;
      }
    } else if (event.key === "ArrowLeft" && target) {
      if (target.getAttribute("aria-expanded") === "true") target.click();
      else {
        const level = Number(target.getAttribute("aria-level"));
        next = items
          .slice(0, index)
          .reverse()
          .find((item) => Number(item.getAttribute("aria-level")) < level);
      }
    }
    event.preventDefault();
    if (event.shiftKey && local && next?.dataset.projectPath)
      extendSelection(next, true);
    else if (next) {
      if (multiple.size && next.dataset.projectPath)
        select(next.dataset.projectPath, next.hasAttribute("aria-expanded"));
      next.focus();
    }
  }

  function clearDrag() {
    draggedFileRef.current = null;
    dragEntries.current = [];
    setDraggedFile(null);
    setRemoteDrag(undefined);
    setDropPath(null);
  }

  async function downloadToProject({ connectionId, path }: JupyterFileTarget, directory: string) {
    const selectionAtStart = selectionRevision.current;
    const progress = setTimeout(() => {
      if (mounted.current) onNotify(`Скачивание «${path.split("/").at(-1)}» из Jupyter…`, "info");
    }, 750);
    try {
      const file = await api<{ path: string; name: string }>(
        connectionPath(connectionId) + "/files/download",
        { method: "POST", body: JSON.stringify({ path, directory }) },
      );
      if (!mounted.current) return;
      void load(directory);
      if (selectionAtStart === selectionRevision.current && search === latestSearch.current)
        revealLocal(file.path);
      onNotify(`Скачано из Jupyter в «${file.path}»`, "success");
    } catch (error) {
      if (mounted.current) onNotify((error as Error).message, "error");
    } finally {
      clearTimeout(progress);
    }
  }

  function refreshTree(nextExpanded: Set<string>) {
    generation.current++;
    requests.current.forEach((request) => request.abort());
    requests.current.clear();
    setDirectories(cachedDirectories(listings));
    setExpanded(nextExpanded);
    void load("");
    nextExpanded.forEach((path) => void load(path));
  }
  async function mutateEntries(
    entries: ProjectTreeEntry[],
    action: "move" | "copy" | "delete",
    directory?: string,
    name?: string,
    originalSelection?: number,
  ) {
    if (
      movingRef.current ||
      creatingRef.current ||
      (action === "move" && !onMoveFile) ||
      (action === "delete" && !onDeleteFile)
    )
      throw new Error("Дождитесь завершения операции");
    const operations = entries.filter(
      (entry) =>
        action !== "move" || !!name || parentPath(entry.path) !== directory,
    );
    if (!operations.length) return;
    if (
      operations.some(
        (entry) => isDedicatedJupyterFolder(entry.path) || locked(entry.path),
      )
    )
      throw new Error("Один из объектов сейчас недоступен для этой операции.");
    if (
      !name &&
      operations.some(
        (entry) =>
          isJupyterOnlyDirectory(directory ?? parentPath(entry.path)) &&
          (action === "copy" || !entry.document),
      )
    )
      throw new Error("Папка подключена к Jupyter. Выберите локальную папку.");
    if (
      action === "move" &&
      directory &&
      operations.some((entry) => within(directory, entry.path))
    )
      throw new Error("Нельзя переместить папку внутрь себя.");
    const selectionAtStart = originalSelection ?? selectionRevision.current;
    movingRef.current = true;
    setMoving(operations[0].path);
    if (action !== "delete") {
      openRequest.current?.abort();
      setOpening("");
      cancelCreate();
    }
    const done: Array<{
      from: string;
      path: string;
      name: string;
      folder: boolean;
    }> = [];
    const occupied = new Map<string, Set<string>>();
    let nextExpanded = new Set(expanded);
    let failure: string | undefined;
    try {
      // The editor updates draft identities and history on each successful move.
      // Stop at the first failure and never resubmit a completed deletion.
      for (const entry of operations) {
        if (!mounted.current) break;
        const path = entry.path;
        const destination = directory ?? parentPath(path);
        let result;
        if (action === "delete") {
          await onDeleteFile!({
            path, expectedKind: entry.kind,
            ...(entry.updatedAt ? { expectedUpdatedAt: entry.updatedAt } : {}),
          });
          result = { path: parentPath(path), name: entry.name };
          nextExpanded = new Set(
            [...nextExpanded].filter((folder) => !within(folder, path)),
          );
        } else if (action === "move") {
          const moved = await onMoveFile!({
            path,
            directory: destination,
            ...(name ? { name } : {}),
          });
          nextExpanded = new Set(
            [...nextExpanded].map((folder) =>
              within(folder, moved.from)
                ? moved.path + folder.slice(moved.from.length)
                : folder,
            ),
          );
          result = moved;
        } else {
          const names =
            occupied.get(destination) ??
            new Set(
              listings.get(destination)?.entries.map((item) => item.name),
            );
          occupied.set(destination, names);
          result = await copyFile(entry, destination, names);
        }
        ancestors(destination).forEach((folder) => nextExpanded.add(folder));
        done.push({
          from: path,
          path: result.path,
          name: result.name,
          folder: entry.kind === "directory",
        });
      }
    } catch (error) {
      if (!done.length) throw error;
      failure = (error as Error).message;
    } finally {
      movingRef.current = false;
      if (mounted.current) setMoving(null);
    }
    if (!done.length) return;
    // Keep unrelated rows and the remote mount in place while folders refresh.
    if (action !== "copy") {
      const removed = new Set(done.map((item) => item.from));
      for (const [path, tree] of listings) {
        if (done.some((item) => item.folder && within(path, item.from)))
          listings.delete(path);
        else if (tree.entries.some((entry) => removed.has(entry.path))) {
          listings.set(path, {
            ...tree,
            entries: tree.entries.filter((entry) => !removed.has(entry.path)),
          });
        }
      }
    }
    if (!mounted.current) return;
    if (action !== "copy") {
      setClipboard((previous) => {
        if (!previous) return;
        const remaining = previous.entries.filter(
          (item) => !done.some((change) => within(item.path, change.from)),
        );
        return remaining.length
          ? { ...previous, entries: remaining }
          : undefined;
      });
    }
    const last = done.at(-1)!;
    if (
      selectionAtStart === selectionRevision.current &&
      (action !== "delete" || treeRef.current?.contains(document.activeElement)) &&
      search === latestSearch.current
    ) {
      onClearFilter?.();
      anchor.current = last.path;
      setMultiple(new Set());
      rememberSelection(
        last.path,
        last.folder || action === "delete" ? last.path : parentPath(last.path),
      );
      pendingTreeFocus.current = true;
    }
    refreshTree(nextExpanded);
    if (failure) {
      onNotify(
        `Выполнено ${done.length} из ${operations.length}. Остановка на «${operations[done.length].name}». ${failure}`,
        "error",
      );
    } else if (done.length > 1) {
      const verb =
        action === "move"
          ? "Перемещено"
          : action === "delete"
            ? "Удалено"
            : "Скопировано";
      onNotify(`${verb} объектов: ${done.length}`, "success");
    } else if (action === "copy") {
      onNotify(`Создана копия «${last.name}»`, "success");
    } else if (name || action === "delete") {
      onNotify(
        last.folder
          ? `Папка ${last.name} ${name ? "переименована" : "удалена"}`
          : `Файл ${last.name} ${name ? "переименован" : "удалён"}`,
        "success",
      );
    }
  }

  async function transfer(data: FileClipboard, directory?: string) {
    try {
      await mutateEntries(
        data.entries,
        data.action === "cut" ? "move" : "copy",
        directory,
      );
    } catch (error) {
      if (mounted.current) {
        onNotify((error as Error).message, "error");
        restoreTreeFocus();
      }
    }
  }

  async function confirmOperation(
    current: ProjectFileOperation,
    value: string,
  ) {
    await mutateEntries(
      current.entries ?? [current.entry],
      current.action,
      value,
    );
  }

  function isTreeBackground(target: EventTarget) {
    return (
      target instanceof Element &&
      // React also bubbles clicks from the remote file menu's portal.
      !!treeRef.current?.contains(target) &&
      !target.closest(
        '[role="treeitem"], .project-create-file, .jupyter-directory, button, input',
      )
    );
  }

  function dropTarget(directory: string | typeof browserDownload) {
    const accepts = (event: DragEvent<HTMLElement>) => {
      if (directory === browserDownload) return !!remoteDrag;
      if (movingRef.current || creatingRef.current || renaming ||
          (directory === "" && !isTreeBackground(event.target))) return false;
      if (remoteDrag) return !isJupyterOnlyDirectory(directory);
      return (
        !!draggedFileRef.current &&
        (!isJupyterOnlyDirectory(directory) ||
          dragEntries.current.every((entry) => !!entry.document)) &&
        canPaste({ action: "cut", entries: dragEntries.current }, directory)
      );
    };
    const preview = (event: DragEvent<HTMLElement>) => {
      event.stopPropagation();
      if (!accepts(event)) {
        setDropPath(null);
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = remoteDrag ? "copy" : "move";
      setDropPath(directory);
    };
    return {
      onDragEnter: preview,
      onDragOver: preview,
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        event.stopPropagation();
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setDropPath(null);
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        event.stopPropagation();
        if (!accepts(event)) return;
        event.preventDefault();
        if (remoteDrag) {
          const file = readCatalogDrag(event.dataTransfer, workspaceId);
          clearDrag();
          if (!file || file.kind === "project" || file.connectionId !== remoteDrag.connectionId ||
              file.path !== remoteDrag.path) return;
          if (directory === browserDownload) event.currentTarget.click();
          else void downloadToProject(file, directory);
          return;
        }
        if (directory === browserDownload) return;
        const entries = dragEntries.current;
        clearDrag();
        void transfer({ action: "cut", entries }, directory);
      },
    };
  }

  const cut = new Set(
    clipboard?.action === "cut"
      ? clipboard.entries.map((entry) => entry.path)
      : [],
  );
  function rowProps(path: string) {
    return {
      "data-project-path": path,
      "data-cut": cut.has(path) || undefined,
      "aria-selected": selected === path || multiple.has(path),
      tabIndex: -1,
      onFocus: (event: React.FocusEvent<HTMLButtonElement>) => {
        if (!multiple.has(path))
          select(path, event.currentTarget.hasAttribute("aria-expanded"));
      },
    };
  }
  function moreButton(name: string) {
    return (
      <IconButton
        tabIndex={-1}
        className="project-row-more"
        data-shortcut="Shift+F10"
        label={`Действия с ${name}`}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          const row = event.currentTarget.previousElementSibling;
          if (row instanceof HTMLButtonElement) openTreeMenu(row);
        }}
      >
        <DotsThree size={15} weight="bold" />
      </IconButton>
    );
  }
  function fileRow(entry: ProjectTreeEntry, level: number, fullPath = false) {
    const { path, name, document } = entry;
    const folder = entry.kind === "directory";
    if (renaming?.path === path) return renameRow(renaming, level, fullPath);
    const displayName = !folder && projectDocumentFileKind(name)
      ? name.slice(0, nameEnd(entry))
      : name;
    const iconKind = fileIconKind(entry);
    const Icon = folder
      ? Folder
      : iconKind
        ? documentIcons[iconKind]
        : /\.(md|markdown)$/i.test(name)
          ? FileMd
          : /\.(csv|tsv)$/i.test(name)
            ? FileCsv
            : /\.(json|py|js|ts|sh|yaml|yml|toml)$/i.test(name)
              ? FileCode
              : FileText;
    const work = fileWork.file(path, document);
    return (
      <div key={path} role="none" className="project-entry">
        <button
          type="button"
          role="treeitem"
          aria-level={level}
          {...(showModified && !fullPath && fileRowLabel(displayName, entry.updatedAt))}
          aria-expanded={folder ? false : undefined}
          {...(folder ? dropTarget(path) : {})}
          {...rowProps(path)}
          aria-busy={opening === path}
          disabled={moving === path}
          draggable={
            !moving && !creating && !renaming && !fileWork.folders.has(path) && !isDedicatedJupyterFolder(path)
          }
          onDragStart={(event) => {
            const entries = selectionFor(entry);
            if (movingRef.current || creatingRef.current || renaming ||
                ((folder || entries.length > 1) && entries.some(item => locked(item.path)))) {
              event.preventDefault();
              return;
            }
            if (onMoveFile && !work) {
              dragEntries.current = topLevelEntries(entries);
              draggedFileRef.current = path;
              setDraggedFile(path);
              event.dataTransfer.setData(
                "application/x-miracle-project-file",
                path,
              );
            }
            if (folder || dragEntries.current.length > 1) {
              event.dataTransfer.effectAllowed = "move";
              return;
            }
            startCatalogDrag(event.dataTransfer, workspaceId, {
              kind: "project",
              path,
            });
          }}
          title={work ? path + "\n" + workTitle(work) : path}
          className={`project-file-row ${selected === path || multiple.has(path) ? "selected" : ""}${work ? " agent-work-active" : ""}${dropPath === path ? " project-drop-active" : ""}`}
          style={{ ...workStyle(work), paddingLeft: 12 + (level - 1) * 14 + (fullPath ? 0 : 18) }}
          onContextMenu={(event) => contextTarget(entry, event.currentTarget)}
          {...(folder
            ? { onClick: () => revealLocal(path, true) }
            : fileOpenEvents(
                (append) => void open(path, append ? "append" : "replace"),
              ))}
        >
          <Icon size={15} data-document-kind={iconKind} aria-hidden="true" />
          <span className="project-file-name">
            {fullPath ? (
              <SearchHighlight
                text={displayName}
                query={search}
                searchText={path}
                textOffset={path.length - name.length}
              />
            ) : (
              displayName
            )}
            {fullPath && path.includes("/") && (
              <small>
                <SearchHighlight
                  text={parentPath(path)}
                  query={search}
                  searchText={path}
                />
              </small>
            )}
          </span>
          {remoteConnected &&
            notebookFolder &&
            within(path, notebookFolder) && (
              <span className="project-file-origin">Проект</span>
            )}
          {folder ? <FolderOwners owners={fileWork.folders.get(path)} /> : <AgentFileLock work={work} />}
          {showModified && !fullPath && <ModifiedTime value={entry.updatedAt} />}
          {opening === path && (
            <span className="project-file-loading" aria-hidden="true">
              …
            </span>
          )}
        </button>
        {moreButton(displayName)}
      </div>
    );
  }

  function directory(path: string, level: number, jupyterMount = false) {
    const state = directories[path];
    const connectedNotebookBranch =
      remoteConnected &&
      (jupyterMount || (!!notebookFolder && within(path, notebookFolder)));
    const showLocal = !connectedNotebookBranch || sharedNotebookFolder;
    const raw = state?.tree?.entries;
    const entries = showModified && raw ? sortEntries(raw, sorting.sort, item => item.updatedAt) : raw;
    const localEntries = connectedNotebookBranch
      ? entries?.filter((entry) =>
          sharedNotebookFolder
            ? entry.kind === "directory" || !/\.ipynb$/i.test(entry.name)
            : !!entry.document ||
              !!entry.folderKinds?.length ||
              !!entry.containsManagedDocuments,
        )
      : entries;
    return (
      <>
        {showLocal && newFileRow(path, level)}
        {!path && state?.loading && !state.tree && (
          <p className="project-tree-note" role="status">
            Загрузка…
          </p>
        )}
        {showLocal && state?.error && (
          <ErrorBox
            className="explorer-error"
            title="Не удалось загрузить каталог."
            error={state.error}
            actions={
              <button className="text-button" onClick={() => void load(path)}>
                Повторить
              </button>
            }
          />
        )}
        {jupyterMount &&
          remoteFiles?.(search, level, undefined, {
            actionsTarget: notebookActionsTarget,
            reveal: remoteReveal,
          })}
        {localEntries?.map((entry) =>
          entry.kind === "file" ? (
            fileRow(entry, level)
          ) : (
            <div
              key={entry.path}
              role="none"
              className={
                entry.folderKinds?.includes("notebook")
                  ? "project-entry project-notebook-folder"
                  : "project-entry"
              }
            >
              {renaming?.path === entry.path ? (
                renameRow(entry, level)
              ) : (
                <button
                  type="button"
                  role="treeitem"
                  aria-level={level}
                  {...(showModified && fileRowLabel(entry.name, entry.updatedAt))}
                  aria-expanded={expanded.has(entry.path)}
                  aria-busy={
                    expanded.has(entry.path) &&
                    !!directories[entry.path]?.loading
                  }
                  {...rowProps(entry.path)}
                  className={`project-file-row project-folder-row ${selected === entry.path || multiple.has(entry.path) ? "selected" : ""}${dropPath === entry.path ? " project-drop-active" : ""}`}
                  {...dropTarget(entry.path)}
                  title={entry.path}
                  style={{ paddingLeft: 12 + (level - 1) * 14 }}
                  disabled={moving === entry.path}
                  draggable={
                    !!onMoveFile &&
                    !isDedicatedJupyterFolder(entry.path) &&
                    !locked(entry.path) &&
                    !moving &&
                    !creating &&
                    !renaming
                  }
                  onDragStart={(event) => {
                    if (
                      !onMoveFile ||
                      isDedicatedJupyterFolder(entry.path) ||
                      selectionFor(entry).some(item => locked(item.path)) ||
                      movingRef.current ||
                      creatingRef.current ||
                      renaming
                    ) {
                      event.preventDefault();
                      return;
                    }
                    dragEntries.current = topLevelEntries(selectionFor(entry));
                    draggedFileRef.current = entry.path;
                    setDraggedFile(entry.path);
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData(
                      "application/x-miracle-project-file",
                      entry.path,
                    );
                  }}
                  onContextMenu={(event) =>
                    contextTarget(entry, event.currentTarget)
                  }
                  onClick={() => toggle(entry.path)}
                >
                  <CaretRight
                    size={12}
                    className={expanded.has(entry.path) ? "expanded" : ""}
                    aria-hidden="true"
                  />
                  {entry.path === exportFolder && (
                    <Database
                      size={16}
                      weight="duotone"
                      data-document-kind="exports"
                      aria-label="Экспорт DuckDB"
                    />
                  )}
                  {entry.folderKinds?.length ? (
                    entry.folderKinds.map((kind) => {
                      const Icon = documentIcons[kind];
                      return (
                        <Icon
                          key={kind}
                          size={16}
                          weight="duotone"
                          data-document-kind={kind}
                          aria-label={folderLabels[kind]}
                        />
                      );
                    })
                  ) : entry.path === exportFolder ? null : expanded.has(
                      entry.path,
                    ) ? (
                    <FolderOpen size={15} aria-hidden="true" />
                  ) : (
                    <Folder size={15} aria-hidden="true" />
                  )}
                  <span className="project-file-name">{entry.name}</span>
                  {!expanded.has(entry.path) && <FolderOwners owners={fileWork.folders.get(entry.path)} />}
                  {connectedNotebookBranch && (
                    <span className="project-file-origin">Проект</span>
                  )}
                  {showModified && <ModifiedTime value={entry.updatedAt} />}
                  {expanded.has(entry.path) &&
                    directories[entry.path]?.loading &&
                    !directories[entry.path]?.tree && (
                      <span
                        className="project-folder-loading"
                        aria-hidden="true"
                      >
                        …
                      </span>
                    )}
                </button>
              )}
              {renaming?.path !== entry.path &&
                !entry.folderKinds?.includes("notebook") &&
                moreButton(entry.name)}
              {entry.folderKinds?.includes("notebook") && (
                <div
                  ref={setNotebookActionsTarget}
                  className="project-notebook-actions"
                />
              )}
              {expanded.has(entry.path) && (
                <div
                  role="group"
                  className="project-children"
                  style={
                    {
                      "--guide": `${18 + (level - 1) * 14}px`,
                    } as React.CSSProperties
                  }
                >
                  {directory(
                    entry.path,
                    level + 1,
                    entry.folderKinds?.includes("notebook"),
                  )}
                </div>
              )}
            </div>
          ),
        )}
        {state?.tree &&
          !jupyterMount &&
          !connectedNotebookBranch &&
          !state.tree.entries.length &&
          creatingIn !== path && (
            <p className="project-tree-note project-empty-folder" style={{ paddingLeft: 12 + (level - 1) * 14 + (path ? 18 : 0) }}>
              {path ? "Папка пуста" : "В проекте пока нет файлов"}
            </p>
          )}
        {showLocal && state?.tree?.truncated && (
          <p className="project-tree-note">
            Показана часть папки. Уточните имя в поиске.
          </p>
        )}
      </>
    );
  }

  const busy = creating || !!moving;
  const remoteTarget =
    remoteSelected || isJupyterOnlyDirectory(selectedDirectory);
  const actions = (
    <>
      <IconButton
        label="Создать файл"
        title={
          remoteTarget
            ? "Для создания файла используйте меню Jupyter"
            : `Создать файл: ${selectedDirectory || "корень проекта"}`
        }
        onClick={() => startCreate()}
        disabled={busy || remoteTarget}
      >
        <FilePlus size={15} />
      </IconButton>
      <IconButton
        label="Создать папку"
        title={
          remoteTarget
            ? "Выберите локальную папку"
            : `Создать папку: ${selectedDirectory || "корень проекта"}`
        }
        onClick={() => startCreate("directory")}
        disabled={busy || remoteTarget}
      >
        <FolderPlus size={15} />
      </IconButton>
      {activeFile && (
        <IconButton
          label="Показать активный файл"
          disabled={creating || !!moving}
          onClick={() => void revealActive()}
        >
          <CrosshairSimple size={15} />
        </IconButton>
      )}
      <IconButton
        label="Свернуть все папки"
        disabled={creating || !!moving || (!expanded.size && !search)}
        onClick={collapseAll}
      >
        <ArrowsInLineVertical size={15} />
      </IconButton>
    </>
  );

  const menuTarget = destinationFor(menuEntry);
  const movable = !menuEntries.some((item) =>
    isDedicatedJupyterFolder(item.path),
  );
  const allowPaste = (path: string) =>
    !!clipboard && canPaste(clipboard, path) && !isJupyterOnlyDirectory(path);
  return (
    <>
      {actionsTarget
        ? createPortal(actions, actionsTarget)
        : actionsTarget === undefined && (
            <div className="project-tree-actions">{actions}</div>
          )}
      {showModified && !search && <ProjectSortHeader {...sorting} />}
      {(clipboard || multiple.size > 1) && (
        <div className="project-selection-bar" role="status">
          <span title={clipboard?.entries.map((item) => item.path).join("\n")}>
            {multiple.size > 1
              ? `Выбрано: ${multiple.size}`
              : clipboard?.action === "cut"
                ? `Вырезано: ${clipboard.entries.length}`
                : `Скопировано: ${clipboard?.entries.length}`}
          </span>
          {multiple.size > 1 ? (
            <IconButton
              label="Действия с выбранными"
              data-shortcut="Shift+F10"
              disabled={busy}
              onClick={() => {
                const row = selectedRow();
                if (row) openTreeMenu(row);
              }}
            >
              <DotsThree size={16} />
            </IconButton>
          ) : (
            clipboard && (
              <IconButton
                label={
                  remoteTarget
                    ? "Выберите локальную папку для вставки"
                    : `Вставить: ${selectedDirectory || "корень проекта"}`
                }
                disabled={
                  busy || remoteTarget || !allowPaste(selectedDirectory)
                }
                onClick={() => void transfer(clipboard, selectedDirectory)}
                data-shortcut={remoteTarget ? undefined : "Mod+V"}
              >
                <ClipboardText size={15} />
              </IconButton>
            )
          )}
          <IconButton
            label={
              multiple.size > 1
                ? "Снять выделение"
                : "Очистить буфер проводника"
            }
            data-shortcut="Escape"
            disabled={busy}
            onClick={() => {
              if (multiple.size > 1) select("", true);
              else setClipboard(undefined);
              treeRef.current?.focus();
            }}
          >
            <X size={13} />
          </IconButton>
        </div>
      )}
      <ProjectFileContextMenu
        entry={menuEntry}
        count={menuEntries.length}
        search={!!search}
        busy={busy}
        work={firstLock(menuEntries)}
        canCreate={!isJupyterOnlyDirectory(menuEntry?.path ?? "")}
        canMove={!!onMoveFile && movable}
        canCopy={
          !!menuEntries.length &&
          menuEntries.every(
            (item) =>
              canCopy(item) && !isJupyterOnlyDirectory(parentPath(item.path)),
          )
        }
        canPaste={clipboard && allowPaste(menuTarget)}
        canDelete={!!onDeleteFile && movable}
        pendingDelete={deletion.find(deletionKey(menuEntries))}
        canOpenBeside={
          !!onOpenFileBeside && !/\.parquet$/i.test(menuEntry?.path ?? "")
        }
        onAction={menuAction}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (renaming) focusRename();
          else if (!skipMenuFocus.current)
            (menuTrigger.current?.isConnected
              ? menuTrigger.current
              : treeRef.current
            )?.focus();
        }}
      >
        <div
          ref={treeRef}
          className={`project-file-tree${dropPath === "" ? " project-root-drop-active" : ""}`}
          role="tree"
          aria-label="Файлы проекта"
          aria-multiselectable="true"
          aria-busy={!!search && !!searchResult.loading}
          tabIndex={0}
          {...dropTarget("")}
          onDragStart={(event) => {
            // Drag data is readable at dragstart and drop, but protected during dragover.
            const file = readCatalogDrag(event.dataTransfer, workspaceId);
            if (file && file.kind !== "project") setRemoteDrag(file);
          }}
          onDragEnd={clearDrag}
          onCut={clipboardEvent}
          onCopy={clipboardEvent}
          onPaste={clipboardEvent}
          onFocusCapture={(event) => {
            if ((event.target as HTMLElement).closest("[data-remote-path]")) {
              select("", true);
              setRemoteSelected(true);
            } else if (event.target === event.currentTarget)
              setRemoteSelected(false);
          }}
          onMouseDownCapture={(event) => {
            if (
              event.button !== 0 ||
              !event.target ||
              !(event.target instanceof Element)
            )
              return;
            const row = event.target.closest<HTMLElement>(
              "button[data-project-path]",
            );
            if (row && (event.shiftKey || event.metaKey || event.ctrlKey))
              event.preventDefault();
          }}
          onClickCapture={(event) => {
            if (!(event.target instanceof Element)) return;
            const row = event.target.closest<HTMLButtonElement>(
              "button[data-project-path]",
            );
            if (
              row &&
              (event.shiftKey || event.metaKey || event.ctrlKey) &&
              !event.altKey
            ) {
              event.preventDefault();
              event.stopPropagation();
              extendSelection(row, event.shiftKey);
            }
          }}
          onClick={(event) => {
            if (!isTreeBackground(event.target)) return;
            select("", true);
            event.currentTarget.focus();
          }}
          onContextMenu={(event) => {
            if (isTreeBackground(event.target))
              contextTarget(null, event.currentTarget);
          }}
          onKeyDown={navigate}
        >
          {search && creatingIn === null ? (
            <>
              {(searchResult.loading || remoteStatus === "loading") && (
                <p className="project-tree-note" role="status">
                  Поиск…
                </p>
              )}
              {searchResult.error && (
                <p className="project-tree-note" role="alert">
                  {searchResult.error}
                </p>
              )}
              {!!(searchFiles.length || searchFolders.length) &&
                remoteConnected && (
                  <p className="project-search-scope">Проект</p>
                )}
              {searchFolders.map((path) =>
                fileRow(
                  { path, name: path.split("/").at(-1)!, kind: "directory" },
                  1,
                  true,
                ),
              )}
              {searchFiles.map((path) =>
                fileRow(
                  {
                    path,
                    name: path.split("/").at(-1)!,
                    kind: "file",
                    document: documentAt(path),
                  },
                  1,
                  true,
                ),
              )}
              {!searchResult.loading &&
                !searchResult.error &&
                !searchResult.truncated &&
                !searchFiles.length &&
                !searchFolders.length &&
                (remoteStatus === "empty" ||
                  remoteStatus === "disconnected") && (
                  <p className="project-tree-note" role="status">
                    Файлы не найдены
                  </p>
                )}
              {remoteFiles?.(search, 1, reportRemoteSearch)}
              {searchResult.truncated && (
                <p className="project-tree-note">
                  Показана часть результатов. Уточните поиск.
                </p>
              )}
            </>
          ) : (
            <ProjectSortContext.Provider value={showModified ? sorting.sort : undefined}>
              {directory("", 1)}
            </ProjectSortContext.Provider>
          )}
          {(remoteDrag || draggedFile?.includes("/")) && (
            <p className="project-root-drop-hint">
              {remoteDrag ? "Скачать в корень проекта" : "Переместить в корень проекта"}
            </p>
          )}
        </div>
      </ProjectFileContextMenu>
      {remoteDrag && (
        <a
          href={jupyterFileUrl(remoteDrag, "/download")}
          download
          draggable={false}
          className="project-download-target"
          data-active={dropPath === browserDownload || undefined}
          {...dropTarget(browserDownload)}
        >
          <DownloadSimple size={16} aria-hidden="true" />
          Скачать на компьютер
        </a>
      )}
      {operation && (
        <ProjectFileActionDialog
          key={`${operation.action}:${operation.entry.path}`}
          operation={operation}
          lockMessage={workTitle(firstLock(operation.entries ?? [operation.entry]))}
          excludedDirectory={
            remoteConnected && !sharedNotebookFolder
              ? notebookFolder
              : undefined
          }
          onClose={() => setOperation(null)}
          onConfirm={confirmOperation}
          onRestoreFocus={restoreTreeFocus}
        />
      )}
    </>
  );
}
