import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  ArrowClockwise,
  CaretRight,
  ClockCounterClockwise,
  Code,
  Database,
  MagnifyingGlass,
  Plus,
  TextAlignLeft,
  X,
} from "@phosphor-icons/react";
import type {
  Connection,
  QueryDocument,
  QueryRun,
  QuerySource,
} from "../../shared/types";
import { api } from "../api";
import {
  findRelevantMatch,
  nameRelevance,
  prepareSearchQuery,
  rankSearchItems,
  relevanceScore,
} from "../../shared/search-relevance";
import { searchSnippet } from "../../shared/workspace-search";
import { ErrorBox, IconButton } from "./UI";
import type { MetadataStore } from "../metadata-store";
import SourceSchemaTree, { type ExplorerSourceView } from "./SourceSchemaTree";
import SearchHighlight from "./SearchHighlight";
import ProjectFileTree from "./ProjectFileTree";
import { useAgentWorkLocks } from "../agents/useAgentWork";
import { AgentWorkIndicator } from "../agents/AgentWorkIndicator";
import { LOCAL_DUCKDB_ID } from "../../shared/local-duckdb";
import type { ProjectTextFile } from "../../shared/project-files";
import type {
  ProjectFileDeleter,
  ProjectFileMover,
} from "../project-file-drafts";
export type { ExplorerSourceView } from "./SourceSchemaTree";
export type ExplorerKind = "sources" | "queries" | "history";
export default function Explorer({
  kind,
  connections,
  activeConnectionId,
  onConnectionChange,
  metadata,
  sourceViews,
  onOpenConnections,
  onOpenQuery,
  onOpenSource,
  queryRevision,
  onNotify,
  onClose,
  workspaceId = "",
  onOpenFile,
  onOpenFileBeside,
  remoteFiles,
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
  onOpenQuery: (q: QueryDocument) => void;
  onOpenSource: (q: QuerySource, run?: QueryRun) => void;
  queryRevision: number;
  onNotify: (m: string, t?: "error" | "success" | "info") => void;
  onClose?: () => void;
  workspaceId?: string;
  onOpenFile?: (file: ProjectTextFile) => void;
  onOpenFileBeside?: (file: ProjectTextFile) => void;
  remoteFiles?: (filter: string) => ReactNode;
  onMoveFile?: ProjectFileMover;
  onDeleteFile?: ProjectFileDeleter;
  fileRevision?: number;
}) {
  const workLocks = useAgentWorkLocks();
  const [filters, setFilters] = useState<Record<ExplorerKind, string>>({
    sources: "",
    queries: "",
    history: "",
  });
  const filter = filters[kind];
  const [fullNames, setFullNames] = useState(false);
  const setFilter = (value: string) =>
    setFilters((current) => ({ ...current, [kind]: value }));
  const searchInput = useRef<HTMLInputElement>(null);
  const [fileActionsTarget, setFileActionsTarget] =
    useState<HTMLDivElement | null>(null);
  const [queries, setQueries] = useState<QueryDocument[]>([]);
  const [treeRevision, setTreeRevision] = useState(0);
  const [savedExpanded, setSavedExpanded] = useState(false);
  const [history, setHistory] = useState<QueryRun[]>([]);
  const localViews = useRef(new Map<string, ExplorerSourceView>());
  const views = sourceViews || localViews.current;
  const subscribe = useCallback(
    (listener: () => void) => metadata.subscribe(activeConnectionId, listener),
    [metadata, activeConnectionId],
  );
  const getSnapshot = useCallback(
    () => metadata.getSnapshot(activeConnectionId),
    [metadata, activeConnectionId],
  );
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const source = connections.find((c) => c.id === activeConnectionId);
  async function reload() {
    if (kind === "sources") {
      if (activeConnectionId) metadata.refresh(activeConnectionId);
      return;
    }
    setLoading(true);
    if (kind === "queries") setTreeRevision((value) => value + 1);
    setError(null);
    try {
      if (kind === "queries")
        setQueries(await api<QueryDocument[]>("/api/queries"));
      if (kind === "history")
        setHistory(await api<QueryRun[]>("/api/query-runs?limit=30"));
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    if (source && kind === "sources") metadata.activate(source.id, source);
  }, [metadata, source, kind]);
  useEffect(() => {
    if (kind === "sources") return;
    let valid = true;
    setLoading(true);
    setError(null);
    const request =
      kind === "queries"
        ? api<QueryDocument[]>("/api/queries").then((items) => {
            if (valid) setQueries(items);
          })
        : api<QueryRun[]>("/api/query-runs?limit=30").then((items) => {
            if (valid) setHistory(items);
          });
    void request
      .catch((e: Error) => {
        if (valid) setError(e);
      })
      .finally(() => {
        if (valid) setLoading(false);
      });
    return () => {
      valid = false;
    };
  }, [kind, queryRevision]);
  const title =
    kind === "sources"
      ? "Источники данных"
      : kind === "queries"
        ? "Проводник проекта"
        : "История запросов";
  const search = filter.trim();
  const query = useMemo(() => prepareSearchQuery(search), [search]);
  const visibleQueries = useMemo(() => {
    if (!search || kind !== "queries") return queries;
    return rankSearchItems(queries, (item) => {
      const body = findRelevantMatch(item.sql, query);
      return Math.max(
        relevanceScore(nameRelevance(item.name, query)),
        body ? relevanceScore({ ...body, rank: 5 }) : 0,
      );
    }).map((hit) => hit.item);
  }, [queries, query, search, kind]);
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
      className={`explorer ${onClose ? "explorer-drawer" : ""}${kind === "sources" && fullNames ? " explorer-full-names" : ""}`}
      aria-label={title}
    >
      <div className="explorer-toolbar">
        <div className="explorer-search">
          <MagnifyingGlass size={14} aria-hidden="true" />
          <input
            ref={searchInput}
            aria-label={`Поиск: ${title}`}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Поиск…"
          />
          {filter && (
            <IconButton
              label="Очистить поиск"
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
          {kind === "queries" && onOpenFile && (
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
            disabled={
              kind === "sources" ? snapshot.status === "loading" : loading
            }
          >
            <ArrowClockwise
              size={14}
              className={
                (kind === "sources" ? snapshot.status === "loading" : loading)
                  ? "spin"
                  : ""
              }
            />
          </IconButton>
          {onClose && (
            <IconButton label="Закрыть обозреватель" onClick={onClose}>
              <X size={14} />
            </IconButton>
          )}
        </div>
      </div>
      <div className="explorer-body">
        {kind !== "sources" && error && (
          <ErrorBox
            className="explorer-error"
            error={error}
            title={
              kind === "queries"
                ? "Не удалось загрузить сохранённые запросы."
                : "Не удалось загрузить историю запросов."
            }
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
                    : `${c.name} · ${c.engine === "clickhouse" ? "ClickHouse" : "Trino"}`
                }
                onClick={() => onConnectionChange(c.id)}
              >
                <Database size={16} aria-hidden="true" />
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
        {kind === "queries" && (
          <>
            {onOpenFile && (
              <ProjectFileTree
                workspaceId={workspaceId}
                filter={filter}
                revision={treeRevision + fileRevision}
                onOpenFile={onOpenFile}
                onOpenFileBeside={onOpenFileBeside}
                onOpenSource={onOpenSource}
                onMoveFile={onMoveFile}
                onDeleteFile={onDeleteFile}
                onNotify={onNotify}
                onClearFilter={() => setFilter("")}
                actionsTarget={fileActionsTarget}
              />
            )}
            {remoteFiles?.(filter)}
            {queries.length > 0 && (
              <button
                type="button"
                className="explorer-section-label project-saved-heading"
                aria-expanded={savedExpanded || !!search}
                onClick={() => setSavedExpanded((value) => !value)}
              >
                <CaretRight
                  size={12}
                  style={{
                    transform:
                      savedExpanded || search ? "rotate(90deg)" : undefined,
                  }}
                />
                Сохранённые SQL <span>{queries.length}</span>
              </button>
            )}
            {(savedExpanded || !!search) &&
              visibleQueries.map((q) => (
                <button
                  key={q.id}
                  className={`saved-query-item${workLocks.some((work) => work.target.kind === "query" && work.target.id === q.id) ? " agent-work-active" : ""}`}
                  title={q.name.endsWith(".sql") ? q.name : q.name + ".sql"}
                  onClick={() => onOpenQuery(q)}
                >
                  <Code size={15} />
                  <span>
                    <SearchHighlight
                      text={q.name.endsWith(".sql") ? q.name : q.name + ".sql"}
                      query={filter}
                    />
                  </span>
                  <AgentWorkIndicator
                    compact
                    work={workLocks.find(
                      (work) =>
                        work.target.kind === "query" && work.target.id === q.id,
                    )}
                  />
                </button>
              ))}
          </>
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
            {!loading && !error && search && !visibleHistory.length && (
              <p className="explorer-empty-search" role="status">
                Запуски не найдены
              </p>
            )}
            {!loading && !error && !search && !history.length && (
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
        {kind !== "sources" && loading && (
          <p className="explorer-empty-search" role="status">
            Загрузка…
          </p>
        )}
      </div>
    </aside>
  );
}
