import {
  useCallback,
  useEffect,
  useLayoutEffect,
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
  Check,
  Plus,
  X,
} from "@phosphor-icons/react";
import type {
  MoveProjectFile,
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
import { AgentWorkIndicator } from "../agents/AgentWorkIndicator";
import { projectDocumentFileKind } from "../../shared/project-files";
import { fileOpenEvents } from "../file-open-events";
import { startCatalogDrag } from "../catalog-drag";
import "./project-files.css";

const documentIcons = {
  query: Code,
  board: SquaresFour,
  presentation: PresentationChart,
  notebook: Notebook,
};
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
}
export type RemoteFileSearchStatus = "loading" | "matches" | "empty" | "error" | "disconnected";
export interface RemoteFileMount {
  path: string;
  nested?: boolean;
  actionsTarget?: HTMLElement | null;
  localPaths?: ReadonlySet<string>;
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
  actionsTarget,
}: {
  workspaceId: string;
  view?: ProjectFileTreeView;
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
  actionsTarget?: HTMLElement | null;
}) {
  const workLocks = useAgentWorkLocks();
  const treeRef = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLElement | null>(null);
  const skipMenuFocus = useRef(false);
  const pendingTreeFocus = useRef(false);
  const [menuEntry, setMenuEntry] = useState<ProjectTreeEntry | null>(null);
  const [operation, setOperation] = useState<ProjectFileOperation | null>(null);
  const [renaming, setRenaming] = useState<ProjectTreeEntry | null>(null);
  const [renameName, setRenameName] = useState("");
  const [renameError, setRenameError] = useState("");
  const renameInput = useRef<HTMLInputElement>(null);
  const within = (path: string, root: string) =>
    path === root || path.startsWith(`${root}/`);
  const locked = (path: string) =>
    workLocks.some(
      (work) => work.target.kind === "file" && within(work.target.id, path),
    );
  function restoreTreeFocus() {
    pendingTreeFocus.current = true;
    const target = treeRef.current?.querySelector<HTMLElement>(
      '[aria-selected="true"]',
    );
    (target || treeRef.current)?.focus();
    if (target || !selected) pendingTreeFocus.current = false;
  }
  function beginOperation(entry: ProjectTreeEntry, action: ProjectFileAction) {
    if (movingRef.current || creatingRef.current || locked(entry.path) ||
        isDedicatedJupyterFolder(entry.path)) return;
    if (
      (action === "delete" && !onDeleteFile) ||
      (action !== "delete" && !onMoveFile)
    )
      return;
    openRequest.current?.abort();
    setOpening("");
    cancelCreate();
    if (action === "rename") {
      setRenameName(entry.name);
      setRenameError("");
      setRenaming(entry);
    } else {
      setRenaming(null);
      setOperation({ entry, action });
    }
  }
  function menuAction(action: ProjectMenuAction) {
    skipMenuFocus.current = true;
    if (action === "open-beside") {
      if (menuEntry?.kind === "file" && onOpenFileBeside)
        void open(menuEntry.path, "beside");
    } else if (action === "new-file" || action === "new-directory") {
      startCreate(
        action === "new-file" ? "file" : "directory",
        menuEntry?.path || "",
      );
    } else if (menuEntry) beginOperation(menuEntry, action);
  }
  function contextTarget(entry: ProjectTreeEntry | null, target: HTMLElement) {
    skipMenuFocus.current = false;
    menuTrigger.current = target;
    select(entry?.path || "", entry?.kind !== "file");
    setMenuEntry(entry);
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
  const [directories, setDirectories] = useState(
    () => cachedDirectories(listings),
  );
  const [notebookActionsTarget, setNotebookActionsTarget] =
    useState<HTMLDivElement | null>(null);
  const rootTree = directories[""]?.tree;
  const notebookFolder = rootTree?.notebookFolder;
  const sharedNotebookFolder = !!rootTree?.notebookFolderShared;
  function isJupyterOnlyDirectory(path: string) {
    return remoteConnected && !!notebookFolder && !sharedNotebookFolder &&
      within(path, notebookFolder);
  }
  function isDedicatedJupyterFolder(path: string) {
    return path === notebookFolder && isJupyterOnlyDirectory(path);
  }
  const [selection, setSelection] = useState(() => ({
    selected: view?.selected ?? "",
    selectedDirectory: view?.selectedDirectory ?? "",
  }));
  const { selected, selectedDirectory } = selection;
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
  const [dropPath, setDropPath] = useState<string | null>(null);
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
  const [remoteSearch, setRemoteSearch] = useState<{
    query: string;
    status: RemoteFileSearchStatus;
  }>();
  const reportRemoteSearch = useCallback((query: string, status: RemoteFileSearchStatus) => {
    setRemoteSearch(previous => previous?.query === query && previous.status === status
      ? previous : { query, status });
  }, []);
  const remoteStatus = !remoteFiles ? "disconnected"
    : remoteSearch?.query === search ? remoteSearch.status : "loading";
  const searchFiles = searchResult.files.filter((path) =>
    !remoteConnected || !notebookFolder || !path.startsWith(notebookFolder + "/") ||
    !!documentAt(path) || (sharedNotebookFolder && !/\.ipynb$/i.test(path)),
  );

  useEffect(() => {
    if (!pendingTreeFocus.current || operation || moving || renaming) return;
    const target = treeRef.current?.querySelector<HTMLElement>(
      '[aria-selected="true"]',
    );
    if (
      target ||
      !selected ||
      !Object.values(directories).some((state) => state.loading)
    ) {
      pendingTreeFocus.current = false;
      (target || treeRef.current)?.focus();
    }
  }, [directories, selected, operation, moving, renaming]);

  function focusRename() {
    if (!renaming) return;
    renameInput.current?.focus();
    const dot = renaming.kind === "file" ? renaming.name.lastIndexOf(".") : -1;
    renameInput.current?.setSelectionRange(
      0,
      dot > 0 ? dot : renaming.name.length,
    );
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

  function select(path: string, isDirectory: boolean) {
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

  function cancelCreate() {
    if (creatingRef.current) return;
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
                cancelCreate();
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
            disabled={creating}
          >
            {creating ? <span aria-hidden="true">…</span> : <Check size={13} />}
          </IconButton>
          <IconButton
            label={
              folder ? "Отменить создание папки" : "Отменить создание файла"
            }
            onClick={cancelCreate}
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
    if (!renaming || movingRef.current) return;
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
      await performMove(renaming, {
        path: renaming.path,
        directory: renaming.path.slice(
          0,
          Math.max(0, renaming.path.lastIndexOf("/")),
        ),
        name: renameName,
      });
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
            aria-invalid={!!renameError}
            aria-describedby={renameError ? "project-rename-error" : undefined}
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
            onClick={() => void submitRename()}
            disabled={!!moving}
          >
            {moving ? <span aria-hidden="true">…</span> : <Check size={13} />}
          </IconButton>
          <IconButton
            label="Отменить переименование"
            onClick={cancelRename}
            disabled={!!moving}
          >
            <X size={13} />
          </IconButton>
        </div>
        {renameError && (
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
    generation.current++;
    requests.current.forEach((request) => request.abort());
    requests.current.clear();
    // Closed folders keep their last snapshot until they are opened and revalidated.
    setDirectories(cachedDirectories(listings));
    void load("");
    expanded.forEach((path) => void load(path));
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
    setSearchResult({ files: [], truncated: false, loading: !!search });
  }, [workspaceId, search]);

  useEffect(() => {
    if (!search) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void api<SearchState>(
        `/api/project/files?q=${encodeURIComponent(search)}`,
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
      if (document?.kind === "query" || isSqlProjectFile(path)) prepareSqlEditor();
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
      if (!controller.signal.aborted && selectedAt === selectionRevision.current)
        setOpening("");
    }
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (
      (event.target as HTMLElement).closest(
        "input, textarea, [contenteditable=true]",
      )
    )
      return;
    if (
      event.key === "ContextMenu" ||
      (event.key === "F10" && event.shiftKey)
    ) {
      event.preventDefault();
      event.stopPropagation();
      const target =
        (event.target as HTMLElement).closest<HTMLElement>(
          '[role="treeitem"]',
        ) || event.currentTarget;
      const bounds = target.getBoundingClientRect();
      target.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: bounds.left + 16,
          clientY: bounds.top + 16,
        }),
      );
      return;
    }
    if (
      event.key === "F2" &&
      (event.target as Element).closest(".jupyter-directory")
    )
      return;
    if (event.key === "F2") {
      const target = (event.target as HTMLElement).closest<HTMLElement>(
        '[role="treeitem"]',
      );
      if (target) {
        event.preventDefault();
        event.stopPropagation();
        beginOperation(
          {
            path: target.title,
            name: target.title.split("/").at(-1)!,
            kind: target.hasAttribute("aria-expanded") ? "directory" : "file",
          },
          "rename",
        );
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (creatingIn !== null) cancelCreate();
      else select("", true);
      event.currentTarget.focus();
      return;
    }
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>(
      "button[role=treeitem]",
    );
    const items = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
        "button[role=treeitem]",
      ),
    ];
    if (!target) {
      const next =
        event.key === "ArrowDown" || event.key === "Home"
          ? items[0]
          : event.key === "ArrowUp" || event.key === "End"
            ? items.at(-1)
            : undefined;
      if (next) {
        event.preventDefault();
        next.focus();
      }
      return;
    }
    const index = items.indexOf(target);
    let next: HTMLButtonElement | undefined;
    if (event.key === "ArrowDown")
      next = items[Math.min(index + 1, items.length - 1)];
    else if (event.key === "ArrowUp") next = items[Math.max(0, index - 1)];
    else if (event.key === "Home") next = items[0];
    else if (event.key === "End") next = items.at(-1);
    else if (event.key === "ArrowRight") {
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
    } else if (event.key === "ArrowLeft") {
      if (target.getAttribute("aria-expanded") === "true") target.click();
      else {
        const level = Number(target.getAttribute("aria-level"));
        next = items
          .slice(0, index)
          .reverse()
          .find((item) => Number(item.getAttribute("aria-level")) < level);
      }
    } else return;
    event.preventDefault();
    next?.focus();
  }

  function clearDrag() {
    draggedFileRef.current = null;
    setDraggedFile(null);
    setDropPath(null);
  }

  function refreshTree(nextExpanded: Set<string>) {
    generation.current++;
    requests.current.forEach((request) => request.abort());
    requests.current.clear();
    setDirectories({});
    setExpanded(nextExpanded);
    void load("");
    nextExpanded.forEach((path) => void load(path));
  }
  async function performMove(entry: ProjectTreeEntry, input: MoveProjectFile) {
    if (!input.name && isJupyterOnlyDirectory(input.directory) && !documentAt(entry.path))
      throw new Error("Папка подключена к Jupyter. Выберите локальную папку для перемещения.");
    if (!onMoveFile || movingRef.current)
      throw new Error("Дождитесь завершения операции");
    const selectionAtStart = selectionRevision.current;
    movingRef.current = true;
    setMoving(input.path);
    openRequest.current?.abort();
    setOpening("");
    cancelCreate();
    try {
      const result = await onMoveFile(input);
      listings.clear();
      if (!mounted.current) return;
      onClearFilter?.();
      const nextExpanded = new Set(
        [...expanded].map((path) =>
          within(path, result.from)
            ? result.path + path.slice(result.from.length)
            : path,
        ),
      );
      const parts = input.directory.split("/").filter(Boolean);
      parts.forEach((_, index) =>
        nextExpanded.add(parts.slice(0, index + 1).join("/")),
      );
      refreshTree(nextExpanded);
      if (selectionRevision.current === selectionAtStart) {
        rememberSelection(
          result.path,
          entry.kind === "directory" ? result.path : input.directory,
        );
      }
      if (input.name)
        onNotify(
          `${entry.kind === "directory" ? "Папка" : "Файл"} ${result.name} ${entry.kind === "directory" ? "переименована" : "переименован"}`,
          "success",
        );
    } finally {
      movingRef.current = false;
      if (mounted.current) setMoving(null);
    }
  }
  async function moveFile(path: string, directory: string) {
    if (path.slice(0, Math.max(0, path.lastIndexOf("/"))) === directory) return;
    const entry = Object.values(directories)
      .flatMap((state) => state.tree?.entries || [])
      .find((entry) => entry.path === path) || {
      path,
      name: path.split("/").at(-1)!,
      kind: "file" as const,
    };
    try {
      await performMove(entry, { path, directory });
    } catch (error) {
      if (mounted.current) onNotify((error as Error).message, "error");
    }
  }
  async function confirmOperation(
    current: ProjectFileOperation,
    value: string,
  ) {
    const { entry, action } = current;
    if (action !== "delete") {
      await performMove(entry, {
        path: entry.path,
        directory: value,
      });
      return;
    }
    if (!onDeleteFile || movingRef.current)
      throw new Error("Дождитесь завершения операции");
    movingRef.current = true;
    setMoving(entry.path);
    openRequest.current?.abort();
    setOpening("");
    cancelCreate();
    try {
      const result = await onDeleteFile({ path: entry.path });
      listings.clear();
      if (!mounted.current) return;
      onClearFilter?.();
      refreshTree(
        new Set([...expanded].filter((path) => !within(path, result.path))),
      );
      const parent = result.path.slice(0, Math.max(0, result.path.lastIndexOf("/")));
      setSelection((current) =>
        within(current.selected, result.path)
          ? { selected: parent, selectedDirectory: parent }
          : current,
      );
      onNotify(
        `${entry.kind === "directory" ? "Папка" : "Файл"} ${entry.name} ${entry.kind === "directory" ? "удалена" : "удалён"}`,
        "success",
      );
    } finally {
      movingRef.current = false;
      if (mounted.current) setMoving(null);
    }
  }

  function isTreeBackground(target: EventTarget) {
    return (
      target instanceof Element &&
      !target.closest('[role="treeitem"], .project-create-file, button, input')
    );
  }

  function dropTarget(directory: string) {
    const accepts = (event: DragEvent<HTMLElement>) => {
      const path = draggedFileRef.current;
      return (
        !!path &&
        !movingRef.current &&
        !renaming &&
        (!isJupyterOnlyDirectory(directory) || !!documentAt(path)) &&
        !within(directory, path) &&
        (directory !== "" || isTreeBackground(event.target)) &&
        path.slice(0, Math.max(0, path.lastIndexOf("/"))) !== directory
      );
    };
    return {
      onDragEnter: (event: DragEvent<HTMLElement>) => {
        event.stopPropagation();
        if (!accepts(event)) {
          if (draggedFileRef.current) setDropPath(null);
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDropPath(directory);
      },
      onDragOver: (event: DragEvent<HTMLElement>) => {
        event.stopPropagation();
        if (!accepts(event)) {
          if (draggedFileRef.current) setDropPath(null);
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDropPath(directory);
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        event.stopPropagation();
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setDropPath(null);
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        event.stopPropagation();
        if (!accepts(event)) return;
        event.preventDefault();
        const path = draggedFileRef.current!;
        clearDrag();
        void moveFile(path, directory);
      },
    };
  }

  function fileRow(
    path: string,
    name: string,
    level: number,
    document: ProjectDocumentRef | undefined,
    fullPath = false,
  ) {
    if (renaming?.path === path) return renameRow(renaming, level, fullPath);
    const Icon = document
      ? documentIcons[document.kind]
      : /\.sql$/i.test(name)
        ? Code
        : FileText;
    const work = workLocks.find(
      (work) =>
        (work.target.kind === "file" && work.target.id === path) ||
        (document &&
          work.target.kind ===
            (document.kind === "presentation" ? "board" : document.kind) &&
          work.target.id === document.id),
    );
    return (
      <button
        type="button"
        role="treeitem"
        aria-level={level}
        aria-selected={selected === path}
        aria-busy={opening === path}
        disabled={moving === path}
        draggable={!moving && !creating && !renaming}
        onDragStart={(event) => {
          if (movingRef.current || creatingRef.current || renaming) {
            event.preventDefault();
            return;
          }
          if (onMoveFile && !work) {
            draggedFileRef.current = path;
            setDraggedFile(path);
            event.dataTransfer.setData(
              "application/x-miracle-project-file",
              path,
            );
          }
          startCatalogDrag(event.dataTransfer, workspaceId, {
            kind: "project",
            path,
          });
        }}
        onDragEnd={clearDrag}
        key={path}
        title={path}
        className={`project-file-row ${selected === path ? "selected" : ""}${work ? " agent-work-active" : ""}`}
        style={{ paddingLeft: 12 + (level - 1) * 14 + (fullPath ? 0 : 18) }}
        onContextMenu={(event) =>
          contextTarget({ path, name, kind: "file" }, event.currentTarget)
        }
        {...fileOpenEvents((append) =>
          void open(path, append ? "append" : "replace"),
        )}
        onFocus={() => select(path, false)}
      >
        <Icon
          size={15}
          data-document-kind={document?.kind}
          aria-hidden="true"
        />
        <span className="project-file-name">
          {name}
          {fullPath && path.includes("/") && (
            <small>{path.slice(0, path.lastIndexOf("/"))}</small>
          )}
        </span>
        <AgentWorkIndicator compact work={work} />
        {opening === path && (
          <span className="project-file-loading" aria-hidden="true">
            …
          </span>
        )}
      </button>
    );
  }

  function directory(path: string, level: number, jupyterMount = false) {
    const state = directories[path];
    const connectedNotebookBranch = remoteConnected &&
      (jupyterMount || (!!notebookFolder && within(path, notebookFolder)));
    const showLocal = !connectedNotebookBranch || sharedNotebookFolder;
    const entries = state?.tree?.entries;
    const localEntries = connectedNotebookBranch
      ? entries?.filter((entry) => sharedNotebookFolder
        ? entry.kind === "directory" || !/\.ipynb$/i.test(entry.name)
        : !!entry.document || !!entry.folderKinds?.length || !!entry.containsManagedDocuments)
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
        {localEntries?.map((entry) =>
          entry.kind === "file" ? (
            fileRow(
              entry.path,
              entry.name,
              level,
              entry.document ?? searchResult.documents?.[entry.path],
            )
          ) : (
            <div
              key={entry.path}
              role="none"
              className={entry.folderKinds?.includes("notebook") ? "project-notebook-folder" : undefined}
            >
              {renaming?.path === entry.path ? (
                renameRow(entry, level)
              ) : (
                <button
                  type="button"
                  role="treeitem"
                  aria-level={level}
                  aria-expanded={expanded.has(entry.path)}
                  aria-busy={
                    expanded.has(entry.path) && !!directories[entry.path]?.loading
                  }
                  aria-selected={selected === entry.path}
                  className={`project-file-row project-folder-row ${selected === entry.path ? "selected" : ""}${dropPath === entry.path ? " project-drop-active" : ""}`}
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
                      locked(entry.path) ||
                      movingRef.current ||
                      creatingRef.current ||
                      renaming
                    ) {
                      event.preventDefault();
                      return;
                    }
                    draggedFileRef.current = entry.path;
                    setDraggedFile(entry.path);
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData(
                      "application/x-miracle-project-file",
                      entry.path,
                    );
                  }}
                  onDragEnd={clearDrag}
                  onContextMenu={(event) =>
                    contextTarget(entry, event.currentTarget)
                  }
                  onClick={() => toggle(entry.path)}
                  onFocus={() => select(entry.path, true)}
                >
                  <CaretRight
                    size={12}
                    className={expanded.has(entry.path) ? "expanded" : ""}
                    aria-hidden="true"
                  />
                  {entry.path === exportFolder && (
                    <Database size={16} weight="duotone" data-document-kind="exports" aria-label="Экспорт DuckDB" />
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
                  ) : entry.path === exportFolder ? null : expanded.has(entry.path) ? (
                    <FolderOpen size={15} aria-hidden="true" />
                  ) : (
                    <Folder size={15} aria-hidden="true" />
                  )}
                  <span className="project-file-name">{entry.name}</span>
                  {expanded.has(entry.path) &&
                    directories[entry.path]?.loading &&
                    !directories[entry.path]?.tree && (
                      <span className="project-folder-loading" aria-hidden="true">
                        …
                      </span>
                    )}
                </button>
              )}
              {entry.folderKinds?.includes("notebook") && (
                <div ref={setNotebookActionsTarget} className="project-notebook-actions" />
              )}
              {expanded.has(entry.path) && (
                <div role="group">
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
        {(jupyterMount || connectedNotebookBranch) && remoteFiles?.(search, level, undefined, {
          path,
          nested: !jupyterMount,
          actionsTarget: jupyterMount ? notebookActionsTarget : undefined,
          localPaths: remoteConnected && localEntries?.length
            ? new Set(localEntries.map((entry) => entry.path))
            : undefined,
        })}
        {state?.tree &&
          !jupyterMount &&
          !connectedNotebookBranch &&
          !state.tree.entries.length &&
          creatingIn !== path && (
            <p className="project-tree-note">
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

  const actions = (
    <>
      <IconButton
        label="Создать файл"
        title={`Создать файл: ${selectedDirectory || "корень проекта"}`}
        onClick={() => startCreate()}
        disabled={creating || !!moving || isJupyterOnlyDirectory(selectedDirectory)}
      >
        <Plus size={14} />
      </IconButton>
      <IconButton
        label="Создать папку"
        title={`Создать папку: ${selectedDirectory || "корень проекта"}`}
        onClick={() => startCreate("directory")}
        disabled={creating || !!moving || isJupyterOnlyDirectory(selectedDirectory)}
      >
        <FolderPlus size={14} />
      </IconButton>
    </>
  );

  return (
    <>
      {actionsTarget
        ? createPortal(actions, actionsTarget)
        : actionsTarget === undefined && (
            <div className="project-tree-actions">{actions}</div>
          )}
      <ProjectFileContextMenu
        entry={menuEntry}
        busy={creating || !!moving}
        locked={!!menuEntry && locked(menuEntry.path)}
        canCreate={!isJupyterOnlyDirectory(menuEntry?.path ?? "")}
        canMove={!!onMoveFile && !isDedicatedJupyterFolder(menuEntry?.path ?? "")}
        canDelete={!!onDeleteFile && !isDedicatedJupyterFolder(menuEntry?.path ?? "")}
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
          tabIndex={0}
          {...dropTarget("")}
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
              {searchFiles.map((path) =>
                fileRow(
                  path,
                  path.split("/").at(-1)!,
                  1,
                  documentAt(path),
                  true,
                ),
              )}
              {!searchResult.loading &&
                !searchResult.error &&
                !searchResult.truncated &&
                !searchFiles.length &&
                (remoteStatus === "empty" || remoteStatus === "disconnected") && (
                  <p className="project-tree-note" role="status">
                    Файлы не найдены
                  </p>
                )}
              {(rootTree || directories[""]?.error) && remoteFiles?.(
                search, 1, reportRemoteSearch,
                notebookFolder ? {
                  path: notebookFolder,
                  localPaths: new Set(searchFiles.filter((path) => path.startsWith(notebookFolder + "/"))),
                } : undefined,
              )}
              {searchResult.truncated && (
                <p className="project-tree-note">
                  Показана часть результатов. Уточните поиск.
                </p>
              )}
            </>
          ) : (
            directory("", 1)
          )}
          {draggedFile?.includes("/") && (
            <p className="project-root-drop-hint">
              Переместить в корень проекта
            </p>
          )}
        </div>
      </ProjectFileContextMenu>
      {operation && (
        <ProjectFileActionDialog
          key={`${operation.action}:${operation.entry.path}`}
          operation={operation}
          onClose={() => setOperation(null)}
          onConfirm={confirmOperation}
          onRestoreFocus={restoreTreeFocus}
        />
      )}
    </>
  );
}
