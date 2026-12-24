import { fileRowLabel, ModifiedTime, ProjectSortContext, sortEntries } from "../components/ProjectFileSort";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as ContextMenu from "@radix-ui/react-context-menu";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  ArrowClockwise,
  CaretRight,
  Columns,
  Copy,
  DotsThree,
  DownloadSimple,
  File,
  FilePlus,
  Folder,
  Notebook,
  PencilSimple,
  Plugs,
  Plus,
  PlusSquare,
  Trash,
} from "@phosphor-icons/react";
import type { NotebookDirectoryListing } from "./notebook-search";
import type { RemoteFileMount, RemoteFileSearchStatus } from "../components/ProjectFileTree";
import type { JupyterEntry, JupyterFileTarget, JupyterNotebookRename } from "../../shared/jupyter";
import { normalizeSearchText } from "../../shared/workspace-search";
import { api, type ApiRequestError } from "../api";
import { writeClipboardText } from "../clipboard-text";
import SearchHighlight from "../components/SearchHighlight";
import { IconButton, Modal, Spinner } from "../components/UI";
import { connectionPath, type NotebookWorkspace } from "./useJupyterNotebook";
import { fileOpenEvents } from "../file-open-events";
import { startCatalogDrag } from "../catalog-drag";
import { jupyterFileUrl } from "./jupyter-files";
import { AgentFileLock, workStyle, workTitle } from "../agents/AgentWorkIndicator";
import { notebookFileLocks, useAgentWorkLocks } from "../agents/useAgentWork";
import type { AgentEntityWork } from "../../shared/agent-work";

interface DirectoryListing {
  entries?: JupyterEntry[];
  expanded?: ReadonlySet<string>;
  onRename?: Set<(change: JupyterNotebookRename) => void>;
}

export type JupyterDirectoryCache = Map<string, DirectoryListing>;

const byName = new Intl.Collator(undefined, { numeric: true });

function compareEntries(a: JupyterEntry, b: JupyterEntry) {
  return Number(b.type === "directory") - Number(a.type === "directory")
    || byName.compare(a.name, b.name) || byName.compare(a.path, b.path);
}

function parentPath(path: string) {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

// Only traverse listings reachable from the current root. Searching doesn't
// open remote folders, and expanding a hit shouldn't duplicate its children.
function searchLoadedEntries(
  cache: JupyterDirectoryCache,
  root: string,
  query: string,
  expanded: ReadonlySet<string>,
) {
  const found: JupyterEntry[] = [];
  const directories = new Set([root]);
  for (const path of directories) {
    for (const entry of cache.get(path)?.entries ?? []) {
      const matches = normalizeSearchText(entry.path).includes(query);
      if (matches) found.push(entry);
      if (entry.type === "directory" && !(matches && expanded.has(entry.path)))
        directories.add(entry.path);
    }
  }
  return found.sort(compareEntries);
}

function renamedEntries(entries: JupyterEntry[], change: JupyterNotebookRename) {
  const source = entries.find((entry) => entry.path === change.previousPath);
  if (!source && entries.some((entry) => entry.path === change.path)) return entries;
  const renamed: JupyterEntry = {
    type: "notebook", ...source, path: change.path, name: change.name, last_modified: change.lastModified,
  };
  return [...entries.filter((entry) => entry.path !== change.previousPath && entry.path !== change.path), renamed]
    .sort(compareEntries);
}

export function applyJupyterDirectoryRename(cache: JupyterDirectoryCache, change: JupyterNotebookRename) {
  if (change.path === change.previousPath) return;
  const parent = parentPath(change.previousPath);
  const listing = cache.get(parent);
  if (!listing) return;
  if (listing.entries) listing.entries = renamedEntries(listing.entries, change);
  for (const receive of listing.onRename ?? []) receive(change);
}

function forgetDirectory(cache: JupyterDirectoryCache, path: string) {
  const pending = [path];
  while (pending.length) {
    const key = pending.pop()!;
    const previous = cache.get(key);
    if (!previous) continue;
    cache.delete(key);
    for (const entry of previous.entries ?? [])
      if (entry.type === "directory") pending.push(entry.path);
  }
}

interface DirectoryProps {
  workspaceId?: string;
  level?: number;
  directoryPath?: string;
  mount?: RemoteFileMount;
  reveal?: { path: string; sequence: number };
  onNotify?: (message: string, tone?: "error" | "success" | "info") => void;
  listingCache?: JupyterDirectoryCache;
  workspace: NotebookWorkspace;
  isNotebookBusy?: (path: string) => boolean;
  onConnect: () => void;
  onDisconnect?: () => Promise<boolean>;
  onOpened: () => void;
  onOpenNotebook?: (path: string, append?: boolean) => void | Promise<void>;
  onRenameNotebook?: (entry: JupyterEntry, restoreFocus: (path: string) => void) => void;
  onCreateNotebook?: (path: string) => void | Promise<void>;
  onOpenBeside?: (path: string) => void;
  onOpenFile: (target: JupyterFileTarget, append?: boolean) => void | Promise<void>;
  onDeleted?: (target: JupyterFileTarget) => void;
  onOpenFileBeside?: (target: JupyterFileTarget) => void;
  onListed?: (directory: NotebookDirectoryListing) => void;
  filter: string;
  onSearchStatus?: (filter: string, status: RemoteFileSearchStatus) => void;
}

export function JupyterDirectory(props: DirectoryProps) {
  const { workspaceId, onListed, directoryPath = "" } = props;
  const id = props.workspace.connection?.id;
  const locks = useAgentWorkLocks();
  const notebookLocks = useMemo(() => notebookFileLocks(locks, id), [locks, id]);
  const listings = useMemo<JupyterDirectoryCache>(
    () => props.listingCache ?? new Map(),
    [props.listingCache, workspaceId, id],
  );
  const [treeRevision, setTreeRevision] = useState(0);
  const [selectedPath, selectPath] = useState("");
  const revealProgress = useMemo(
    () => new Set<string>(),
    [workspaceId, id, directoryPath, props.reveal?.sequence],
  );
  const [directoryRevisions, setDirectoryRevisions] = useState(
    () => new Map<string, number>(),
  );
  function refresh(directory?: string) {
    if (directory === undefined) {
      setTreeRevision((previous) => previous + 1);
    } else {
      setDirectoryRevisions((current) =>
        new Map(current).set(directory, (current.get(directory) ?? 0) + 1),
      );
    }
  }
  const lastListedPath = useRef("");
  const reportListing = useCallback(
    (path: string, entries?: JupyterEntry[]) => {
      if (!id || !onListed) return;
      if (
        !entries && path && lastListedPath.current !== path &&
        !lastListedPath.current.startsWith(path + "/")
      ) return;
      lastListedPath.current = path;
      onListed({
        connectionId: id,
        entries: entries?.filter((entry) => entry.type === "notebook") ?? [],
      });
    },
    [id, onListed],
  );
  useEffect(() => {
    reportListing(directoryPath, listings.get(directoryPath)?.entries ?? []);
  }, [directoryPath, listings, reportListing]);
  return (
    <DirectoryBranch
      key={JSON.stringify([workspaceId, id, directoryPath])}
      {...props}
      notebookLocks={notebookLocks}
      selectedPath={selectedPath}
      selectPath={selectPath}
      revealProgress={revealProgress}
      listingCache={listings}
      reportListing={reportListing}
      refresh={refresh}
      revisionFor={(path) => treeRevision + (directoryRevisions.get(path) ?? 0)}
    />
  );
}

function DirectoryBranch(
  props: DirectoryProps & {
    notebookLocks: ReadonlyMap<string, AgentEntityWork>;
    listingCache: JupyterDirectoryCache;
    reportListing: (path: string, entries?: JupyterEntry[]) => void;
    nested?: boolean;
    selectedPath: string;
    selectPath: (path: string) => void;
    revealProgress: Set<string>;
    refresh: (directory?: string) => void;
    revisionFor: (path: string) => number;
  },
) {
  const {
    workspaceId = "",
    level = 1,
    directoryPath: path = "",
    workspace,
    onConnect,
    onDisconnect,
    onOpened,
    onOpenNotebook,
    onRenameNotebook,
    onCreateNotebook,
    onOpenBeside,
    onOpenFile,
    onOpenFileBeside,
    reportListing,
    filter,
    onSearchStatus,
    refresh,
    listingCache,
    notebookLocks,
    nested,
    mount,
    reveal,
    onNotify,
    selectedPath,
    selectPath,
    revealProgress,
  } = props;
  const integrated = !!mount || !!onSearchStatus;
  const search = filter.trim();
  const [expandedFolders, setExpandedFolders] = useState<ReadonlySet<string>>(
    () => listingCache.get(path)?.expanded ?? new Set(),
  );
  const [searchExpansion, setSearchExpansion] = useState<{
    query: string;
    folders: ReadonlySet<string>;
  }>();
  const expanded = search
    ? searchExpansion?.query === search ? searchExpansion.folders : new Set<string>()
    : expandedFolders;
  const [entries, setEntries] = useState(() => listingCache.get(path)?.entries);
  const section = useRef<HTMLElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const restoreMenuFocus = useRef(false);
  useLayoutEffect(() => {
    if (nested || !integrated) return;
    const tree = section.current?.closest('[role="tree"]');
    if (!tree) return;
    function selectRow(event: Event) {
      if (!(event.target instanceof HTMLElement)) return;
      if (event.target === tree || event.target.matches('[role="treeitem"]'))
        selectPath(event.target.dataset.remotePath ?? "");
    }
    tree.addEventListener("focusin", selectRow);
    return () => tree.removeEventListener("focusin", selectRow);
  }, [nested, integrated, selectPath]);
  function focusNotebookRow(target: string, scroll = false) {
    const row = Array.from(section.current?.querySelectorAll<HTMLButtonElement>(
      "button[data-remote-path]",
    ) ?? []).find((item) => item.dataset.remotePath === target);
    row?.focus({ preventScroll: true });
    if (scroll) row?.scrollIntoView?.({ block: "nearest" });
    return !!row;
  }
  function restoreRenameFocus(target: string) {
    if (!section.current || focusNotebookRow(target)) return;
    // The parent listing may still be fetching the renamed row.
    pendingFocus.current = target;
    section.current.closest<HTMLElement>('[role="tree"]')?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    pendingFocus.current = null;
    if (document.activeElement === section.current?.closest('[role="tree"]'))
      focusNotebookRow(target);
  }, [entries]);
  const revision = props.revisionFor(path);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [error, setError] = useState("");
  const [createIn, setCreateIn] = useState<string>();
  const [deleteEntry, setDeleteEntry] = useState<JupyterEntry>();
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [disconnecting, setDisconnecting] = useState(false);
  const { connection, busy } = workspace;
  const id = connection?.id;
  const deleteLock = deleteEntry && notebookLocks.get(deleteEntry.path);
  // A tab can be activated while its kernel runs. Only file mutations need
  // to wait for the editor that owns this path, even in a background tab.
  function notebookBusy(entry: JupyterEntry) {
    return entry.type === "notebook" && (!!busy || !!props.isNotebookBusy?.(entry.path));
  }
  const deleteBlocked = !!deleteLock || (!!deleteEntry && notebookBusy(deleteEntry));

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const { signal } = controller;
    const listing: DirectoryListing = listingCache.get(path) ?? {};
    listingCache.set(path, listing);
    // A GET already in flight can still contain the filename from before a rename.
    let pendingRenames: JupyterNotebookRename[] | null = [];
    function receiveRename(change: JupyterNotebookRename) {
      pendingRenames?.push(change);
      if (listing.entries) setEntries(listing.entries);
    }
    (listing.onRename ??= new Set()).add(receiveRename);
    setStatus("loading");
    setError("");
    void api<{ type: string; content: JupyterEntry[] }>(
      connectionPath(id) + "/contents?path=" + encodeURIComponent(path),
      { signal },
    )
      .then((model) => {
        if (signal.aborted || listingCache.get(path) !== listing) return;
        if (
          model.type !== "directory" ||
          !Array.isArray(model.content) ||
          !model.content.every(
            (entry) =>
              entry &&
              typeof entry.path === "string" &&
              typeof entry.name === "string",
          )
        )
          throw new Error("Сервер не вернул каталог Jupyter.");
        const sorted = (pendingRenames ?? []).reduce(renamedEntries, [...model.content].sort(compareEntries));
        reportListing(path, sorted);
        const directories = new Set(
          sorted.filter((entry) => entry.type === "directory").map((entry) => entry.path),
        );
        for (const entry of listing.entries ?? [])
          if (entry.type === "directory" && !directories.has(entry.path))
            forgetDirectory(listingCache, entry.path);
        const expanded = new Set(
          [...(listing.expanded ?? [])].filter((child) => directories.has(child)),
        );
        listing.entries = sorted;
        listing.expanded = expanded;
        setExpandedFolders(expanded);
        setEntries(sorted);
        setStatus("ready");
      })
      .catch((e) => {
        if (signal.aborted || listingCache.get(path) !== listing) return;
        const status = (e as Partial<ApiRequestError> | null)?.status;
        // The SSH proxy maps a denied Jupyter request to HTTP 422.
        if (status === 401 || status === 403 || status === 404 || status === 422) {
          forgetDirectory(listingCache, path);
          reportListing(path);
          setEntries(undefined);
          setExpandedFolders(new Set());
        }
        setError(e instanceof Error ? e.message : String(e));
        setStatus("error");
      })
      .finally(() => { pendingRenames = null; });
    return () => {
      listing.onRename?.delete(receiveRename);
      controller.abort();
    };
  }, [id, path, revision, workspace.revision, reportListing, listingCache]);

  const sort = useContext(ProjectSortContext);
  const shown = search
    ? searchLoadedEntries(listingCache, path, normalizeSearchText(search), expanded)
    : sort ? sortEntries(entries ?? [], sort, item => item.last_modified) : entries ?? [];
  const searchStatus = !id ? "disconnected" : status !== "ready" ? status
    : shown.length ? "matches" : "empty";
  useLayoutEffect(() => {
    if (search && !nested) onSearchStatus?.(search, searchStatus);
  }, [search, searchStatus, nested, onSearchStatus]);
  async function remove() {
    if (!id || !deleteEntry?.last_modified || deleting || deleteBlocked) return;
    const target = { connectionId: id, path: deleteEntry.path };
    setDeleting(true);
    setDeleteError("");
    try {
      const url =
        jupyterFileUrl(target) +
        "&" +
        new URLSearchParams({
          expectedLastModified: deleteEntry.last_modified,
        });
      await api(url, { method: "DELETE" });
      const parent = parentPath(target.path);
      const listing = listingCache.get(parent);
      if (listing?.entries) {
        listing.entries = listing.entries.filter((entry) => entry.path !== target.path);
        if (parent === path) setEntries(listing.entries);
      }
      setDeleteEntry(undefined);
      props.onDeleted?.(target);
      refresh(parent);
    } catch (reason) {
      setDeleteError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setDeleting(false);
    }
  }
  async function createNotebook(directory: string) {
    if (onCreateNotebook) await onCreateNotebook(directory);
    else if (await workspace.createNotebook(directory)) onOpened();
    if (directory !== path) expandFolder(directory, true);
    refresh(directory);
  }
  function expandFolder(child: string, open: boolean) {
    const listing = listingCache.get(path);
    const next = new Set(search ? expanded : listing?.expanded ?? expandedFolders);
    if (open) next.add(child);
    else next.delete(child);
    if (search) {
      setSearchExpansion({ query: search, folders: next });
      return;
    }
    if (listing) listing.expanded = next;
    setExpandedFolders(next);
  }
  // Follow one component of the path per listing. Reopening or refreshing a
  // branch after a reveal must not move focus back to the file.
  const retriedReveal = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!reveal || search || status !== "ready" || !id) return;
    const prefix = path ? path + "/" : "";
    if (!reveal.path.startsWith(prefix)) return;
    if (revealProgress.has(path)) return;
    const end = reveal.path.indexOf("/", prefix.length);
    const child = end < 0 ? reveal.path : reveal.path.slice(0, end);
    const entry = entries?.find((item) => item.path === child);
    if (!entry || (end >= 0 && entry.type !== "directory")) {
      // The active tab may refer to a file added after the last listing.
      if (retriedReveal.current !== reveal.sequence) {
        retriedReveal.current = reveal.sequence;
        setStatus("loading");
        refresh(path);
        return;
      }
      revealProgress.add(path);
      onNotify?.("Не удалось найти файл в каталоге Jupyter.", "error");
      return;
    }
    if (entry.type === "notebook" && busy) return;
    revealProgress.add(path);
    if (end < 0) {
      selectPath(entry.path);
      focusNotebookRow(entry.path, true);
    } else if (!expanded.has(entry.path)) expandFolder(entry.path, true);
  });
  async function copyPath(value: string) {
    try {
      await writeClipboardText(value);
      onNotify?.("Путь скопирован", "success");
    } catch {
      onNotify?.("Не удалось скопировать путь", "error");
    }
  }
  async function openEntry(entry: JupyterEntry, append = false) {
    if (entry.type === "directory")
      expandFolder(entry.path, !expanded.has(entry.path));
    else if (entry.type === "file" && id)
      await onOpenFile({ connectionId: id, path: entry.path }, append);
    else if (onOpenNotebook) await onOpenNotebook(entry.path, append);
    else if (await workspace.openNotebook(entry.path)) onOpened();
  }
  const firstLoad = !!connection && status === "loading" && !entries;
  const cannotDisconnect = disconnecting || !workspace.canDisconnect;
  async function disconnect() {
    setDisconnecting(true);
    try {
      await (onDisconnect ?? workspace.disconnect)();
    } finally {
      setDisconnecting(false);
    }
  }
  const actions = !path && !nested && !search && (
    connection ? (
      <>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <IconButton label="Создать в Jupyter" disabled={!!busy || status !== "ready"}>
              <Plus size={14} />
            </IconButton>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              className="dropdown-menu project-context-menu"
              align="end"
              sideOffset={4}
              collisionPadding={8}
            >
              <DropdownMenu.Item onSelect={() => setCreateIn(path)}>
                <FilePlus size={16} /> Новый файл…
              </DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => void createNotebook(path)}>
                <Notebook size={16} /> Новый ноутбук
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        {mount ? (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <IconButton label="Действия Jupyter"><DotsThree size={16} weight="bold" /></IconButton>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="dropdown-menu project-context-menu"
                align="end" sideOffset={4} collisionPadding={8}>
                <DropdownMenu.Item disabled={status === "loading"} onSelect={() => refresh()}>
                  <ArrowClockwise size={16} /> Обновить каталог
                </DropdownMenu.Item>
                <DropdownMenu.Item disabled={cannotDisconnect} onSelect={() => void disconnect()}>
                  <Plugs size={16} /> Отключить Jupyter
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        ) : (
          <>
            <IconButton label="Обновить каталог Jupyter" disabled={status === "loading"}
              onClick={() => refresh()}>
              <ArrowClockwise size={14} />
            </IconButton>
            <IconButton label="Отключить Jupyter" disabled={cannotDisconnect}
              onClick={() => void disconnect()}>
              {disconnecting ? <Spinner /> : <Plugs size={14} />}
            </IconButton>
          </>
        )}
      </>
    ) : (
      <IconButton label="Подключить Jupyter" disabled={!!busy} onClick={onConnect}>
        {busy ? <Spinner /> : <Plugs size={14} />}
      </IconButton>
    )
  );
  return (
    <section
      ref={section}
      className={nested && firstLoad ? "jupyter-directory jupyter-directory-pending" : "jupyter-directory"}
      aria-label="Каталог Jupyter"
      aria-busy={!!id && status === "loading"}
    >
      {actions && (mount
        ? mount.actionsTarget && createPortal(actions, mount.actionsTarget)
        : <div className="jupyter-directory-actions">{actions}</div>)}
      {connection && (
        <>
          {search && !nested && !!shown.length && (
            <p className="jupyter-tree-note project-search-scope">
              Jupyter · загруженные папки
            </p>
          )}
          {firstLoad && nested && !search && (
            <span
              className="project-folder-loading jupyter-folder-loading"
              role="status"
              aria-label="Загрузка каталога"
            >…</span>
          )}
          {firstLoad && !nested && (search ? !onSearchStatus : mount || path) && (
            <div className="jupyter-tree-note" role="status">
              <Spinner /> Загрузка каталога…
            </div>
          )}
          {error && (
            <p className="jupyter-error" role="alert">
              {error}
            </p>
          )}
          {["open", "create", "disconnect"].includes(
            workspace.errorKind ?? "",
          ) && (
            <p className="jupyter-error" role="alert">
              {workspace.error}
            </p>
          )}
          {status === "ready" && !search && entries && !shown.length && (
            <p className="jupyter-tree-note project-empty-folder" style={{ paddingLeft: 12 + (level - 1) * 14 + 18 }}>
              Пустая папка
            </p>
          )}
          {shown.map((entry) => {
            const directory = entry.type === "directory";
            const notebook = entry.type === "notebook";
            const selected = integrated || selectedPath
              ? entry.path === selectedPath
              : notebook && entry.path === workspace.document?.path;
            const work = notebookLocks.get(entry.path);
            const canRename = notebook && !!onRenameNotebook && entry.writable !== false && !notebookBusy(entry) && !work;
            const Icon = directory ? Folder : notebook ? Notebook : File;
            const target = { connectionId: connection.id, path: entry.path };
            const openBeside =
              notebook && onOpenBeside
                ? () => onOpenBeside(entry.path)
                : entry.type === "file" && onOpenFileBeside
                  ? () => onOpenFileBeside(target)
                  : undefined;
            return (
              <div key={entry.path} role="none">
                <div className="jupyter-directory-entry">
                  <ContextMenu.Root>
                    <ContextMenu.Trigger asChild>
                      <button
                        type="button"
                        title={work ? entry.path + "\n" + workTitle(work) : entry.path}
                        role="treeitem"
                        {...(sort && !search && fileRowLabel(entry.name, entry.last_modified))}
                        data-remote-path={entry.path}
                        tabIndex={integrated ? -1 : undefined}
                        aria-level={level}
                        aria-expanded={
                          directory
                            ? expanded.has(entry.path)
                            : undefined
                        }
                        aria-selected={selected}
                        onContextMenu={(event) => {
                          restoreMenuFocus.current = false;
                          event.currentTarget.focus({ preventScroll: true });
                        }}
                        style={{
                          ...workStyle(work),
                          paddingLeft:
                            12 + (level - 1) * 14 + (directory ? 0 : 18),
                        }}
                        draggable={!directory && !!workspaceId}
                        onDragStart={(event) => {
                          if (!directory)
                            startCatalogDrag(event.dataTransfer, workspaceId, {
                              kind: notebook ? "notebook" : "remote",
                              ...target,
                            });
                        }}
                        className={
                          "project-file-row" + (directory ? " project-folder-row" : "") +
                          (work ? " agent-work-active" : "") +
                          (selected ? " selected" : "")
                        }
                        disabled={notebook && !!busy}
                        aria-keyshortcuts={canRename ? "F2" : undefined}
                        onKeyDownCapture={(event) => {
                          if ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey &&
                              (event.code === "KeyC" || event.key.toLowerCase() === "c")) {
                            event.preventDefault();
                            event.stopPropagation();
                            if (!event.repeat) void copyPath(entry.path);
                            return;
                          }
                          if (event.key === "F2" && canRename && !event.repeat) {
                            event.preventDefault();
                            event.stopPropagation();
                            onRenameNotebook?.(entry, restoreRenameFocus);
                          }
                        }}
                        {...(directory
                          ? { onClick: () => void openEntry(entry) }
                          : fileOpenEvents(
                              (append) => void openEntry(entry, append),
                            ))}
                      >
                        {directory && (
                          <CaretRight
                            size={12}
                            className={expanded.has(entry.path) ? "expanded" : ""}
                          />
                        )}
                        <Icon
                          size={15}
                          data-document-kind={notebook ? "notebook" : undefined}
                        />
                        <span className="project-file-name">
                          {search ? (
                            <>
                              <SearchHighlight
                                text={entry.name}
                                query={search}
                                searchText={entry.path}
                                textOffset={entry.path.length - entry.name.length}
                              />
                              {entry.path.includes("/") && (
                                <small>
                                  <SearchHighlight text={parentPath(entry.path)} query={search} searchText={entry.path} />
                                </small>
                              )}
                            </>
                          ) : entry.name}
                        </span>
                        <AgentFileLock work={work} />
                        {sort && !search && <ModifiedTime value={entry.last_modified} />}
                      </button>
                    </ContextMenu.Trigger>
                    <ContextMenu.Portal>
                      <ContextMenu.Content
                        aria-label={`Действия с ${entry.name}`}
                        className="dropdown-menu project-context-menu"
                        collisionPadding={8}
                        onEscapeKeyDown={() => { restoreMenuFocus.current = true; }}
                        onCloseAutoFocus={(event) => {
                          event.preventDefault();
                          if (restoreMenuFocus.current) focusNotebookRow(entry.path);
                        }}
                      >
                        <ContextMenu.Label className="project-menu-label">
                          {entry.name}
                        </ContextMenu.Label>
                        <ContextMenu.Item
                          onSelect={() => void openEntry(entry)}
                        >
                          {directory ? (
                            <Folder size={16} />
                          ) : (
                            <PencilSimple size={16} />
                          )}
                          {directory ? (expanded.has(entry.path) ? "Свернуть" : "Открыть") : work ? "Открыть" : "Редактировать"}
                        </ContextMenu.Item>
                        {!directory && (!notebook || onOpenNotebook) && (
                          <ContextMenu.Item onSelect={() => void openEntry(entry, true)}>
                            <PlusSquare size={16} /> Открыть в новой вкладке
                          </ContextMenu.Item>
                        )}
                        {openBeside && (
                          <ContextMenu.Item onSelect={openBeside}>
                            <Columns size={16} /> Открыть в соседней колонке
                          </ContextMenu.Item>
                        )}
                        <ContextMenu.Item onSelect={() => {
                          restoreMenuFocus.current = true;
                          void copyPath(entry.path);
                        }}>
                          <Copy size={16} /> Копировать путь
                        </ContextMenu.Item>
                        {notebook && onRenameNotebook && (
                          <ContextMenu.Item
                            disabled={!canRename}
                            onSelect={() => onRenameNotebook(entry, restoreRenameFocus)}
                          >
                            <PencilSimple size={16} /> Переименовать…
                            <span className="project-menu-shortcut">F2</span>
                          </ContextMenu.Item>
                        )}
                        {directory ? (
                          <>
                            <ContextMenu.Item
                              disabled={!!busy}
                              onSelect={() => setCreateIn(entry.path)}
                            >
                              <FilePlus size={16} /> Новый файл…
                            </ContextMenu.Item>
                            <ContextMenu.Item
                              disabled={!!busy}
                              onSelect={() => void createNotebook(entry.path)}
                            >
                              <Notebook size={16} /> Новый ноутбук
                            </ContextMenu.Item>
                          </>
                        ) : (
                          <ContextMenu.Item asChild>
                            <a
                              href={jupyterFileUrl(target, "/download")}
                              download
                            >
                              <DownloadSimple size={16} /> Скачать
                            </a>
                          </ContextMenu.Item>
                        )}
                        {!directory && (
                          <>
                            <ContextMenu.Separator className="project-menu-separator" />
                            <ContextMenu.Item
                              className="project-menu-delete"
                              disabled={
                                !!work || notebookBusy(entry) || entry.writable === false || !entry.last_modified
                              }
                              onSelect={() => {
                                setDeleteError("");
                                setDeleteEntry(entry);
                              }}
                            >
                              <Trash size={16} /> Удалить…
                            </ContextMenu.Item>
                          </>
                        )}
                      </ContextMenu.Content>
                    </ContextMenu.Portal>
                  </ContextMenu.Root>
                </div>
                {directory && expanded.has(entry.path) && (
                  <div role="group">
                    <DirectoryBranch
                      {...props}
                      nested
                      filter=""
                      reveal={search ? undefined : reveal}
                      directoryPath={entry.path}
                      level={level + 1}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </>
      )}
      {connection && deleteEntry && (
        <Modal
          open
          dismissible={!deleting}
          title={
            deleteEntry.type === "notebook"
              ? "Удалить ноутбук Jupyter?"
              : "Удалить файл Jupyter?"
          }
          onOpenChange={(open) => {
            if (!open) setDeleteEntry(undefined);
          }}
        >
          <p>
            Файл <strong>{deleteEntry.path}</strong> будет удалён с сервера{" "}
            {connection.host}.
          </p>
          <p className="muted">
            Если файл открыт, его содержимое и несохранённые правки останутся во
            вкладке.
          </p>
          {deleteLock && <p role="status">{workTitle(deleteLock)}</p>}
          {deleteError && (
            <p className="jupyter-error" role="alert">
              {deleteError}
            </p>
          )}
          <div className="modal-actions">
            <button
              type="button"
              className="button"
              autoFocus
              disabled={deleting}
              onClick={() => setDeleteEntry(undefined)}
            >
              Отмена
            </button>
            <button
              type="button"
              className="button danger"
              disabled={deleting || deleteBlocked}
              onClick={() => void remove()}
            >
              {deleting && <Spinner />}Удалить
            </button>
          </div>
        </Modal>
      )}
      {connection && createIn !== undefined && (
        <JupyterNameDialog
          connectionId={connection.id}
          directory={createIn}
          onClose={() => setCreateIn(undefined)}
          onCreated={(entry) => {
            if (createIn !== path) expandFolder(createIn, true);
            refresh(createIn);
            return openEntry(entry, true).catch((reason) =>
              setError(reason instanceof Error ? reason.message : String(reason)),
            );
          }}
        />
      )}
    </section>
  );
}

function JupyterNameDialog({
  connectionId,
  directory,
  onClose,
  onCreated,
}: {
  connectionId: string;
  directory: string;
  onClose: () => void;
  onCreated: (entry: JupyterEntry) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      dismissible={!busy}
      title="Новый файл Jupyter"
      description={directory ? `Папка ${directory}/` : undefined}
    >
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          const form = event.currentTarget;
          if (
            name === "." ||
            name === ".." ||
            /[/\\\u0000-\u001f\u007f]/.test(name)
          ) {
            setError("Укажите имя файла без пути.");
            return;
          }
          setBusy(true);
          setError("");
          const path = directory ? `${directory}/${name}` : name;
          try {
            const entry = await api<JupyterEntry>(
              connectionPath(connectionId) + "/files",
              {
                method: "POST",
                body: JSON.stringify({ path }),
              },
            );
            // A connection switch can dismiss this dialog while the POST is in flight.
            if (form.isConnected) await onCreated(entry);
            if (form.isConnected) onClose();
          } catch (error) {
            setError(error instanceof Error ? error.message : String(error));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Имя файла
          <input
            required
            maxLength={4096}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {error && (
          <p className="jupyter-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button
            type="submit"
            className="button primary"
            disabled={busy || !name}
          >
            {busy && <Spinner />} Создать
          </button>
        </div>
      </form>
    </Modal>
  );
}
