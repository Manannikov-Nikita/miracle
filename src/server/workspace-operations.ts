import { getDefaultPresentationGrid } from "./presentation-grid-settings.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  boardDocumentSchema,
  boardKindSchema,
  presentationSlideSchema,
  sourceSchema,
} from "./validation.js";
import {
  BoardPatchTargetError,
  boardPatchOperationType,
  parseBoardPatchField,
  nodePatchSchema,
  edgePatchSchema,
  slidePatchSchema,
} from "./board-patch-schema.js";
import { editorFields, ProjectStore, problem, hash } from "./project-store.js";
import {
  boardChangedEntities,
  boardValuesEqual,
  mergeBoardDocuments,
} from "../shared/board-merge.js";
import {
  hasBoardCardHeading,
  isBoardChartCard,
} from "../shared/board-card-heading.js";
import { CHART_POINT_LIMIT } from "../shared/chart-appearance.js";
import { refreshedSqlCard } from "./board-sql-source.js";
import { createTableSpec } from "../shared/tableModel.js";
import { DEFAULT_CHART_SIZE, firstChartFrame } from "../shared/chart-size.js";
import {
  changedFrameMembers,
  getBoardFrame,
  layoutBoardFrames,
  reconcileFrameNodes,
} from "../shared/board-frames.js";
import {
  createPresentationLayout,
  PRESENTATION_LAYOUTS,
} from "../shared/presentation-layouts.js";
import { getNodeVisualBounds, supportsDataRotation } from "../shared/board-geometry.js";
import { supportsTextRuns, updateTextRuns } from "../shared/text-runs.js";
import type { AgentWorkTarget } from "../shared/agent-work.js";
import {
  boardKind,
  emptyPresentationDocument,
  PRESENTATION_MAX_SLIDES,
  presentationSize,
  presentationSlideDefaults,
} from "../shared/presentation.js";
import {
  CUSTOM_CHART_LIMITS,
  serializeCustomChartPresentation,
} from "../shared/custom-charts.js";
import { customChartSchema } from "./custom-chart-schema.js";
import { CustomChartStatusStore } from "./custom-chart-status.js";
import {
  checkCustomChartMetadata,
  checkTableSourceMetadata,
} from "./custom-chart-data.js";
import type {
  Board,
  BoardDocument,
  BoardKind,
  BoardNode,
  BoardSummary,
  QueryDocument,
  QuerySource,
} from "../shared/types.js";

import type { EditorDocument } from "../shared/agents.js";
import { LOCAL_DUCKDB_ID } from "../shared/local-duckdb.js";

const querySource = sourceSchema.extend({ sql: editorFields.shape.sql });
const openQueryEditor = z.strictObject({ id: z.uuid(), queryId: z.uuid() });
const newQueryEditor = editorFields.omit({ queryId: true, queryRevision: true, boardSource: true }).extend({
  id: z.uuid(),
  name: editorFields.shape.name.optional(),
}).strict();
const name = z.string().trim().min(1).max(200);
const slideId = presentationSlideSchema.shape.id;
const snapshotId = z.uuid();
// Nodes and edges may be completed by later operations in the atomic batch.
const newBoardItem = z.looseObject({ id: slideId });
const patchDocumentNodes = z.object({
  document: z.object({ nodes: boardDocumentSchema.shape.nodes }),
});
// Geometry-only writes must also work on legacy snapshots that are no longer
// valid inputs for new cards. The shared scale helpers clamp fonts and strokes.
const spatialNodes = z.array(boardDocumentSchema.shape.nodes.element.omit({ data: true }));
const queryDto = (r: any): QueryDocument => ({
  id: r.id,
  name: r.name,
  revision: r.revision,
  ...r.source,
  updatedAt: new Date(r.updated_at).toISOString(),
});
// Only creation commands supply dimensions. Full document saves preserve exact
// geometry for undo, copies and legacy nodes whose dimensions were omitted.
function withNewChartSize(node: BoardNode, slides?: BoardDocument["slides"]): BoardNode {
  if (!node?.data || !isBoardChartCard(node.data)) return node;
  const size = presentationSize(slides?.find(slide => slide.id === node.slideId));
  const {
    width = Math.min(DEFAULT_CHART_SIZE.width, size.width),
    height = Math.min(DEFAULT_CHART_SIZE.height, size.height),
  } = node;
  return { ...node, width, height };
}

// A content edit is validated after merging the batch. Attribute final entity
// fields back to the submitted payload only when that operation supplied them.
function boardPatchIssuePath(
  path: PropertyKey[],
  document: BoardDocument,
  operations: Record<string, unknown>[],
  additions: WeakMap<object, number>,
): PropertyKey[] {
  const [root, collection, index, ...fields] = path;
  if (
    root !== "document" ||
    typeof index !== "number" ||
    !(
      collection === "nodes" ||
      collection === "edges" ||
      collection === "slides"
    )
  )
    return path;
  const item = document[collection]?.[index];
  if (!item) return path;
  const kind = collection.slice(0, -1);
  const addedAt = additions.get(item);
  for (let i = operations.length - 1; i >= 0; i--) {
    const op = operations[i];
    if (i === addedAt) return ["operations", i, kind, ...fields];
    if (op.type !== "update_" + kind || op.id !== item.id || !op.patch)
      continue;
    const patch = op.patch as Record<string, unknown>;
    // Node data merges one level deep. Settings such as data.shape are replaced whole.
    const [field, dataField] = fields;
    if (typeof field !== "string" || !Object.hasOwn(patch, field)) continue;
    if (
      field === "data" &&
      typeof dataField === "string" &&
      (!patch.data || !Object.hasOwn(patch.data, dataField))
    )
      continue;
    return ["operations", i, "patch", ...fields];
  }
  return path;
}

function checkBoardSize(document: BoardDocument) {
  const custom = document.nodes.some(
    (node) => node.data.customChart !== undefined,
  );
  const presentation = boardKind(document) === "presentation";
  if (!custom && !presentation && !document.nodes.some((node) => node.data.kind === "notebook-output"))
    return;
  const bytes = Buffer.byteLength(JSON.stringify(document), "utf8");
  if (custom && bytes > CUSTOM_CHART_LIMITS.boardBytes)
    throw problem(
      413,
      "Доска превышает 1.5 MiB. Сократите исходники кастомных графиков или разделите доску",
      "BOARD_TOO_LARGE",
    );
  // Leave space for the enclosing revisioned HTTP PATCH request.
  if (bytes > 2 * 1024 * 1024 - 1024)
    throw problem(
      413,
      presentation
        ? "Презентация слишком велика. Сократите содержимое или разделите её"
        : "Доска слишком большая. Уменьшите вывод ячейки или выберите другую доску.",
      "BOARD_TOO_LARGE",
    );
}

export class WorkspaceOperations {
  private readonly chartStatuses = new CustomChartStatusStore();
  constructor(
    readonly store: ProjectStore,
    private checkConnection: (id: string) => Promise<unknown>,
  ) {}
  private get db() {
    return this.store.db;
  }
  queries() {
    return this.db
      .query("SELECT * FROM queries ORDER BY updated_at DESC")
      .rows.map(queryDto);
  }
  query(id: string) {
    this.store.documents?.refresh(id);
    const row = this.db.query("SELECT * FROM queries WHERE id=?1", [id])
      .rows[0];
    if (!row) throw problem(404, "Запрос не найден");
    return queryDto(row);
  }
  private requireEditorConnection(id: string) {
    if (id !== LOCAL_DUCKDB_ID && !this.db.query("SELECT 1 FROM connections WHERE id=?1", [id]).rowCount)
      throw problem(404, "Подключение не найдено");
  }
  createQueryEditor(input: unknown): EditorDocument {
    const request = z.union([openQueryEditor, newQueryEditor]).parse(input);
    const documents = this.store.documents;
    if (!documents) throw problem(503, "Файлы проекта недоступны.");
    const target = this.store.once("project-editor-open", request.id, request, () => {
      if (this.db.query("SELECT 1 FROM editor_documents WHERE id=?1", [request.id]).rowCount)
        throw problem(409, "Идентификатор редактора уже используется.", "MUTATION_CONFLICT");
      if (!("queryId" in request)) this.requireEditorConnection(request.connectionId || LOCAL_DUCKDB_ID);
      const query = "queryId" in request
        ? this.query(request.queryId)
        : this.persistQuery({
            ...querySource.parse({ ...request, connectionId: request.connectionId || LOCAL_DUCKDB_ID }),
            name: request.name ?? documents.defaultQueryName(),
          }, undefined, request.id);
      const projectPath = documents.queryPath(query.id);
      if (!projectPath) throw problem(409, "Файл запроса недоступен.");
      if ("queryId" in request) {
        const editors = this.store.queryEditors(query.id);
        const open = editors.find((editor) => editor.projectPath);
        if (open) return { editorId: open.id, queryId: query.id };
        // Reuse a clean pre-file editor on explicit open. A divergent legacy
        // draft keeps its identity and contents alongside the authoritative file.
        const source = JSON.stringify(querySource.parse(query));
        const legacy = editors.find((editor) => {
          if (editor.queryRevision !== query.revision || editor.name !== query.name) return false;
          const previous = querySource.safeParse(editor);
          return previous.success && JSON.stringify(previous.data) === source;
        });
        if (legacy) {
          this.store.bindQueryEditor(legacy.id, projectPath);
          return { editorId: legacy.id, queryId: query.id };
        }
      }
      const editor = this.store.createEditor({
        ...query,
        id: request.id,
        queryId: query.id,
        queryRevision: query.revision,
        ...("queryId" in request ? {} : { runId: request.runId, resultSetId: request.resultSetId }),
      }, projectPath);
      return { editorId: editor.id, queryId: query.id };
    });
    documents.retry(target.queryId);
    if (!this.db.query("SELECT 1 FROM editor_documents WHERE id=?1", [target.editorId]).rowCount)
      throw problem(409, "Эта вкладка уже закрыта.", "EDITOR_CLOSED");
    return this.store.editor(target.editorId);
  }
  updateQueryFromEditor(current: EditorDocument, next: Pick<EditorDocument, "sql" | "name" | "connectionId">) {
    const source = querySource.parse(next);
    if (JSON.stringify(querySource.parse(current)) === JSON.stringify(source) && current.name === next.name)
      return current.queryRevision;
    const id = current.queryId!;
    this.store.documents?.refresh(id);
    if (source.connectionId !== current.connectionId) this.requireEditorConnection(source.connectionId);
    return this.persistQuery({ ...source, name: next.name, baseRevision: current.queryRevision }, id, current.id).revision;
  }
  async saveQuery(input: unknown, id?: string) {
    const b = (id ? querySource : sourceSchema)
      .extend({
        name,
        baseRevision: z.number().int().nonnegative().optional(),
        mutationId: z.uuid().optional(),
      })
      .parse(input);
    await this.checkConnection(b.connectionId);
    if (id) this.store.documents?.refresh(id);
    return this.persistQuery(b, id);
  }
  private persistQuery(b: QuerySource & { name: string; baseRevision?: number; mutationId?: string }, id?: string, originEditor?: string) {
    const commit = () => {
      const { name: label, baseRevision, mutationId, ...source } = b;
      const key = id || randomUUID();
      this.store.work.write([{ kind: "query", id: key }]);
      if (id && baseRevision === undefined)
        throw problem(400, "Нужна версия запроса");
      const previous = id
        ? this.db.query("SELECT * FROM queries WHERE id=?1", [id]).rows[0]
        : undefined;
      const row = id
        ? this.db.query(
            "UPDATE queries SET name=?2,source=?3,revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1 AND revision=?4 RETURNING *",
            [key, label, source, baseRevision],
          ).rows[0]
        : this.db.query(
            "INSERT INTO queries(id,name,source) VALUES(?1,?2,?3) RETURNING *",
            [key, label, source],
          ).rows[0];
      if (!row)
        throw problem(
          409,
          "Запрос изменён в другой вкладке. Перезагрузите или сохраните копию",
          "REVISION_CONFLICT",
        );
      const value = queryDto(row);
      this.store.publish("queries.changed", key, value);
      if (previous) this.syncQueryEditors(queryDto(previous), value, originEditor);
      return value;
    };
    // Editor operations already store their own idempotency receipt and SQL.
    return originEditor ? commit() : this.store.once(`query:${id || "new"}`, b.mutationId || randomUUID(), b, commit);
  }
  editProjectDocument(id: string, kind: "query" | "board" | "presentation", patch: { name?: string; text?: string }) {
    if (kind === "query") {
      const current = this.query(id);
      return this.persistQuery({
        ...querySource.parse({ ...current, sql: patch.text ?? current.sql }),
        name: name.parse(patch.name ?? current.name),
        baseRevision: current.revision,
      }, id);
    }
    if (patch.text === undefined) {
      this.store.work.write([{ kind: "board", id }]);
      const updated = this.db.query(
        "UPDATE boards SET name=?2,revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1 RETURNING *",
        [id, name.parse(patch.name)],
      ).rows[0];
      if (!updated) throw problem(404, "Доска не найдена");
      const board = this.boardDto(updated);
      this.store.publish("board.updated", id, board);
      return board;
    }
    const current = this.board(id);
    let document;
    try { document = JSON.parse(patch.text); }
    catch { throw problem(400, "Файл документа должен содержать JSON", "INVALID_PROJECT_DOCUMENT"); }
    return this.updateBoard(id, { name: current.name, document, baseRevision: current.revision }, true);
  }
  private syncQueryEditors(previous: QueryDocument, next: QueryDocument, originEditor?: string) {
    const connection = this.db.query(
      "SELECT database_name,catalog,schema_name FROM connections WHERE id=?1",
      [previous.connectionId],
    ).rows[0];
    // Saving a query materializes inherited connection defaults. Compare the
    // effective context so an otherwise clean editor still follows that query.
    const sourceKey = (source: QuerySource) =>
      JSON.stringify(
        querySource.parse({
          ...source,
          database: source.database ?? (connection?.database_name || undefined),
          catalog: source.catalog ?? (connection?.catalog || undefined),
          schema: source.schema ?? (connection?.schema_name || undefined),
        }),
      );
    const before = sourceKey(previous);
    const source = querySource.parse(next);
    for (const editor of this.store.queryEditors(previous.id)) {
      if (
        editor.id === originEditor ||
        editor.queryRevision !== previous.revision
      )
        continue;
      const currentSource = querySource.safeParse(editor);
      if (!currentSource.success || sourceKey(currentSource.data) !== before)
        continue;
      // Linked clean documents follow their saved query atomically. Divergent
      // drafts keep both their contents and the query revision they were based on.
      this.store.updateEditor(editor.id, {
        ...source,
        database: source.database ?? null,
        catalog: source.catalog ?? null,
        schema: source.schema ?? null,
        dateRange: source.dateRange ?? null,
        name: editor.name === previous.name ? next.name : editor.name,
        queryRevision: next.revision,
        baseRevision: editor.revision,
        mutationId: randomUUID(),
      }, true);
    }
  }
  deleteQuery(id: string, input: unknown) {
    const b = z
      .object({
        baseRevision: z.number().int().nonnegative(),
        mutationId: z.uuid(),
      })
      .parse(input);
    return this.store.once(`query-delete:${id}`, b.mutationId, b, () => {
      this.store.work.write([{ kind: "query", id }]);
      this.query(id);
      if (
        !this.db.query("DELETE FROM queries WHERE id=?1 AND revision=?2", [
          id,
          b.baseRevision,
        ]).rowCount
      )
        throw problem(
          409,
          "Запрос изменён. Обновите список перед удалением",
          "REVISION_CONFLICT",
        );
      for (const editor of this.store.queryEditors(id)) {
        if (editor.projectPath)
          this.store.updateEditor(editor.id, {
            queryId: null, queryRevision: null, baseRevision: editor.revision, mutationId: randomUUID(),
          }, true);
      }
      this.store.publish("queries.changed", id, { id });
      return { ok: true };
    });
  }
  boards(kind?: BoardKind): BoardSummary[] {
    return this.db
      .query(
        `SELECT id,name,revision,updated_at,COALESCE(json_extract(document,'$.kind'),'board') AS kind,
                json_extract(document,'$.isTemplate') AS is_template
           FROM boards WHERE ?1 IS NULL OR COALESCE(json_extract(document,'$.kind'),'board')=?1
           ORDER BY updated_at DESC`,
        [kind ?? null],
      )
      .rows.map((r) => ({
        id: r.id,
        name: r.name,
        kind: r.kind,
        ...(r.is_template ? { isTemplate: true as const } : {}),
        revision: r.revision,
        updatedAt: new Date(r.updated_at).toISOString(),
      }));
  }
  private boardDto(row: any): Board {
    return {
      id: row.id,
      name: row.name,
      revision: row.revision,
      document: this.store.readBoardDocument(row.document),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }
  private writeBoardDocument(
    document: BoardDocument,
    existing: BoardNode[],
  ): BoardDocument {
    const pinned = new Map(
      existing
        .filter((node) => node.data.kind === "result" && node.data.resultSetId)
        .map((node) => [node.id, node.data]),
    );
    const newResults = new Set<string>();
    for (const { id, data } of document.nodes) {
      const resultId = data.visualTable?.sourceResultSetId ?? data.resultSetId;
      if (data.kind === "result" && resultId && !pinned.has(id))
        newResults.add(resultId);
    }
    const sources = this.store.resultSources(newResults);
    const nodes = document.nodes.map((node) => {
      const data = node.data,
        old = pinned.get(node.id);
      const sheetId = data.visualTable?.sourceResultSetId;
      if (
        old && !data.linkedTableId &&
        (data.kind !== "result" ||
          data.resultSetId !== old.resultSetId ||
          (sheetId && sheetId !== old.resultSetId) ||
          !boardValuesEqual(data.source, old.source))
      )
        throw problem(
          400,
          "У таблицы сохраняются исходные данные и SQL. Добавьте новый результат отдельной карточкой.",
        );
      if (data.kind !== "result") return node;
      const { sourceRevision, ...settings } = data;
      // A pasted legacy sheet owns its original result, just like a reopened one.
      const resultSetId = sheetId ?? data.resultSetId;
      if (!resultSetId || old)
        return sourceRevision === undefined
          ? node
          : { ...node, data: settings };
      const source = sources.get(resultSetId);
      if (!source) throw problem(400, "Результат блока не найден");
      return { ...node, data: { ...settings, resultSetId, source } };
    });
    return { ...document, nodes };
  }
  private boardRow(id: string) {
    const row = this.db.query("SELECT * FROM boards WHERE id=?1", [id]).rows[0];
    if (!row) throw problem(404, "Доска не найдена");
    return row;
  }
  board(id: string): Board {
    this.store.documents?.refresh(id);
    return this.boardDto(this.boardRow(id));
  }
  boardAtRevision(id: string, revision: number): Board {
    const current = this.board(id);
    if (current.revision === revision) return current;
    const row = this.db.query(
      "SELECT payload FROM project_events WHERE type='board.updated' AND entity_id=?1 AND json_extract(payload,'$.revision')=?2 ORDER BY id DESC LIMIT 1",
      [id, revision],
    ).rows[0];
    if (!row)
      throw problem(
        409,
        "Версия доски недоступна. Прочитайте доску заново",
        "REVISION_CONFLICT",
      );
    const board = JSON.parse(row.payload) as Board;
    return { ...board, document: this.store.readBoardDocument(board.document) };
  }
  private customChartIdentity(boardId: string, nodeId: string) {
    const node = this.board(boardId).document.nodes.find(
      (node) => node.id === nodeId,
    );
    if (!node) throw problem(404, "Блок не найден");
    if (!node.data.customChart || !node.data.resultSetId)
      throw problem(400, "У блока нет кастомного графика или снимка");
    const spec = customChartSchema.parse(node.data.customChart);
    return {
      resultSetId: node.data.resultSetId,
      specHash: hash(
        serializeCustomChartPresentation(
          spec,
          node.data.table,
          node.data.visibleColumns,
        ),
      ),
    };
  }
  customChartStatus(boardId: string, nodeId: string) {
    return this.chartStatuses.read(
      boardId,
      nodeId,
      this.customChartIdentity(boardId, nodeId),
    );
  }
  reportCustomChartStatus(boardId: string, nodeId: string, input: unknown) {
    this.chartStatuses.report(
      boardId,
      nodeId,
      this.customChartIdentity(boardId, nodeId),
      input,
    );
    return { ok: true as const };
  }
  private refs(id: string, document: BoardDocument) {
    for (const node of document.nodes) {
      const images = node.data.image ? [node.data.image] : [];
      if (node.data.kind === "notebook-output") {
        for (const output of node.data.outputs) {
          if (output.type === "image") images.push(output.image);
        }
      }
      for (const image of images) {
        const result = this.db.query("SELECT id FROM board_images WHERE id=?1", [image.id]);
        if (!result.rowCount) throw problem(400, "Изображение блока не найдено");
      }
    }
    this.db.query("DELETE FROM board_result_refs WHERE board_id=?1", [id]);
    const sources = new Map(document.nodes.map(n => [n.id,n.data.resultSetId]));
    const ids = new Set(
      document.nodes
        .map((node) => node.data.resultSetId)
        .filter((id): id is string => !!id),
    );
    for (const resultId of ids) {
      const r = this.db.query(
        "SELECT id,row_count,columns,byte_count FROM result_sets WHERE id=?1",
        [resultId],
      ).rows[0];
      if (!r) throw problem(400, "Результат блока не найден");
      if (
        this.db.query(
          "SELECT id FROM query_runs WHERE result_set_id=?1 AND status IN ('running','cancelling','paused')",
          [resultId],
        ).rowCount
      )
        throw problem(
          409,
          "Дождитесь завершения или остановите пакет перед добавлением результата на доску",
        );
      for (const node of document.nodes) {
        const ownerId = node.data.linkedTableId;
        if (node.data.view !== "chart" || (ownerId ? sources.get(ownerId) : node.data.resultSetId) !== resultId)
          continue;
        // A transformed sheet or histogram can reduce a larger source to a few marks.
        if (
          ownerId || node.data.chart?.analysis ||
          node.data.chart?.kind === "histogram" ||
          node.data.chart?.countRows ||
          node.data.visualTable ||
          node.data.table ||
          node.data.visibleColumns
        )
          checkTableSourceMetadata(r.row_count, r.columns.length, r.byte_count);
        else if (r.row_count > CHART_POINT_LIMIT)
          throw problem(422, "График превышает лимит 5000 точек");
      }
      for (const node of document.nodes.filter(
        (node) =>
          node.data.resultSetId === resultId &&
          node.data.customChart !== undefined,
      )) {
        if (node.data.table || node.data.visibleColumns)
          checkTableSourceMetadata(r.row_count, r.columns.length, r.byte_count);
        else checkCustomChartMetadata(r.row_count, r.columns.length);
      }
      this.db.query(
        "INSERT INTO board_result_refs(board_id,result_set_id) VALUES(?1,?2)",
        [id, resultId],
      );
    }
  }
  createBoard(input: unknown, importedId?: string): Board {
    const b = z
      .object({
        name,
        kind: boardKindSchema.optional(),
        document: boardDocumentSchema.optional(),
        mutationId: z.uuid().optional(),
      })
      .parse(input);
    // The old create endpoint hashed the default empty board with the input.
    // Keep that retry identity while generating default slide IDs only once.
    const request = {
      name: b.name,
      kind: b.kind,
      document:
        b.document ??
        (b.kind === "presentation"
          ? undefined
          : {
              schemaVersion: 1 as const,
              nodes: [],
              edges: [],
            }),
      mutationId: b.mutationId,
    };
    return this.store.once(
      "board:new",
      b.mutationId || randomUUID(),
      request,
      () => {
        const initial: BoardDocument = request.document ?? emptyPresentationDocument(getDefaultPresentationGrid(this.db));
        const document = this.writeBoardDocument(
          boardDocumentSchema.parse({
            ...initial,
            nodes: layoutBoardFrames(initial.nodes.map(node => withNewChartSize(node, initial.slides))),
          }),
          [],
        );
        if (b.kind !== undefined && b.kind !== boardKind(document))
          throw problem(
            400,
            "Вид документа не соответствует запросу",
            "INVALID_BOARD_KIND",
          );
        checkBoardSize(document);
        const id = importedId ?? randomUUID();
        this.store.work.write([
          { kind: "board", id },
          ...document.nodes.map((node) => ({
            kind: "board-node" as const,
            boardId: id,
            id: node.id,
          })),
          ...document.edges.map((edge) => ({
            kind: "board-edge" as const,
            boardId: id,
            id: edge.id,
          })),
        ]);
        const row = this.db.query(
          "INSERT INTO boards(id,name,document) VALUES(?1,?2,?3) RETURNING *",
          [id, b.name, document],
        ).rows[0];
        this.refs(id, document);
        const board = this.boardDto(row);
        this.store.publish("board.updated", id, board);
        return board;
      },
    );
  }
  /** Only a completed run can replace a pinned snapshot. Ordinary board saves
   * still cannot rewrite the SQL, change the snapshot or move local edits. */
  replaceBoardResult(id: string, input: unknown) {
    const { nodeId, previousResultSetId, runId } = z.strictObject({
      nodeId: z.string().min(1).max(200),
      previousResultSetId: z.uuid(),
      runId: z.uuid(),
    }).parse(input);
    const board = this.board(id);
    const node = board.document.nodes.find((entry) => entry.id === nodeId);
    if (node?.data.kind !== "result" || node.data.linkedTableId)
      throw problem(409, "Исходная таблица недоступна.");
    const result = this.db.query(
      `SELECT s.id,s.columns,s.row_count AS rowCount,s.byte_count AS byteCount,s.source FROM result_sets s
       JOIN query_runs r ON r.result_set_id=s.id WHERE r.id=?1 AND r.status='completed'`,
      [runId],
    ).rows[0];
    if (!result) throw problem(409, "Нет результата завершённого запуска.");
    if (node.data.resultSetId === result.id) return { resultSetId: result.id };
    if (node.data.resultSetId !== previousResultSetId)
      throw problem(409, "Данные таблицы уже изменились. Откройте её источник заново.");
    const previous = this.db.query("SELECT columns FROM result_sets WHERE id=?1", [previousResultSetId]).rows[0];
    if (!previous) throw problem(409, "Предыдущий снимок недоступен.");
    const updated = refreshedSqlCard(board.document, node, previous.columns, result);
    this.persistBoard(id, {
      baseRevision: board.revision,
      document: {
        ...board.document,
        nodes: board.document.nodes.map((item) => item === node ? updated : item),
      },
    }, false, nodeId);
    return { resultSetId: result.id };
  }
  updateBoard(id: string, input: unknown, importViewport = false): Board {
    return this.persistBoard(id, input, importViewport);
  }
  private persistBoard(id: string, input: unknown, importViewport: boolean, refreshedNodeId?: string): Board {
    const b = z
      .object({
        name: name.optional(),
        baseRevision: z.number().int().nonnegative(),
        document: boardDocumentSchema,
        framePositionsResolved: z.literal(true).optional(),
        mutationId: z.uuid().optional(),
      })
      .parse(input);
    return this.store.once(
      `board:${id}`,
      b.mutationId || randomUUID(),
      b,
      () => {
        const current = this.board(id);
        if (boardKind(current.document) !== boardKind(b.document) ||
            current.document.isTemplate !== b.document.isTemplate)
          throw problem(
            400,
            "Вид документа нельзя изменить",
            "INVALID_BOARD_KIND",
          );
        const base = this.boardAtRevision(id, b.baseRevision);
        const proposed = {
          ...b.document,
          nodes: b.framePositionsResolved
            ? layoutBoardFrames(b.document.nodes)
            : reconcileFrameNodes(base.document.nodes, b.document.nodes),
        };
        const changed = boardChangedEntities(base.document, proposed);
        const merged = mergeBoardDocuments(
          base.document,
          proposed,
          current.document,
        );
        const viewportChanged = importViewport && !boardValuesEqual(base.document.viewport, proposed.viewport);
        if (viewportChanged) merged.document = { ...merged.document, viewport: proposed.viewport };
        const targets: AgentWorkTarget[] = [
          ...changed.nodeIds.map((nodeId) => ({
            kind: "board-node" as const,
            boardId: id,
            id: nodeId,
          })),
          ...changed.edgeIds.map((edgeId) => ({
            kind: "board-edge" as const,
            boardId: id,
            id: edgeId,
          })),
          ...(changed.slideIds ?? []).map((slideId) => ({
            kind: "board-slide" as const,
            boardId: id,
            id: slideId,
          })),
          ...(viewportChanged || changed.slidesStructureChanged ||
          (b.name !== undefined && b.name !== base.name)
            ? [{ kind: "board" as const, id }]
            : []),
        ];
        const dependencies: AgentWorkTarget[] = [];
        for (const edgeId of changed.edgeIds)
          for (const document of [
            base.document,
            b.document,
            current.document,
          ]) {
            const edge = document.edges.find((edge) => edge.id === edgeId);
            for (const nodeId of [edge?.source, edge?.target])
              if (nodeId)
                dependencies.push({
                  kind: "board-node",
                  boardId: id,
                  id: nodeId,
                });
          }
        // Membership changes affect both the container and the child, even if a
        // free layout preserves the child’s coordinates.
        for (const nodeId of changed.nodeIds) {
          const previous = getBoardFrame(
            base.document.nodes.find((node) => node.id === nodeId)?.data,
          );
          const next = getBoardFrame(
            proposed.nodes.find((node) => node.id === nodeId)?.data,
          );
          for (const memberId of changedFrameMembers(previous, next))
            targets.push({ kind: "board-node", boardId: id, id: memberId });
        }
        // A concurrent edit can change the size or order of a layout member.
        // Include its final reflow in the same revision and ownership checks.
        const mergedNodes = layoutBoardFrames(merged.document.nodes);
        for (let index = 0; index < mergedNodes.length; index++)
          if (mergedNodes[index] !== merged.document.nodes[index])
            targets.push({
              kind: "board-node",
              boardId: id,
              id: mergedNodes[index].id,
            });
        this.store.work.write(targets, dependencies);
        if (
          merged.conflicts.length ||
          (b.name !== undefined &&
            b.name !== base.name &&
            current.name !== base.name &&
            current.name !== b.name)
        )
          throw problem(
            409,
            "Затронутый объект доски изменён. Прочитайте его заново",
            "REVISION_CONFLICT",
          );
        const document = this.writeBoardDocument(
          boardDocumentSchema.parse({ ...merged.document, nodes: mergedNodes }),
          current.document.nodes.filter(node => node.id !== refreshedNodeId),
        );
        checkBoardSize(document);
        const nextName =
          b.name !== undefined && b.name !== base.name ? b.name : current.name;
        const row = this.db.query(
          "UPDATE boards SET name=?2,document=?3,revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1 AND revision=?4 RETURNING *",
          [id, nextName, document, current.revision],
        ).rows[0];
        if (!row) throw problem(409, "Доска изменена", "REVISION_CONFLICT");
        this.refs(id, document);
        const board = this.boardDto(row);
        this.store.publish("board.updated", id, board);
        return board;
      },
    );
  }
  deleteBoard(id: string, input: unknown) {
    const b = z
      .object({
        baseRevision: z.number().int().nonnegative(),
        mutationId: z.uuid(),
      })
      .parse(input);
    return this.store.once(`board-delete:${id}`, b.mutationId, b, () => {
      const current = this.board(id);
      this.store.work.write([
        { kind: "board", id },
        ...(current.document.slides ?? []).map((slide) => ({
          kind: "board-slide" as const,
          boardId: id,
          id: slide.id,
        })),
        ...current.document.nodes.map((node) => ({
          kind: "board-node" as const,
          boardId: id,
          id: node.id,
        })),
        ...current.document.edges.map((edge) => ({
          kind: "board-edge" as const,
          boardId: id,
          id: edge.id,
        })),
      ]);
      if (
        !this.db.query("DELETE FROM boards WHERE id=?1 AND revision=?2", [
          id,
          b.baseRevision,
        ]).rowCount
      )
        throw problem(
          409,
          "Доска изменена. Обновите список перед удалением",
          "REVISION_CONFLICT",
        );
      this.store.publish("board.deleted", id, { id });
      return { ok: true };
    });
  }
  /** Exact-revision geometry write with a replayable receipt instead of a full document. */
  updateBoardGeometry(
    request: {
      id: string;
      baseRevision: number;
      mutationId: string;
      operations: unknown;
    },
    transform: (
      board: Board,
    ) =>
      | Pick<BoardNode, "id" | "position" | "width" | "height">[]
      | Pick<BoardDocument, "nodes" | "edges">,
  ) {
    const { id, baseRevision, mutationId } = request;
    return this.store.once(`board-spatial:${id}`, mutationId, request, () => {
      this.store.documents?.refresh(id);
      const stored = this.boardRow(id);
      const storedDocument: BoardDocument = stored.document;
      const current = this.boardDto(stored);
      if (current.revision !== baseRevision)
        throw problem(409, "Доска изменена. Прочитайте сцену заново", "REVISION_CONFLICT");

      // Transform the persisted items, preserving legacy snapshot references.
      // A spatial batch can also reorder layers or scale a group's loose ends.
      const next = transform({ ...current, document: storedDocument });
      let document: BoardDocument;
      if (Array.isArray(next)) {
        const geometry = new Map(next.map((node) => [node.id, node]));
        document = {
          ...storedDocument,
          nodes: storedDocument.nodes.map((node) => {
            const patch = geometry.get(node.id);
            return patch ? { ...node, ...patch } : node;
          }),
        };
      } else {
        document = { ...storedDocument, nodes: next.nodes, edges: next.edges };
      }
      const { nodeIds, edgeIds } = boardChangedEntities(storedDocument, document);
      if (!nodeIds.length && !edgeIds.length)
        return { id, revision: current.revision, changed: [] };
      const changed = new Set(nodeIds);
      const changedNodes = document.nodes.filter((node) => changed.has(node.id));
      const changedEdges = document.edges.filter((edge) => edgeIds.includes(edge.id));
      spatialNodes.parse(changedNodes);
      boardDocumentSchema.shape.edges.parse(changedEdges);

      // Moving a connected node changes its edge geometry even when the
      // persisted edge itself is unchanged.
      const incidentEdges = current.document.edges.filter(
        (edge) =>
          (edge.source !== undefined && changed.has(edge.source)) ||
          (edge.target !== undefined && changed.has(edge.target)),
      );
      this.store.work.check(
        incidentEdges.map((edge) => ({
          kind: "board-edge",
          boardId: id,
          id: edge.id,
        })),
      );
      this.store.work.write(
        [
          ...nodeIds.map((nodeId) => ({ kind: "board-node" as const, boardId: id, id: nodeId })),
          ...edgeIds.map((edgeId) => ({ kind: "board-edge" as const, boardId: id, id: edgeId })),
        ],
        changedEdges.flatMap((edge) =>
          [edge.source, edge.target].flatMap((nodeId) =>
            nodeId ? [{ kind: "board-node" as const, boardId: id, id: nodeId }] : [],
          ),
        ),
      );
      checkBoardSize(document);
      // Spatial operations never change result or image references.
      const row = this.db.query(
        "UPDATE boards SET document=?2,revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?1 AND revision=?3 RETURNING *",
        [id, document, current.revision],
      ).rows[0];
      if (!row) throw problem(409, "Доска изменена", "REVISION_CONFLICT");
      const board = this.boardDto(row);
      this.store.publish("board.updated", id, board);
      return {
        id,
        revision: board.revision,
        ...(edgeIds.length && { changedEdgeIds: edgeIds }),
        changed: changedNodes.map((node) => ({
          id: node.id,
          ...(node.slideId === undefined ? {} : { slideId: node.slideId }),
          position: node.position,
          width: node.width ?? 480,
          height: node.height ?? 300,
          bounds: getNodeVisualBounds(node),
        })),
      };
    });
  }
  // Only for new snapshot cards. Resolve omitted metadata after composing
  // the batch, inside the mutation receipt boundary. Existing cards, explicit
  // fields and computed sheets still go through their normal validation.
  private bindNewSnapshots(nodes: BoardNode[], additions: WeakMap<object, number>) {
    const metadata = new Map<string, { source: QuerySource; table: ReturnType<typeof createTableSpec> }>();
    for (const node of nodes) {
      if (!additions.has(node)) continue;
      const data = node.data;
      if (data?.kind !== "result" || data.linkedTableId || data.visualTable ||
          typeof data.resultSetId !== "string" || !snapshotId.safeParse(data.resultSetId).success) continue;
      const table = data.table;
      const needsDefaults = table && typeof table === "object" && !Array.isArray(table) &&
        (table.sourceSchema === undefined || table.version === undefined);
      if (data.source !== undefined && !needsDefaults) continue;
      let saved = metadata.get(data.resultSetId);
      if (!saved) {
        const row = this.db.query("SELECT source,columns FROM result_sets WHERE id=?1", [data.resultSetId]).rows[0];
        if (!row) throw problem(400, "Результат блока не найден");
        saved = { source: row.source, table: createTableSpec(row.columns) };
        metadata.set(data.resultSetId, saved);
      }
      node.data = {
        ...data,
        ...(data.source === undefined && { source: saved.source }),
        ...(needsDefaults && { table: { ...saved.table, ...table } }),
      };
    }
  }
  patchBoard(id: string, input: unknown): Board {
    const b = z
      .object({
        baseRevision: z.number().int().nonnegative(),
        mutationId: z.uuid(),
        name: name.optional(),
        operations: z.array(z.record(z.string(), z.unknown())).max(200),
      })
      .parse(input);
    return this.store.once(`board-operations:${id}`, b.mutationId, b, () => {
      const base = this.boardAtRevision(id, b.baseRevision);
      const document = structuredClone(base.document);
      // Remember the actual item even when several additions use the same ID.
      const additions = new WeakMap<object, number>();
      const append = <T extends object>(items: T[], item: T, index: number) => {
        additions.set(item, index);
        items.push(item);
      };
      const slides = () => {
        if (!document.slides)
          throw problem(
            400,
            "Операции со слайдами доступны только в презентациях",
          );
        return document.slides;
      };
      for (const [index, op] of b.operations.entries()) {
        const field = <T>(key: string, schema: z.ZodType<T>): T =>
          parseBoardPatchField(schema, op[key], ["operations", index, key]);
        const type = field("type", boardPatchOperationType);
        const key =
          type.startsWith("update_") || type.startsWith("remove_")
            ? field("id", slideId)
            : "";
        switch (type) {
          case "add_slide": {
            const list = slides();
            const slide = {
              ...presentationSlideDefaults(list.at(-1)),
              ...field("slide", presentationSlideSchema),
            };
            if (list.some((item) => item.id === slide.id))
              throw new z.ZodError([
                {
                  code: "custom",
                  params: { publicBoardRule: true },
                  path: ["operations", index, "slide", "id"],
                  message: "Слайд с таким id уже существует",
                },
              ]);
            const layout = field(
              "layout",
              z.enum(PRESENTATION_LAYOUTS).optional(),
            );
            slide.grid ??= getDefaultPresentationGrid(this.db);
            append(list, slide, index);
            if (layout)
              document.nodes.push(...createPresentationLayout(layout, slide));
            break;
          }
          case "update_slide": {
            const slide = slides().find((item) => item.id === key);
            if (!slide) throw new BoardPatchTargetError(index, "slide");
            const patch = field("patch", slidePatchSchema);
            Object.assign(slide, patch);
            break;
          }
          case "remove_slide": {
            const existing = slides();
            if (!existing.some((item) => item.id === key))
              throw new BoardPatchTargetError(index, "slide");
            document.slides = existing.filter((item) => item.id !== key);
            document.nodes = document.nodes.filter(
              (node) => node.slideId !== key,
            );
            document.edges = document.edges.filter(
              (edge) => edge.slideId !== key,
            );
            break;
          }
          case "reorder_slides": {
            const existing = new Map(
              slides().map((slide) => [slide.id, slide]),
            );
            const order = field(
              "slideIds",
              z.array(slideId).max(PRESENTATION_MAX_SLIDES),
            );
            if (
              order.length !== existing.size ||
              new Set(order).size !== order.length ||
              order.some((id) => !existing.has(id))
            )
              throw problem(400, "Укажите каждый слайд ровно один раз");
            document.slides = order.map((id) => existing.get(id)!);
            break;
          }
          case "add_node":
            append(
              document.nodes,
              withNewChartSize(
                field("node", newBoardItem) as unknown as BoardNode,
                document.slides,
              ),
              index,
            );
            break;
          case "update_node": {
            const node = document.nodes.find((n) => n.id === key);
            if (!node) throw new BoardPatchTargetError(index, "node");
            const patch = field("patch", nodePatchSchema);
            const data = { ...node.data, ...patch.data };
            // Omitting color preserves it. An explicit null restores the default sticky fill.
            if (patch.data?.color === null) delete data.color;
            if (
              patch.data &&
              supportsDataRotation(node.data?.kind) &&
              !supportsDataRotation(data.kind) &&
              !Object.hasOwn(patch.data, "rotation")
            ) delete data.rotation;
            if (
              patch.data &&
              !Object.hasOwn(patch.data, "textRuns") &&
              node.data?.textRuns?.length &&
              supportsTextRuns(node.data)
            ) {
              if (!supportsTextRuns(data)) delete data.textRuns;
              else if (
                typeof node.data.text === "string" &&
                typeof data.text === "string" &&
                data.text !== node.data.text
              )
                data.textRuns = updateTextRuns(
                  node.data.text,
                  data.text,
                  node.data.textRuns,
                );
            }
            const frame =
              hasBoardCardHeading(data) &&
              patch.data?.view === "chart" &&
              patch.width === undefined &&
              patch.height === undefined &&
              patch.position === undefined
                ? firstChartFrame(node, document.slides?.find(slide => slide.id === node.slideId))
                : {};
            Object.assign(node, frame, patch, { data });
            break;
          }
          case "remove_node":
            if (!document.nodes.some((n) => n.id === key))
              throw new BoardPatchTargetError(index, "node");
            document.nodes = document.nodes.filter((n) => n.id !== key);
            document.edges = document.edges.filter(
              (e) => e.source !== key && e.target !== key,
            );
            break;
          case "add_edge":
            append(
              document.edges,
              field("edge", newBoardItem) as BoardDocument["edges"][number],
              index,
            );
            break;
          case "update_edge": {
            const edge = document.edges.find((e) => e.id === key);
            if (!edge) throw new BoardPatchTargetError(index, "edge");
            const patch = field("patch", edgePatchSchema);
            // Null clears optional geometry fields. The complete document
            // validates both ends before any write commits.
            Object.assign(
              edge,
              Object.fromEntries(
                Object.entries(patch).map(([key, value]) => [
                  key,
                  value === null ? undefined : value,
                ]),
              ),
            );
            break;
          }
          case "remove_edge":
            document.edges = document.edges.filter((e) => e.id !== key);
            break;
          default:
            throw problem(400, "Неизвестная операция доски");
        }
      }
      // Clean references to explicitly removed members before full-document
      // validation. Invalid new IDs still fail the relationship checks.
      // Validate individual node payloads before resolving their geometry.
      try {
        this.bindNewSnapshots(document.nodes, additions);
        const nodes = patchDocumentNodes.parse({ document }).document.nodes;
        return this.updateBoard(id, {
          baseRevision: b.baseRevision,
          mutationId: b.mutationId,
          name: b.name,
          document: {
            ...document,
            nodes: reconcileFrameNodes(base.document.nodes, nodes),
          },
        });
      } catch (error) {
        if (!(error instanceof z.ZodError)) throw error;
        throw new z.ZodError(
          error.issues.map((issue) => ({
            ...issue,
            path: boardPatchIssuePath(
              issue.path,
              document,
              b.operations,
              additions,
            ),
          })),
        );
      }
    });
  }
}
