import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ArrowClockwise,
  ClockCounterClockwise,
  Database,
  MagnifyingGlass,
  Plus,
  TextAlignLeft,
  X,
} from "@phosphor-icons/react";
import type { Connection, QueryRun, QuerySource } from "../../shared/types";
import { api } from "../api";
import {
  findRelevantMatch,
  prepareSearchQuery,
  relevanceScore,
} from "../../shared/search-relevance";
import { searchSnippet } from "../../shared/workspace-search";
import { ErrorBox, IconButton } from "./UI";
import { ConnectionIcon, connectionTypeNames } from "./ConnectionIcon";
import type { MetadataStore } from "../metadata-store";
import SourceSchemaTree, { type ExplorerSourceView } from "./SourceSchemaTree";
import SearchHighlight from "./SearchHighlight";
import { treeRows, type ExplorerFile } from "./project-tree-actions";
import ProjectFileTree, {
  type ProjectDocumentOpener,
  type ProjectFileTreeView,
  type RemoteFileTreeRenderer,
} from "./ProjectFileTree";
import { duckDBExportFolder } from "../../shared/query-exports";
import { LOCAL_DUCKDB_ID } from "../../shared/local-duckdb";
import type { ProjectTextFile } from "../../shared/project-files";
import type {
  ProjectFileDeleter,
  ProjectFileMover,
} from "../project-file-drafts";
export type { ExplorerSourceView } from "./SourceSchemaTree";
export type ExplorerKind = "sources" | "queries" | "history";
export interface ProjectExplorerView extends ProjectFileTreeView {
  scrollTop: number;
  search?: string;
}
export default function Explorer({
  kind,
  connections,
  activeConnectionId,
  onConnectionChange,
  metadata,
  sourceViews,
  onOpenConnections,
  onOpenDocument,
  onOpenSource,
  queryRevision,
  onNotify,
  onClose,
  workspaceId = "",
  fileView,
  activeFile,
  onOpenFile,
  onOpenFileBeside,
  remoteFiles,
  remoteConnected,
  revealNotebookMount,
  onMoveFile,
  onDeleteFile,
  fileRevision = 0,
}: {
  kind: ExplorerKind;
  connections: Connection[];
  activeConnectionId: string;
  onConnectionChange: (id: string) => void;
  metadata: MetadataStore;
  sourceViews?: Map<string, ExplorerSourceView>;
  onOpenConnections: () => void;
  onOpenDocument?: ProjectDocumentOpener;
  onOpenSource: (q: QuerySource, run?: QueryRun, append?: boolean) => void;
  queryRevision: number;
  onNotify: (m: string, t?: "error" | "success" | "info") => void;
  onClose?: () => void;
  workspaceId?: string;
  fileView?: ProjectExplorerView;
  activeFile?: () => ExplorerFile | undefined;
  onOpenFile?: (file: ProjectTextFile, append?: boolean) => void;
  onOpenFileBeside?: (file: ProjectTextFile) => void;
  revealNotebookMount?: number;
  remoteFiles?: RemoteFileTreeRenderer;
  remoteConnected?: boolean;
  onMoveFile?: ProjectFileMover;
  onDeleteFile?: ProjectFileDeleter;
  fileRevision?: number;
}) {
  const [filters, setFilters] = useState<Record<ExplorerKind, string>>({
    sources: "",
    queries: fileView?.search ?? "",
    history: "",
  });
  const filter = filters[kind];
  const [fullNames, setFullNames] = useState(false);
  const setFilter = (value: string) => {
    if (kind === "queries" && fileView) fileView.search = value;
    setFilters((current) => ({ ...current, [kind]: value }));
  };
  const searchInput = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const files = kind === "queries" && !!onOpenFile;
  const pendingSearchKey = useRef<{
    query: string;
    key: string;
    alt: boolean;
  } | null>(null);
  function navigateResults(key: string, alt: boolean) {
    const body = bodyRef.current;
    if (!body) return;
    const rows = treeRows(body);
    const row = key === "ArrowUp" ? rows.at(-1) : rows[0];
    if (
      body.querySelector('[role="tree"][aria-busy="true"]') ||
      (!row && body.querySelector('[aria-busy="true"]'))
    ) {
      pendingSearchKey.current = { query: filter, key, alt };
      return;
    }
    if (!row) return;
    row.focus();
    if (key === "Enter")
      row.dispatchEvent(
        new MouseEvent("click", { bubbles: true, altKey: alt }),
      );
  }
  useLayoutEffect(() => {
    if (kind === "queries" && fileView && bodyRef.current)
      bodyRef.current.scrollTop = fileView.scrollTop;
  }, [kind, fileView]);
  const [fileActionsTarget, setFileActionsTarget] =
    useState<HTMLDivElement | null>(null);
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [history, setHistory] = useState<QueryRun[]>([]);
  const localViews = useRef(new Map<string, ExplorerSourceView>());
  const views = sourceViews || localViews.current;
  const metadataId = kind === "sources" ? activeConnectionId : "";
  const subscribe = useCallback(
    (listener: () => void) => metadata.subscribe(metadataId, listener),
    [metadata, metadataId],
  );
  const getSnapshot = useCallback(
    () => metadata.getSnapshot(metadataId),
    [metadata, metadataId],
  );
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const source = connections.find((c) => c.id === activeConnectionId);
  const listLoading =
    kind === "sources"
      ? snapshot.status === "loading"
      : kind === "history" && historyLoading;
  function reload() {
    if (kind === "sources") {
      if (activeConnectionId) metadata.refresh(activeConnectionId);
      return;
    }
    setRefreshRevision((value) => value + 1);
  }
  useEffect(() => {
    if (source && kind === "sources") metadata.activate(source.id, source);
  }, [metadata, source, kind]);
  const searchingCatalog = !!metadataId && !!filter.trim();
  useEffect(() => {
    if (searchingCatalog && metadata.onDemand)
      return metadata.searchCatalog(metadataId);
  }, [metadata, metadataId, searchingCatalog]);
  useEffect(() => {
    if (kind !== "history") return;
    const controller = new AbortController();
    const { signal } = controller;
    setHistoryLoading(true);
    setError(null);
    const request = api<QueryRun[]>("/api/query-runs?limit=30", {
      signal,
    }).then((items) => {
      if (!signal.aborted) setHistory(items);
    });
    void request
      .catch((e: Error) => {
        if (!signal.aborted) setError(e);
      })
      .finally(() => {
        if (!signal.aborted) setHistoryLoading(false);
      });
    return () => controller.abort();
  }, [kind, queryRevision, refreshRevision]);
  const title =
    kind === "sources"
      ? "Источники данных"
      : kind === "queries"
        ? "Проводник проекта"
        : "История запросов";
  const search = filter.trim();
  const query = useMemo(() => prepareSearchQuery(search), [search]);
  const visibleHistory = useMemo(() => {
    if (!search || kind !== "history")
      return history.map((run) => ({ run, snippet: undefined }));
    return history
      .flatMap((run) => {
        const body = findRelevantMatch(run.source.sql, query);
        return body
          ? [
              {
                run,
                snippet: searchSnippet(run.source.sql, body.match).text,
                score: relevanceScore({ ...body, rank: 5 }),
              },
            ]
          : [];
      })
      .sort((a, b) => b.score - a.score);
  }, [history, query, search, kind]);
  return (
    <aside
      className={`explorer ${onClose ? "explorer-drawer" : ""}${kind === "sources" && fullNames ? " explorer-full-names" : ""}${files ? " explorer-files" : ""}`}
      data-explorer-section={kind}
      aria-label={title}
      onKeyDown={(event) => {
        if (!files || event.defaultPrevented || event.nativeEvent.isComposing)
          return;
        const target = event.target as HTMLElement;
        if (
          target !== searchInput.current &&
          !target.closest(".project-file-tree")
        )
          return;
        if (
          target !== searchInput.current &&
          target.closest("input,textarea,form")
        )
          return;
        const mod = event.metaKey || event.ctrlKey;
        if (
          (mod &&
            (event.code === "KeyF" || event.key.toLowerCase() === "f") &&
            !event.shiftKey &&
            !event.altKey) ||
          (!mod && event.key === "/" && target !== searchInput.current)
        ) {
          event.preventDefault();
          searchInput.current?.focus();
          searchInput.current?.select();
        } else if (target === searchInput.current && !mod && bodyRef.current) {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            if (filter) setFilter("");
            else
              bodyRef.current
                .querySelector<HTMLElement>('[role="tree"]')
                ?.focus();
          } else if (["Enter", "ArrowDown", "ArrowUp"].includes(event.key)) {
            event.preventDefault();
            if (!event.repeat) navigateResults(event.key, event.altKey);
          }
        }
      }}
    >
      <div className="explorer-toolbar">
        <div className="explorer-search search-field">
          <MagnifyingGlass size={14} aria-hidden="true"
            data-tooltip={files ? "Поиск по имени или пути" : `Поиск: ${title}`}
            data-shortcut={files ? "Mod+F" : undefined}
          />
          <input
            ref={searchInput}
            aria-label={`Поиск: ${title}`}
            data-shortcut={files ? "Mod+F" : undefined}
            value={filter}
            maxLength={files ? 200 : undefined}
            onBlur={() => {
              pendingSearchKey.current = null;
            }}
            onChange={(e) => {
              pendingSearchKey.current = null;
              setFilter(e.target.value);
            }}
            placeholder={files ? "Поиск по имени или пути" : "Поиск…"}
          />
          {filter && (
            <IconButton
              label="Очистить поиск"
              data-shortcut={files ? "Escape" : undefined}
              onClick={() => {
                setFilter("");
                searchInput.current?.focus();
              }}
            >
              <X size={14} />
            </IconButton>
          )}
        </div>
        <div className="explorer-actions">
          {files && <span className="project-tree-title">Файлы</span>}
          {files && (
            <div ref={setFileActionsTarget} className="project-tree-actions" />
          )}
          {kind === "sources" && (
            <>
              <IconButton
                label="Показывать названия целиком"
                aria-pressed={fullNames}
                onClick={() => setFullNames((value) => !value)}
              >
                <TextAlignLeft size={14} />
              </IconButton>
              <IconButton label="Добавить источник" onClick={onOpenConnections}>
                <Plus size={14} />
              </IconButton>
            </>
          )}
          <IconButton
            label="Обновить список"
            onClick={reload}
            disabled={listLoading}
          >
            <ArrowClockwise size={14} className={listLoading ? "spin" : ""} />
          </IconButton>
          {onClose && (
            <IconButton label="Закрыть обозреватель" onClick={onClose}>
              <X size={14} />
            </IconButton>
          )}
        </div>
      </div>
      <div
        ref={bodyRef}
        className={
          kind === "queries" && onOpenFile
            ? "explorer-body explorer-files-body"
            : "explorer-body"
        }
        onScroll={(event) => {
          if (kind === "queries" && fileView)
            fileView.scrollTop = event.currentTarget.scrollTop;
        }}
      >
        {kind === "history" && error && (
          <ErrorBox
            className="explorer-error"
            error={error}
            title="Не удалось загрузить историю запросов."
            actions={
              <button type="button" className="text-button" onClick={reload}>
                Повторить
              </button>
            }
          />
        )}
        {kind === "sources" && (
          <>
            <div className="explorer-section-label">
              ПОДКЛЮЧЕНИЯ <span>{connections.length}</span>
            </div>
            {connections.map((c) => (
              <button
                key={c.id}
                className={`connection-tree-item ${c.id === activeConnectionId ? "active" : ""}`}
                aria-pressed={c.id === activeConnectionId}
                title={
                  c.id === LOCAL_DUCKDB_ID
                    ? c.name
                    : `${c.name} · ${connectionTypeNames[c.engine]}`
                }
                onClick={() => onConnectionChange(c.id)}
              >
                <ConnectionIcon engine={c.engine} />
                <span className="connection-tree-name">
                  <SearchHighlight text={c.name} query={filter} />
                </span>
                {c.id === activeConnectionId && <span className="status-dot" />}
              </button>
            ))}
            {source && (
              <SourceSchemaTree
                source={source}
                metadata={metadata}
                snapshot={snapshot}
                views={views}
                filter={filter}
                onOpenSource={onOpenSource}
              />
            )}
            {!connections.length && (
              <div className="explorer-placeholder">
                <Database size={24} />
                <p>
                  Данные начинаются
                  <br />с подключения
                </p>
                <button className="button small" onClick={onOpenConnections}>
                  Добавить источник
                </button>
              </div>
            )}
          </>
        )}
        {kind === "queries" && onOpenFile && (
          <ProjectFileTree
            key={workspaceId}
            view={fileView}
            activeFile={activeFile}
            exportFolder={duckDBExportFolder(connections)}
            workspaceId={workspaceId}
            filter={filter}
            revision={refreshRevision + fileRevision + queryRevision}
            onOpenFile={onOpenFile}
            onOpenFileBeside={onOpenFileBeside}
            onOpenDocument={onOpenDocument}
            remoteFiles={remoteFiles}
            remoteConnected={remoteConnected}
            revealNotebookMount={revealNotebookMount}
            onOpenSource={(source, append) =>
              onOpenSource(source, undefined, append)
            }
            onMoveFile={onMoveFile}
            onDeleteFile={onDeleteFile}
            onNotify={onNotify}
            onClearFilter={() => setFilter("")}
            onResultsReady={() => {
              const pending = pendingSearchKey.current;
              pendingSearchKey.current = null;
              if (
                pending?.query === filter &&
                document.activeElement === searchInput.current
              )
                navigateResults(pending.key, pending.alt);
            }}
            actionsTarget={fileActionsTarget}
          />
        )}
        {kind === "history" && (
          <>
            <div className="explorer-section-label">ПОСЛЕДНИЕ ЗАПУСКИ</div>
            {visibleHistory.map(({ run: r, snippet }) => (
              <button
                key={r.id}
                className="history-item"
                onClick={() => onOpenSource(r.source, r)}
              >
                <span className={`history-dot ${r.status}`} />
                <div>
                  <code>
                    {snippet ? (
                      <SearchHighlight text={snippet} query={filter} />
                    ) : (
                      r.source.sql
                        .replace(/--[^\n]*/g, "")
                        .trim()
                        .slice(0, 90)
                    )}
                  </code>
                  <small>
                    {new Date(r.startedAt).toLocaleString("ru-RU", {
                      day: "2-digit",
                      month: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}{" "}
                    ·{" "}
                    {r.status === "completed"
                      ? "Выполнен"
                      : r.status === "paused"
                        ? "Приостановлен"
                        : r.status === "failed"
                          ? "Ошибка"
                          : r.status === "cancelled"
                            ? "Отменён"
                            : r.status === "running"
                              ? "Выполняется"
                              : r.status === "cancelling"
                                ? "Отмена"
                                : "Прерван"}
                  </small>
                </div>
              </button>
            ))}
            {historyLoading && (
              <p className="explorer-empty-search" role="status">
                Загрузка…
              </p>
            )}
            {!historyLoading && !error && search && !visibleHistory.length && (
              <p className="explorer-empty-search" role="status">
                Запуски не найдены
              </p>
            )}
            {!historyLoading && !error && !search && !history.length && (
              <div className="explorer-placeholder">
                <ClockCounterClockwise size={24} />
                <p>
                  История начнётся
                  <br />с первого запроса.
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
