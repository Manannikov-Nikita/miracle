import { useEffect, useMemo, useReducer } from "react";
import {
  CaretDown,
  CaretRight,
  Database,
  Hash,
  Table,
  TextT,
} from "@phosphor-icons/react";
import { duckdbIdentifier } from "../../shared/local-duckdb";
import { JDBC_DEFAULT_SCHEMA } from "../../shared/jdbc";
import { jdbcTablePreview } from "../jdbc-sql";
import {
  sameTrinoCatalog,
  trinoIdentifier,
} from "../../shared/trino-identifiers";
import type { Connection, QuerySource, SchemaTable } from "../../shared/types";
import {
  metadataSchemaKey,
  metadataTableKey,
  type MetadataSnapshot,
  type MetadataStore,
  type SchemaMetadata,
} from "../metadata-store";
import { ErrorBox, Spinner } from "./UI";
import SearchHighlight from "./SearchHighlight";
import {
  nameRelevance,
  prepareSearchQuery,
  rankSearchItems,
  relevanceScore,
} from "../../shared/search-relevance";

export interface ExplorerSourceView {
  expandedSchemas: Set<string>;
  expandedTables: Set<string>;
  limits: Record<string, number>;
}

const pageSize = 100;
const schemaTitle = (schema: string, jdbc: boolean) =>
  jdbc && schema === JDBC_DEFAULT_SCHEMA ? "По умолчанию" : schema;
const schemaLabel = (scope: { catalog?: string; schema: string }, jdbc: boolean) =>
  [scope.catalog, schemaTitle(scope.schema, jdbc)].filter(Boolean).join(".");
const tableLabel = (table: SchemaTable, jdbc: boolean) =>
  jdbc && table.schema === JDBC_DEFAULT_SCHEMA
    ? table.name
    : `${schemaLabel(table, jdbc)}.${table.name}`;

export default function SourceSchemaTree({
  source,
  metadata,
  snapshot,
  views,
  filter,
  onOpenSource,
}: {
  source: Connection;
  metadata: MetadataStore;
  snapshot: MetadataSnapshot;
  views: Map<string, ExplorerSourceView>;
  filter: string;
  onOpenSource: (source: QuerySource) => void;
}) {
  const [, redraw] = useReducer((value) => value + 1, 0);
  if (!views.has(source.id))
    views.set(source.id, {
      expandedSchemas: new Set(),
      expandedTables: new Set(),
      limits: {},
    });
  const view = views.get(source.id)!;
  const jdbc = source.engine === "jdbc";
  const search = filter.trim();
  useEffect(() => {
    // Expanded folders outlive cached metadata across source changes.
    if (!metadata.onDemand || search || !view.expandedSchemas.size) return;
    for (const scope of snapshot.schemas) {
      if (!view.expandedSchemas.has(metadataSchemaKey(scope))) continue;
      if (scope.status === "idle")
        void metadata.loadTables(source.id, scope).catch(() => {});
      if (!view.expandedTables.size || scope.columnsError) continue;
      for (const table of scope.tables)
        if (!table.columns && view.expandedTables.has(metadataTableKey(table)) &&
            !metadata.getColumnError(source.id, table))
          void metadata.loadColumns(source.id, table).catch(() => {});
    }
  }, [metadata, view, source.id, snapshot.schemas, search]);
  // Completed schemas retain their table arrays while other schemas stream.
  // Re-rank only the changed schema for an active search.
  const rankSchema = useMemo(() => {
    const query = prepareSearchQuery(search);
    const score = (name: string, path = false) =>
      relevanceScore(nameRelevance(name, query, path));
    function rankTables(tables: SchemaTable[]) {
      const columnHits = new Map<
        SchemaTable,
        NonNullable<SchemaTable["columns"]>
      >();
      const hits = rankSearchItems(tables, (table) => {
        const columns = rankSearchItems(table.columns || [], (column) =>
          Math.max(
            score(column.name),
            score(`${column.name} ${column.type}`, true),
          ),
        );
        if (columns.length)
          columnHits.set(
            table,
            columns.map((hit) => hit.item),
          );
        return Math.max(
          score(table.name),
          score(tableLabel(table, jdbc), true),
          columns[0]?.score || 0,
        );
      });
      return {
        tables: hits.map((hit) => hit.item),
        bestScore: hits[0]?.score || 0,
        columnHits,
      };
    }
    const cache = new WeakMap<SchemaTable[], ReturnType<typeof rankTables>>();
    return (scope: SchemaMetadata) => {
      let result = cache.get(scope.tables);
      if (!result) {
        result = rankTables(scope.tables);
        cache.set(scope.tables, result);
      }
      return {
        scope,
        ...result,
        score: Math.max(
          score(schemaTitle(scope.schema, jdbc)),
          score(schemaLabel(scope, jdbc), true),
          result.bestScore,
        ),
      };
    };
  }, [search, jdbc]);
  const groups = useMemo(
    () =>
      search
        ? snapshot.schemas
            .map(rankSchema)
            .filter((group) => group.score > 0)
            .sort((a, b) => b.score - a.score)
        : snapshot.schemas.map((scope) => ({
            scope,
            tables: scope.tables,
            columnHits: undefined,
          })),
    [snapshot.schemas, search, rankSchema],
  );
  const schemaLimit = view.limits.schemas || pageSize;
  const searchLimit = view.limits[`search:${search}`] || pageSize;
  const searchCount = groups.reduce(
    (count, group) => count + group.tables.length,
    0,
  );
  const failedSchemas = snapshot.schemas.filter(
    (scope) => scope.error || scope.columnsError,
  );
  let searchRemaining = searchLimit;
  let searchColumnsRemaining = searchLimit;
  function changeLimit(key: string) {
    view.limits[key] = (view.limits[key] || pageSize) + pageSize;
    redraw();
  }
  function toggleSchema(scope: SchemaMetadata) {
    const key = metadataSchemaKey(scope);
    if (view.expandedSchemas.has(key)) view.expandedSchemas.delete(key);
    else {
      view.expandedSchemas.add(key);
      void metadata.loadTables(source.id, scope).catch(() => {});
    }
    redraw();
  }
  function toggleTable(table: SchemaTable) {
    const key = metadataTableKey(table);
    if (view.expandedTables.has(key)) view.expandedTables.delete(key);
    else {
      view.expandedTables.add(key);
      void metadata.loadColumns(source.id, table).catch(() => {});
    }
    redraw();
  }
  function openTable(table: SchemaTable) {
    if (jdbc) {
      onOpenSource(jdbcTablePreview(source, table));
      return;
    }
    const identifier =
      source.engine === "duckdb"
        ? duckdbIdentifier
        : source.engine === "trino"
          ? trinoIdentifier
          : (part: string) => `"${part.replaceAll('"', '""')}"`;
    const qualifier =
      source.engine === "trino" &&
      sameTrinoCatalog(table.catalog, source.catalog)
        ? undefined
        : table.catalog;
    onOpenSource({
      connectionId: source.id,
      sql: `SELECT *\nFROM ${[qualifier, table.schema, table.name]
        .filter((part): part is string => Boolean(part))
        .map(identifier)
        .join(".")}\nLIMIT 100;`,
      database: source.database,
      catalog: table.catalog || source.catalog,
      schema: table.schema,
    });
  }
  return (
    <>
      <div className="explorer-section-label schema-label">
        СХЕМЫ <span>{snapshot.schemas.length}</span>
      </div>
      {snapshot.status === "loading" && !snapshot.schemas.length && (
        <div className="explorer-loading" role="status">
          <Spinner /> Загружаем схемы…
        </div>
      )}
      {snapshot.error && (
        <ErrorBox
          className="explorer-error"
          error={snapshot.error}
          context="connection"
          engine={source.engine}
          title="Не удалось загрузить схемы."
          actions={
            <button
              type="button"
              className="text-button"
              onClick={() => metadata.refresh(source.id)}
            >
              Повторить
            </button>
          }
        />
      )}
      {snapshot.background && (
        <div className="metadata-progress" role="status">
          <Spinner />{" "}
          <span>
            {search ? "Загружаем объекты для поиска…" : "Загружаем метаданные…"}
            <small>
              {
                snapshot.schemas.filter(
                  (scope) => scope.complete && scope.columnsComplete,
                ).length
              }{" "}
              из {snapshot.schemas.length} схем
            </small>
          </span>
        </div>
      )}
      {search && !snapshot.complete && (
        <div className="metadata-hint">
          Результаты дополняются по мере загрузки.
        </div>
      )}
      {failedSchemas.length > 0 && (
        <div className="explorer-error" role="alert">
          Не удалось полностью загрузить схемы: {failedSchemas.length}. Поиск
          пока охватывает только доступные объекты.
          <button
            className="text-button"
            onClick={() => {
              for (const scope of failedSchemas)
                void metadata.retrySchema(source.id, scope).catch(() => {});
            }}
          >
            Повторить загрузку
          </button>
        </div>
      )}
      {groups
        .slice(0, schemaLimit)
        .map(({ scope, tables, columnHits }, index) => {
          const key = metadataSchemaKey(scope);
          const schemaName = schemaTitle(scope.schema, jdbc);
          const label = schemaLabel(scope, jdbc);
          const expanded = Boolean(search) || view.expandedSchemas.has(key);
          const limit = search ? searchRemaining : view.limits[key] || pageSize;
          const visible = expanded ? tables.slice(0, limit) : [];
          if (search)
            searchRemaining = Math.max(0, searchRemaining - visible.length);
          const catalogHeading =
            scope.catalog &&
            (index === 0 || groups[index - 1].scope.catalog !== scope.catalog);
          return (
            <div className="schema-tree-group" key={key}>
              {catalogHeading && (
                <div className="schema-catalog" title={scope.catalog}>
                  <SearchHighlight
                    text={scope.catalog!}
                    query={filter}
                    searchText={label}
                  />
                </div>
              )}
              <button
                className="schema-tree-item"
                aria-label={`Схема ${label}`}
                aria-expanded={expanded}
                onClick={() => toggleSchema(scope)}
                title={label}
              >
                {expanded ? <CaretDown size={11} /> : <CaretRight size={11} />}
                <Database size={14} />
                <span>
                  <SearchHighlight
                    text={schemaName}
                    query={filter}
                    searchText={label}
                    textOffset={label.length - schemaName.length}
                  />
                </span>
                <small>
                  {scope.status === "idle"
                    ? ""
                    : `${scope.tables.length}${scope.complete ? "" : "+"}`}
                </small>
              </button>
              {expanded && (
                <div className="schema-tables">
                  {scope.status === "loading" && !scope.tables.length && (
                    <div className="explorer-loading" role="status">
                      <Spinner /> Загружаем таблицы…
                    </div>
                  )}
                  {scope.error && (
                    <ErrorBox
                      className="explorer-error"
                      error={scope.error}
                      context="connection"
                      engine={source.engine}
                      title="Не удалось загрузить таблицы схемы."
                      actions={
                        <button
                          type="button"
                          className="text-button"
                          onClick={() =>
                            void metadata
                              .retrySchema(source.id, scope)
                              .catch(() => {})
                          }
                        >
                          Повторить
                        </button>
                      }
                    />
                  )}
                  {scope.columnsError && (
                    <ErrorBox
                      className="explorer-error"
                      error={scope.columnsError}
                      context="connection"
                      engine={source.engine}
                      title="Не все столбцы доступны для поиска."
                      actions={
                        <button
                          type="button"
                          className="text-button"
                          onClick={() =>
                            void metadata
                              .retrySchema(source.id, scope)
                              .catch(() => {})
                          }
                        >
                          Повторить загрузку
                        </button>
                      }
                    />
                  )}
                  {visible.map((table) => {
                    const tableKey = metadataTableKey(table);
                    const fullName = tableLabel(table, jdbc);
                    const matchingColumns = columnHits?.get(table) || [];
                    const tableExpanded = view.expandedTables.has(tableKey);
                    const columns = tableExpanded
                      ? table.columns
                      : matchingColumns;
                    const columnLimit = search
                      ? Math.min(
                          searchColumnsRemaining,
                          view.limits[tableKey] || pageSize,
                        )
                      : view.limits[tableKey] || pageSize;
                    const visibleColumns = columns?.slice(0, columnLimit);
                    if (search)
                      searchColumnsRemaining -= visibleColumns?.length || 0;
                    const columnError = metadata.getColumnError(
                      source.id,
                      table,
                    );
                    return (
                      <div key={tableKey}>
                        <button
                          className="table-tree-item"
                          aria-label={`Таблица ${fullName}`}
                          aria-expanded={
                            tableExpanded || matchingColumns.length > 0
                          }
                          title={fullName}
                          onClick={() => toggleTable(table)}
                          onDoubleClick={() => openTable(table)}
                        >
                          <span>
                            {tableExpanded || matchingColumns.length ? (
                              <CaretDown size={11} />
                            ) : (
                              <CaretRight size={11} />
                            )}
                          </span>
                          <Table size={14} />
                          <span>
                            <SearchHighlight
                              text={table.name}
                              query={filter}
                              searchText={fullName}
                              textOffset={fullName.length - table.name.length}
                            />
                          </span>
                        </button>
                        {(tableExpanded || matchingColumns.length > 0) && (
                          <div className="columns-tree">
                            {columns ? (
                              visibleColumns!.map((column, columnIndex) => (
                                <div
                                  key={`${column.name}-${columnIndex}`}
                                  className="source-column"
                                  title={`${column.name}: ${column.type}`}
                                >
                                  <span>
                                    {/int|decimal|float|double|numeric/i.test(
                                      column.type,
                                    ) ? (
                                      <Hash size={12} />
                                    ) : (
                                      <TextT size={12} />
                                    )}
                                  </span>
                                  <span>
                                    <SearchHighlight
                                      text={column.name}
                                      query={filter}
                                      searchText={`${column.name} ${column.type}`}
                                    />
                                  </span>
                                  <small>
                                    <SearchHighlight
                                      text={column.type}
                                      query={filter}
                                      searchText={`${column.name} ${column.type}`}
                                      textOffset={column.name.length + 1}
                                    />
                                  </small>
                                </div>
                              ))
                            ) : !columnError ? (
                              <div role="status">
                                <Spinner /> Загрузка…
                              </div>
                            ) : null}
                            {columnError && (
                              <ErrorBox
                                className="column-error"
                                error={columnError}
                                context="connection"
                                engine={source.engine}
                                title="Не удалось загрузить все столбцы."
                                actions={
                                  <button
                                    type="button"
                                    className="text-button"
                                    onClick={() =>
                                      void metadata
                                        .loadColumns(source.id, table)
                                        .catch(() => {})
                                    }
                                  >
                                    Повторить
                                  </button>
                                }
                              />
                            )}
                            {columns?.length === 0 && !columnError && (
                              <div>Нет доступных столбцов</div>
                            )}
                            {columns &&
                              columns.length >
                                (visibleColumns?.length || 0) && (
                                <button
                                  className="metadata-more text-button"
                                  onClick={() => {
                                    changeLimit(tableKey);
                                    if (search) changeLimit(`search:${search}`);
                                  }}
                                >
                                  Показать ещё столбцы
                                </button>
                              )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {!search &&
                    (visible.length < tables.length ||
                      (!scope.complete &&
                        scope.status !== "loading" &&
                        !scope.error)) && (
                      <button
                        className="metadata-more text-button"
                        aria-label={`Показать ещё таблицы в ${label}`}
                        onClick={() => {
                          changeLimit(key);
                          if (
                            !scope.complete &&
                            view.limits[key] > scope.tables.length
                          )
                            void metadata
                              .loadMoreTables(source.id, scope)
                              .catch(() => {});
                        }}
                      >
                        Показать ещё
                        {scope.complete
                          ? ` · ${tables.length - visible.length}`
                          : ""}
                      </button>
                    )}
                  {!tables.length && scope.complete && !search && (
                    <div className="metadata-hint">Нет доступных таблиц</div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      {groups.length > schemaLimit && (
        <button
          className="metadata-more text-button"
          onClick={() => changeLimit("schemas")}
        >
          Показать ещё схемы
        </button>
      )}
      {search && searchCount > searchLimit && (
        <button
          className="metadata-more text-button"
          onClick={() => changeLimit(`search:${search}`)}
        >
          Показать ещё результаты · {searchCount - searchLimit}
        </button>
      )}
      {search && !groups.length && (
        <div className="metadata-hint">
          {snapshot.complete ? "Ничего не найдено" : "Совпадений пока нет"}
        </div>
      )}
      {!search && snapshot.status === "ready" && !snapshot.schemas.length && (
        <div className="metadata-hint">Нет доступных схем</div>
      )}
    </>
  );
}
