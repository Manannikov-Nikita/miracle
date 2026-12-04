import { z } from "zod";
import { readResultPage, resultReadInput } from "./result-preview.js";
import { queryReceipt, readDiagnostic } from "./tool-diagnostics.js";
import { randomUUID } from "node:crypto";
import { listPage, listProperties } from "./list-page.js";
import { readGuide, guideProperties } from "./guide-pages.js";
import { presentationGuide } from "../presentation-guide.js";
import { PRESENTATION_LAYOUTS } from "../../shared/presentation-layouts.js";
import { boardFrameSchema } from "../../shared/board-frames.js";
import { customChartGuide } from "../custom-chart-guide.js";
import { chartGuide } from "../chart-guide.js";
import {
  boardKindSchema,
  sourceSchema,
  boardEdgeAppearanceSchema,
  boardEdgePointSchema,
} from "../validation.js";
import { problem } from "../project-store.js";
import type { AgentManager, ActiveAgent } from "./manager.js";
import { entityWorkInput } from "./entity-work.js";
import { shapeSpecSchema } from "../../shared/shapes.js";
import { textStyleSchema } from "../../shared/text-style.js";
import {
  presentationSlideSchema,
  cardHeadingFontSizeSchema,
} from "../../shared/board-schema.js";
import { BOARD_CARD_SUBTITLE_LIMIT } from "../../shared/board-card-heading.js";
import { miracleToolFailure, miracleToolSummary } from "./tool-activity.js";
import {
  readBoardScene,
  readBoardItems,
  applyBoardSpatial,
  sceneInputSchema,
  itemsInputSchema,
  spatialInputSchema,
} from "../board-agent.js";

const shapeGuide =
  "Shapes use data {title,kind:'shape',text,shape:{type,...}}. Shape type is rectangle|rounded-rectangle|ellipse|triangle|diamond|hexagon|arrow|line. A line is a standalone visual shape node, not an edge; it has no connection handles. Line fields: lineDirection (horizontal|vertical|diagonal-down|diagonal-up), lineStart/lineEnd (none|arrow). Defaults are horizontal with no arrowheads; set lineEnd:arrow for an arrow. Use width/height to control length and diagonal slope; fill and text are not rendered for lines. Optional shape fields: rotation (0–360 degrees clockwise around the shape center; default 0), fill (#RRGGBB or transparent), stroke/textColor (#RRGGBB), strokeWidth (0-12), strokeStyle (solid|dashed|dotted), opacity (0-1), cornerRadius (0-50 percent), fontSize (8-144), fontFamily (sans|serif|mono|humanist|display), bold/italic/underline (boolean), textAlign (left|center|right), verticalAlign (top|middle|bottom). Shape text is plain text, up to 200000 characters; do not supply SVG or HTML markup as geometry. Use node width/height to resize; interactive shapes have a 40×40 minimum.";
const textGuide =
  " Standalone text blocks can be grouped in a frame and use data {title,kind:'text',text,textStyle:{...}}. Text is plain multiline text, up to 200000 characters. Optional textStyle fields: textColor (#RRGGBB), fontSize (8-144), fontFamily (sans|serif|mono|humanist|display), bold/italic/underline (boolean), textAlign (left|center|right), verticalAlign (top|middle|bottom). Settings apply to the whole block. Choose textColor with sufficient contrast against the board or slide background.";

const boardAuthoringGuide = {
  ...presentationGuide,
  shapes: { usage: shapeGuide, schema: z.toJSONSchema(shapeSpecSchema) },
  text: { usage: textGuide.trim(), schema: z.toJSONSchema(textStyleSchema) },
  frame: z.toJSONSchema(boardFrameSchema),
};

const string = { type: "string" };
const integer = { type: "integer", minimum: 0 };
const object = { type: "object" };
const id = { type: "string", format: "uuid" };
const kind = { type: "string", enum: ["board", "presentation"] };
const slideProperties = {
  title: { type: "string", minLength: 1, maxLength: 200 },
  background: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
  backgroundGradient: z.toJSONSchema(
    presentationSlideSchema.shape.backgroundGradient.unwrap(),
  ),
  speakerNotes: z.toJSONSchema(presentationSlideSchema.shape.speakerNotes.unwrap()),
  skipped: { type: "boolean" },
  grid: z.toJSONSchema(presentationSlideSchema.shape.grid.unwrap()),
};
const mutation = { baseRevision: integer, mutationId: id };
const nullable = (schema: Record<string, unknown>) => ({
  anyOf: [schema, { type: "null" }],
});
const edgePoint = nullable(z.toJSONSchema(boardEdgePointSchema));
const edgeEndpoint = nullable({ type: "string", minLength: 1, maxLength: 200 });
const edgeHandle = nullable({
  type: "string",
  enum: ["top", "right", "bottom", "left"],
});
const edgePatchFields = {
  label: { type: "string", maxLength: 500 },
  labelPosition: nullable({ type: "number", minimum: 0, maximum: 1 }),
  appearance: z.toJSONSchema(boardEdgeAppearanceSchema),
  source: edgeEndpoint,
  target: edgeEndpoint,
  sourcePoint: edgePoint,
  targetPoint: edgePoint,
  sourceHandle: edgeHandle,
  targetHandle: edgeHandle,
  bend: {
    ...edgePoint,
    description:
      "Offset from endpoint midpoint, not an absolute point. Null restores automatic routing.",
  },
};
const entityTargets = {
  type: "array",
  minItems: 1,
  maxItems: 100,
  items: {
    type: "object",
    properties: {
      kind: {
        type: "string",
        enum: [
          "editor",
          "query",
          "file",
          "board",
          "board-node",
          "board-edge",
          "board-slide",
        ],
      },
      id: string,
      boardId: id,
    },
    required: ["kind", "id"],
    additionalProperties: false,
  },
};
const nodePatchSchema = {
  type: "object",
  properties: {
    position: {
      type: "object",
      properties: {
        x: { type: "number", minimum: -1000000, maximum: 1000000 },
        y: { type: "number", minimum: -1000000, maximum: 1000000 },
      },
      required: ["x", "y"],
    },
    width: {
      type: "number",
      exclusiveMinimum: 0,
      maximum: 10000,
      description:
        "Node width in board coordinates. For proportional resizing set width and height together; read chart_guide.",
    },
    height: {
      type: "number",
      exclusiveMinimum: 0,
      maximum: 10000,
      description: "Node height in board coordinates.",
    },
    data: {
      type: "object",
      properties: {
        title: string,
        subtitle: {
          type: "string",
          maxLength: BOARD_CARD_SUBTITLE_LIMIT,
          description: "Optional second line on board table and chart cards.",
        },
        titleFontSize: z.toJSONSchema(cardHeadingFontSizeSchema),
        subtitleFontSize: z.toJSONSchema(cardHeadingFontSizeSchema),
        kind: {
          type: "string",
          enum: [
            "result",
            "note",
            "markdown",
            "shape",
            "text",
            "image",
            "table",
            "frame",
          ],
        },
        text: { type: "string", maxLength: 200000 },
        frame: object,
        textStyle: object,
        shape: object,
        view: { type: "string", enum: ["table", "chart", "custom"] },
        chart: {
          type: "object",
          description: "Complete chart; see chart_guide section schema.",
        },
        table: object,
        customChart: object,
        resultSetId: id,
        source: object,
      },
      additionalProperties: true,
    },
  },
  // The same envelope is used by update_edge and update_slide.
  additionalProperties: true,
};
const textPaging = {
  offset: integer,
  limit: { type: "integer", minimum: 1, maximum: 64000 },
};
const responseLimit = 512000;
const mutationResponse = {
  type: "string",
  enum: ["compact", "document"],
  description:
    "Defaults to an ID/revision receipt. Use document for the full response when needed.",
};
const documentMutations = new Set([
  "create_editor",
  "edit_editor",
  "save_query",
  "create_board",
  "board_patch",
]);
function textPage(text: string, args: Record<string, unknown>) {
  const offset = z
    .number()
    .int()
    .nonnegative()
    .max(1000000000)
    .default(0)
    .parse(args.offset);
  const limit = z
    .number()
    .int()
    .min(1)
    .max(64000)
    .default(1024)
    .parse(args.limit);
  const value = text.slice(offset, offset + limit);
  return {
    value,
    offset,
    totalLength: text.length,
    nextOffset:
      offset + value.length < text.length ? offset + value.length : null,
  };
}
function sqlPage<T extends { sql: string }>(
  document: T,
  args: Record<string, unknown>,
) {
  const page = textPage(document.sql, args);
  return {
    ...document,
    sql: page.value,
    sqlOffset: page.offset,
    sqlLength: page.totalLength,
    nextOffset: page.nextOffset,
  };
}
function compactResult(result: unknown, name: string) {
  const value = result as Record<string, unknown>;
  // A completed mutation must remain successful even when its full document is too large for a tool response.
  const fields = [
    "id",
    "name",
    "revision",
    "updatedAt",
    "status",
    "resultSetId",
    "rowCount",
    "startedAt",
    "finishedAt",
  ];
  const receipt: Record<string, unknown> = { compact: true };
  for (const key of fields)
    if (value[key] !== undefined) receipt[key] = value[key];
  if (["create_editor", "edit_editor"].includes(name))
    receipt.readWith = {
      tool: "read_editor",
      arguments: { id: value.id, offset: 0 },
    };
  else if (name === "save_query")
    receipt.readWith = {
      tool: "read_query",
      arguments: { id: value.id, offset: 0 },
    };
  else if (["create_board", "board_patch", "read_board"].includes(name))
    receipt.readWith = {
      tool: "read_board",
      arguments: {
        id: value.id,
        revision: value.revision,
        format: "json",
        offset: 0,
      },
    };
  return receipt;
}
const documentFields = {
  name: string,
  sql: string,
  connectionId: string,
  database: string,
  catalog: string,
  schema: string,
  dateRange: object,
};
const tool = (
  name: string,
  description: string,
  properties: Record<string, unknown> = {},
  required: string[] = [],
  readOnlyHint = true,
) => ({
  name,
  description,
  inputSchema: {
    type: "object",
    properties,
    required,
    additionalProperties: false,
  },
  annotations: { readOnlyHint, destructiveHint: false, openWorldHint: false },
});
export const miracleTools = [
  tool(
    "begin_entity_work",
    "Before reading an entity for editing, claim the exact entities you will work on. Use board-node/board-edge with boardId for blocks and links; board-slide with boardId and the slide id for slide metadata; board for the name and slide list/order. Slide deletion also touches its blocks and links. File id is a project-relative path; claim before native file writes. Read fresh content after claiming. Locks remain until end_entity_work or task end.",
    { entities: entityTargets },
    ["entities"],
    false,
  ),
  tool(
    "end_entity_work",
    "Release the exact entities whose work is complete, including their linked aliases. Other work remains locked.",
    { entities: entityTargets },
    ["entities"],
    false,
  ),
  tool(
    "project_context",
    "Read stable project/target IDs, or read a message's exact selection by messageId and character offset.",
    { messageId: id, ...textPaging },
  ),
  tool(
    "list_connections",
    "List connection names, IDs and public SQL context. Credentials are never returned. Large lists return items and nextOffset.",
    listProperties,
  ),
  tool(
    "read_schema",
    "Read paginated schemas, tables or columns from a connection. Tables/columns require schema; continue with nextCursor.",
    {
      connectionId: id,
      kind: { type: "string", enum: ["schemas", "tables", "columns"] },
      schema: string,
      table: string,
      catalog: string,
      cursor: string,
      limit: { type: "integer", minimum: 1, maximum: 500 },
    },
    ["connectionId"],
  ),
  tool(
    "list_editors",
    "List current server-persisted SQL documents and revisions. Large lists return items and nextOffset.",
    listProperties,
  ),
  tool(
    "read_editor",
    "Read SQL, source context and revision. SQL is chunked by UTF-16 character offset/limit (default 1024, max 64000); follow nextOffset until null. Check revision remains unchanged across pages.",
    { id, ...textPaging },
    ["id"],
  ),
  tool(
    "create_editor",
    "Open a SQL document, also available when browser reconnects. Required id UUID identifies this creation and deduplicates retries. Returns an id/revision receipt; use read_editor for SQL.",
    { id, ...documentFields, response: mutationResponse },
    ["id", "name", "sql", "connectionId"],
    false,
  ),
  tool(
    "edit_editor",
    "Update SQL/document fields at expected revision. Stale versions fail; read again before retrying. mutationId must be a fresh UUID per operation.",
    { id, ...mutation, ...documentFields, response: mutationResponse },
    ["id", "baseRevision", "mutationId"],
    false,
  ),
  tool(
    "list_queries",
    "List saved query metadata and SQL lengths without full SQL; use read_query for content. Large lists return items and nextOffset.",
    listProperties,
  ),
  tool(
    "read_query",
    "Read a saved query and revision. SQL is chunked by UTF-16 character offset/limit (default 1024, max 64000); follow nextOffset until null. Check revision remains unchanged across pages.",
    { id, ...textPaging },
    ["id"],
  ),
  tool(
    "save_query",
    "Create/update a saved query. For update provide id and baseRevision. mutationId deduplicates retries.",
    { id, ...mutation, ...documentFields, response: mutationResponse },
    ["name", "sql", "connectionId", "mutationId"],
    false,
  ),
  tool(
    "run_query",
    "Start one read-only SQL query or date batch under normal limits. Wait via query_status, then read_result. Retrying the same mutationId never executes again.",
    { ...documentFields, mutationId: id },
    ["sql", "connectionId", "mutationId"],
    false,
  ),
  tool(
    "query_status",
    "Read compact status. waitMs waits for completion or timeout (up to 10 seconds).",
    {
      id,
      waitMs: { type: "integer", minimum: 0, maximum: 10000 },
    },
    ["id"],
  ),
  tool(
    "export_query_file",
    "Run one read-only SQL query and save a new Parquet file under exports. Supply a path relative to exports, such as sales/orders.parquet. Existing files are never overwritten. Use list_connections to select a source, including the built-in project DuckDB for querying existing exports. Returns the project-relative path and rowCount.",
    {
      sql: string,
      connectionId: id,
      path: string,
      database: string,
      catalog: string,
      schema: string,
    },
    ["sql", "connectionId", "path"],
    false,
  ),
  tool(
    "cancel_query",
    "Cancel a query in this project.",
    { id },
    ["id"],
    false,
  ),
  {
    ...tool(
      "read_result",
      "Result preview defaults to 5 rows, 256 characters per cell and 8 KiB. Read all nextColumnOffset pages at the same row offset, then advance nextOffset. For a growing batch pass the first total as snapshotRowCount. mode detail raises the page budget to 64 KiB. truncatedCells lists absolute [row,column] coordinates, truncatedColumns absolute indices. For exact values use cell:{row,column,offset?,limit?} or column:{index,offset?,limit?}; concatenate json fragments by UTF-16 nextOffset and JSON.parse. Use materialize_result for aggregation over all rows.",
    ),
    inputSchema: z.toJSONSchema(resultReadInput, { io: "input" }),
  },
  tool(
    "materialize_result",
    "Create or reuse an expiring local DuckDB table for a saved resultSetId (id). Run SQL on the returned connectionId and table to aggregate stored rows without rerunning the source query.",
    { id },
    ["id"],
    false,
  ),
  tool(
    "read_diagnostic",
    "Read sanitized diagnostic text from this task by diagnosticId. Follow nextOffset for explicit details.",
    {
      diagnosticId: id,
      offset: integer,
      limit: { type: "integer", minimum: 2, maximum: 2048 },
    },
    ["diagnosticId"],
  ),
  tool(
    "list_boards",
    "List board and presentation IDs, names, kinds and revisions. Supply kind to filter; follow nextOffset on large lists.",
    { kind, ...listProperties },
  ),
  tool(
    "read_board",
    "Read board metadata by default; use read_board_scene for geometry or read_board_items for selected content. Explicit format document returns the full board when it fits. Format json returns exact document JSON in UTF-16 character offset/limit chunks (default 1024, max 64000); concatenate json fields until nextOffset is null and parse. Check revision remains unchanged across pages.",
    {
      id,
      revision: integer,
      format: { type: "string", enum: ["compact", "document", "json"] },
      ...textPaging,
    },
    ["id"],
  ),
  {
    ...tool(
      "read_board_scene",
      "Read compact board geometry and spatial relationships. Uses painted bounds, including rotation and arrowheads; saved width/height can differ. No full text, SQL, table rows or chart source. Focus nodeIds to inspect neighbors; continue pages at the returned revision. Presentations use separate slide coordinate systems.",
    ),
    inputSchema: sceneInputSchema,
  },
  {
    ...tool(
      "read_board_items",
      "Read exact content only for selected nodeIds/edgeIds. Concatenate jsonChunk pages at the same returned revision until nextOffset is null, then parse JSON. Prefer read_board_scene for placement; use this only for content/settings changes.",
    ),
    inputSchema: itemsInputSchema,
  },
  {
    ...tool(
      "board_spatial",
      "Atomically move, place, align, distribute or resize blocks using the same painted geometry as the UI. Requires current baseRevision; retry conflicts after reading a fresh scene. Reuse mutationId only for retrying the identical operation. Returns compact changed geometry, never full board content.",
      {},
      [],
      false,
    ),
    inputSchema: spatialInputSchema,
  },
  tool(
    "delegate_board_task",
    "Delegate a short, independent board-editing task to a real isolated worker using the current profile/model. Supply exact existing nodeIds/edgeIds; each worker can write only its reserved scope. At most two run concurrently; overlapping scopes wait. Prefer delegation for independent groups of simple edits, batching related edits into one task. Release your overlapping claims first. Workers receive no parent history. Poll board_task_status for bounded completion summaries; do not repeat the edits yourself. A mutationId deduplicates task creation.",
    {
      id,
      name: { type: "string", minLength: 1, maxLength: 80 },
      task: { type: "string", minLength: 1, maxLength: 4000 },
      nodeIds: { type: "array", maxItems: 100, items: string },
      edgeIds: { type: "array", maxItems: 100, items: string },
      mutationId: id,
    },
    ["id", "name", "task", "mutationId"],
    false,
  ),
  tool(
    "board_task_status",
    "Read bounded statuses and short summaries of this turn's managed board workers. Optional waitMs waits for a change for at most 10000ms. Failed or cancelled tasks may have already committed edits; inspect the current scene before retrying.",
    { taskId: id, waitMs: { type: "integer", minimum: 0, maximum: 10000 } },
  ),
  tool(
    "cancel_board_task",
    "Stop one managed board worker, revoke its capability and release reservations after its process and in-flight calls stop. Committed edits are retained. Other workers continue.",
    { taskId: id },
    ["taskId"],
    false,
  ),
  tool(
    "create_board",
    "Create an empty board/presentation or pass a v1 document (nodes, edges, slides). Keep original resultSetId/source on result nodes. See presentation_guide for layouts, shapes, text and frames.",
    {
      name: string,
      kind,
      document: object,
      mutationId: id,
      response: mutationResponse,
    },
    ["name", "mutationId"],
    false,
  ),
  tool(
    "board_patch",
    "Atomically edit nodes, edges or slides. add_* needs node/edge/slide; update_* needs id and patch; remove_* needs id; reorder_slides needs all slideIds. New presentation nodes/edges require slideId. Read current objects with read_board_items: nested data settings are replaced whole. Guides: chart_guide (schema), custom_chart_guide, presentation_guide (layouts, shapes, text, frame).",
    {
      id,
      ...mutation,
      name: string,
      response: mutationResponse,
      operations: {
        type: "array",
        items: {
          type: "object",
          properties: {
            type: {
              type: "string",
              enum: [
                "add_node",
                "update_node",
                "remove_node",
                "add_edge",
                "update_edge",
                "remove_edge",
                "add_slide",
                "update_slide",
                "remove_slide",
                "reorder_slides",
              ],
            },
            id: string,
            patch: {
              ...nodePatchSchema,
              description:
                "update_node uses position/width/height/data; update_edge uses label/appearance/source/target/points/handles/bend; update_slide uses title/background/backgroundGradient/grid/speakerNotes/skipped. For attached edge ends use source/target node IDs; for free ends use sourcePoint/targetPoint. Detach by clearing node and handle to null and supplying point; reattach by clearing point to null. Null resets optional edge fields.",
              properties: {
                ...nodePatchSchema.properties,
                ...edgePatchFields,
                ...slideProperties,
              },
            },
            node: object,
            edge: object,
            slide: {
              type: "object",
              properties: { id: string, ...slideProperties },
              required: ["id", "title", "background"],
              additionalProperties: false,
            },
            layout: {
              type: "string",
              enum: PRESENTATION_LAYOUTS,
              description: "Optional editable composition for add_slide.",
            },
            slideIds: { type: "array", maxItems: 100, items: string },
          },
          required: ["type"],
        },
        maxItems: 200,
      },
    },
    ["id", "baseRevision", "mutationId", "operations"],
    false,
  ),
  tool(
    "presentation_guide",
    "Slide layouts, canvas, grid, typography and board shapes/frames. List sections or read one.",
    guideProperties,
  ),
  tool(
    "chart_guide",
    "Standard charts: binding, appearance, exact chart schema, examples and resizing. List sections or read one.",
    guideProperties,
  ),
  tool(
    "custom_chart_guide",
    "Custom chart contract, runtime, examples and diagnostics. List sections or read one.",
    guideProperties,
  ),
  tool(
    "read_custom_chart_status",
    "Read current browser diagnostics. Aggregate status covers all fresh observations; reports are paged (default 2/max 20). Pass an explicit limit for full messages. Follow nextOffset until null and inspect total. not_observed means no browser confirmation; rendered means initialization completed, not visual correctness.",
    {
      id,
      nodeId: string,
      offset: integer,
      limit: { type: "integer", minimum: 1, maximum: 20 },
    },
    ["id", "nodeId"],
  ),
  tool(
    "permission_prompt",
    "Native Claude runtime permission callback; do not call as part of a task.",
    { tool_name: string, input: object },
    [],
    false,
  ),
];

export async function callMiracleTool(
  manager: AgentManager,
  active: ActiveAgent,
  name: string,
  input: unknown,
) {
  return manager.withToolCall(active, () =>
    manager.store.work.runAs(manager.workActor(active), async () => {
      manager.authorizeTool(active, name, input);
      // Permission callbacks already own an approval/question lifecycle.
      if (name === "permission_prompt")
        return executeMiracleTool(manager, active, name, input);
      manager.store.work.assertActor();
      const tool = miracleTools.some((entry) => entry.name === name)
        ? name
        : "unknown_tool";
      const details = {
        id: randomUUID(),
        source: "miracle",
        tool,
        ...(active.worker
          ? {
              worker: {
                id: active.worker.id,
                name: active.worker.name,
                color: active.worker.color,
              },
            }
          : {}),
      };
      const started = performance.now();
      const write = (extra: Record<string, unknown>) =>
        manager.store.message(
          active.turn.chatId,
          active.turn.id,
          "action",
          tool,
          { ...details, ...extra },
        );
      const stillOwned = () =>
        (manager.active === active ||
          (active.worker && manager.active?.turn.id === active.turn.id)) &&
        !active.ending &&
        ["running", "waiting"].includes(
          manager.store.turn(active.turn.id).status,
        );
      write({ phase: "started", status: "running" });
      try {
        const result = await executeMiracleTool(manager, active, name, input);
        if (stillOwned())
          write({
            phase: "completed",
            status: "completed",
            durationMs: Math.max(0, Math.round(performance.now() - started)),
            ...miracleToolSummary(name, result),
          });
        return result;
      } catch (error) {
        if (stillOwned())
          write({
            phase: "completed",
            status: active.cancelled ? "cancelled" : "failed",
            durationMs: Math.max(0, Math.round(performance.now() - started)),
            summary: active.cancelled
              ? "Действие отменено"
              : miracleToolFailure(error),
          });
        throw error;
      }
    }),
  );
}

async function executeMiracleTool(
  manager: AgentManager,
  active: ActiveAgent,
  name: string,
  input: unknown,
) {
  manager.store.work.assertActor();
  if (!manager.isActive(active))
    throw problem(401, "Agent task is no longer active");
  const args = z.record(z.string(), z.unknown()).parse(input || {});
  const key = () => z.uuid().parse(args.id);
  const store = manager.store,
    ops = manager.operations,
    services = manager.services;
  let result: unknown;
  const response = documentMutations.has(name)
    ? z.enum(["compact", "document"]).default("compact").parse(args.response)
    : undefined;
  switch (name) {
    case "begin_entity_work":
    case "end_entity_work": {
      const { entities } = entityWorkInput.parse(args);
      const snapshot =
        name === "begin_entity_work"
          ? store.work.begin(entities)
          : store.work.end(entities);
      const workerId = active.worker?.id;
      const locks = workerId
        ? snapshot.locks.filter((lock) => lock.worker?.id === workerId)
        : snapshot.locks;
      const visible = { revision: snapshot.revision, locks };
      // Each real lock includes chat, turn and time. Skip serializing large lock sets just to measure them.
      if (
        locks.length <= 100 &&
        Buffer.byteLength(JSON.stringify(JSON.stringify(visible))) + 128 <= 8192
      ) {
        result = visible;
        break;
      }
      // Reservations can include hundreds of incident edges, even for one requested node.
      // Report current holdings of this caller, including a worker's retained reservations after end.
      const heldByCaller: Record<string, number> = {};
      for (const lock of locks) {
        if (lock.turnId !== active.turn.id || lock.worker?.id !== workerId)
          continue;
        const kind = lock.target.kind;
        heldByCaller[kind] = (heldByCaller[kind] ?? 0) + 1;
      }
      result = {
        compact: true,
        revision: snapshot.revision,
        requestedCount: entities.length,
        heldByCaller,
      };
      break;
    }
    case "project_context":
      result =
        args.messageId !== undefined
          ? manager.readMessageSelection(
              active,
              args.messageId,
              args.offset,
              args.limit,
            )
          : manager.projectContext(active);
      break;
    case "list_connections":
      result = listPage(services.connections(), args);
      break;
    case "read_schema":
      result = await services.schema(z.uuid().parse(args.connectionId), {
        ...args,
        limit: args.limit ?? 20,
      });
      break;
    case "list_editors":
      result = listPage(
        store.editors().map((d) => ({
          id: d.id,
          name: d.name,
          revision: d.revision,
          connectionId: d.connectionId,
        })),
        args,
      );
      break;
    case "read_editor":
      result = sqlPage(store.editor(key()), args);
      break;
    case "create_editor":
      key();
      result = store.createEditor(args);
      break;
    case "edit_editor":
      result = store.updateEditor(key(), args);
      break;
    case "list_queries":
      result = listPage(
        ops.queries().map(({ sql, ...metadata }) => ({
          ...metadata,
          sqlLength: sql.length,
        })),
        args,
      );
      break;
    case "read_query":
      result = sqlPage(ops.query(key()), args);
      break;
    case "save_query":
      z.uuid().parse(args.mutationId);
      result = await ops.saveQuery(
        args,
        args.id === undefined ? undefined : key(),
      );
      break;
    case "run_query": {
      const run = await services.run(
        sourceSchema.parse(args),
        z.uuid().parse(args.mutationId),
      );
      active.runIds.add(run.id);
      result = queryReceipt(active, run);
      break;
    }
    case "query_status":
      result = queryReceipt(
        active,
        await services.status(
          key(),
          z.number().int().min(0).max(10000).default(0).parse(args.waitMs),
        ),
      );
      break;
    case "materialize_result":
    case "export_query_file": {
      const controller = new AbortController();
      const exports = (active.exportControllers ??= new Set());
      exports.add(controller);
      try {
        result =
          name === "materialize_result"
            ? await services.materializeResult(key(), controller.signal)
            : await services.exportFile(
                sourceSchema.parse(args),
                z.string().min(1).max(4096).parse(args.path),
                controller.signal,
              );
      } finally {
        exports.delete(controller);
      }
      break;
    }
    case "cancel_query":
      result = queryReceipt(active, services.cancel(key()));
      break;
    case "read_result":
      result = await readResultPage(services, args);
      break;
    case "read_diagnostic":
      result = readDiagnostic(active, args);
      break;
    case "list_boards":
      result = listPage(
        ops.boards(boardKindSchema.optional().parse(args.kind)),
        args,
      );
      break;
    case "read_board": {
      const board =
        args.revision === undefined
          ? ops.board(key())
          : ops.boardAtRevision(
              key(),
              z.number().int().nonnegative().parse(args.revision),
            );
      const format = z
        .enum(["compact", "document", "json"])
        .default("compact")
        .parse(args.format);
      if (format === "json") {
        const { document, ...metadata } = board;
        const { value, ...page } = textPage(JSON.stringify(document), args);
        result = { ...metadata, format, json: value, ...page };
      } else
        result =
          format === "document"
            ? board
            : {
                ...compactResult(board, name),
                kind: board.document.kind ?? "board",
                nodeCount: board.document.nodes.length,
                edgeCount: board.document.edges.length,
                slideCount: board.document.slides?.length ?? 0,
              };
      break;
    }
    case "read_board_scene":
      result = readBoardScene(ops, args);
      break;
    case "read_board_items":
      result = readBoardItems(ops, args);
      break;
    case "board_spatial":
      result = applyBoardSpatial(ops, args);
      break;
    case "delegate_board_task":
      result = await manager.startBoardTask(active, args);
      break;
    case "board_task_status":
      result = await manager.boardTaskStatus(active, args);
      break;
    case "cancel_board_task":
      result = await manager.cancelBoardTask(active, args);
      break;
    case "create_board":
      z.uuid().parse(args.mutationId);
      result = ops.createBoard(args);
      break;
    case "board_patch": {
      const board = ops.patchBoard(key(), args);
      result = active.worker
        ? {
            id: board.id,
            name: board.name,
            revision: board.revision,
            updatedAt: board.updatedAt,
          }
        : board;
      break;
    }
    case "presentation_guide":
      result = readGuide(boardAuthoringGuide, args);
      break;
    case "custom_chart_guide":
      result = readGuide(customChartGuide, args);
      break;
    case "chart_guide":
      result = readGuide(chartGuide, args);
      break;
    case "read_custom_chart_status": {
      const status = ops.customChartStatus(
        key(),
        z.string().min(1).max(200).parse(args.nodeId),
      );
      const offset = z
        .number()
        .int()
        .min(0)
        .max(1000000000)
        .default(0)
        .parse(args.offset);
      const limit = z
        .number()
        .int()
        .min(1)
        .max(20)
        .default(2)
        .parse(args.limit);
      const reports = status.reports
        .slice(offset, offset + limit)
        .map((report) =>
          args.limit === undefined &&
          report.message &&
          report.message.length > 256
            ? {
                ...report,
                message: report.message.slice(0, 256),
                messageTruncated: true,
              }
            : report,
        );
      result = {
        status: status.status,
        reports,
        offset,
        total: status.reports.length,
        nextOffset:
          offset + reports.length < status.reports.length
            ? offset + reports.length
            : null,
      };
      break;
    }
    case "permission_prompt":
      return manager.requestPermission(active, args);
    default:
      throw problem(404, "Unknown Miracle tool");
  }
  store.work.assertActor();
  if (!manager.isActive(active))
    throw problem(401, "Agent task ended during tool call");
  if (response === "compact" && !(active.worker && name === "board_patch"))
    return compactResult(result, name);
  const json = JSON.stringify(result);
  if (Buffer.byteLength(json) > responseLimit) {
    if (
      result &&
      typeof result === "object" &&
      "id" in result &&
      [
        "create_editor",
        "edit_editor",
        "save_query",
        "run_query",
        "query_status",
        "cancel_query",
        "create_board",
        "board_patch",
        "read_board",
      ].includes(name)
    )
      return compactResult(result, name);
    throw problem(
      413,
      "Результат инструмента слишком велик. Запросите меньший объём данных.",
    );
  }
  return result;
}
