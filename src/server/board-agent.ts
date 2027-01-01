import { z } from "zod";
import { randomUUID } from "node:crypto";
import { detachChart, resolveChart } from "../shared/linked-charts.js";
import { basename, extname } from "node:path";
import { readProjectImageBytes } from "./project-files.js";
import { storeBoardImage } from "./board-image-routes.js";
import { boardImageSchema } from "../shared/board-images.js";
import { toolInputSchema } from "./agents/tool-schema.js";
import {
  getNodeLineEndpoints,
  getNodeRotation,
  getNodeVisualBounds,
  type VisualBounds,
} from "../shared/board-geometry.js";
import {
  type Axis,
  alignBoardNodes,
  placeBoardNode,
  resizeBoardNode,
  translateBoardNode,
  unionBounds,
} from "../shared/board-layout.js";
import {
  boardKind,
  DEFAULT_PRESENTATION_GRID,
  presentationInsertionOffset,
  presentationSize,
} from "../shared/presentation.js";
import {
  copyFrameNode,
  reconcileFrameNodes,
  getBoardFrame,
} from "../shared/board-frames.js";
import { resolveShape, shapeSpecSchema } from "../shared/shapes.js";
import {
  assignGroup,
  groupSelectionIds,
  moveGroupEdges,
  resizeGroup,
  selectionEdges,
} from "../shared/board-groups.js";
import { boardLayerStacks, moveBoardLayers, moveEdgeLayer } from "../shared/board-layers.js";
import { frameGestureIds, resizeFrameContents } from "../shared/frame-gestures.js";
import { savedBoardSqlTable } from "../shared/board-table-layout.js";
import { BOARD_NODE_LIMIT } from "../shared/board-limits.js";
import type { BoardDocument, BoardEdge, BoardNode } from "../shared/types.js";
import { problem } from "./project-store.js";
import type { WorkspaceOperations } from "./workspace-operations.js";
import type { AgentToolServices } from "./agents/manager.js";
import { previewTableData } from "./board-table-preview.js";
export { tableGuide } from "./table-guide.js";
export { tablePatchInputSchema, patchBoardTable } from "./board-table-patch.js";

const id = z.string().min(1).max(200);
const revision = z.number().int().nonnegative();
const maxSpatialNodes = 32;
const ids = z.array(id).min(1).max(maxSpatialNodes).meta({ uniqueItems: true });
const page = {
  id: z.uuid(),
  revision: revision
    .optional()
    .describe("Use the revision from the first page on every continuation."),
  nodeIds: ids.optional(),
  edgeIds: ids.optional(),
  offset: z.number().int().nonnegative().default(0),
};
const sceneInput = z
  .strictObject({
    ...page,
    area: z.strictObject({
      x: z.number(), y: z.number(),
      width: z.number().positive(), height: z.number().positive(),
    }).optional().describe(
      "Only visible nodes whose saved painted bounds intersect this rectangle in document pixels. No edges, hidden sources or focus IDs. Supply slideId on a presentation.",
    ),
    slideId: id
      .optional()
      .describe(
        "Slide ID. Omit to list slides when no focus IDs are supplied.",
      ),
    nodeIds: page.nodeIds.describe(
      "Focus nodes. Includes their incident links and nearby objects on the same slide or board.",
    ),
    includeContents: z.boolean().optional().describe(
      "With nodeIds, mark nested frame and group members (including groups of frame children) and internal links as included:true before move/place/resize withContents or scale.",
    ),
    edgeIds: page.edgeIds.describe(
      "Explicit edges to include with their connected nodes.",
    ),
    includeTextPreview: z
      .boolean()
      .default(false)
      .describe("Include a short text preview when content access is allowed."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(40)
      .describe("Maximum number of scene items on this page."),
  })
  .describe(
    "World pixels, +x right/+y down. Bounds use saved geometry, not browser measurements. layer starts at 1 (back) within one slide and stack: nodes, edges, or frames of equal frameDepth. outsideSlide flags overflow.",
  );
const itemsInput = z.strictObject({
  ...page,
  slideIds: ids
    .optional()
    .describe(
      "Exact slide metadata including speakerNotes, without the slide's nodes or edges.",
    ),
  dataFields: z
    .array(id)
    .min(1)
    .max(32)
    .optional()
    .describe(
      "Return just the node id and these top-level data fields, e.g. ['chart'] or ['text','textStyle']. Edges are returned whole.",
    ),
  offset: page.offset.describe(
    "Pass nextOffset from the preceding page; offsets are UTF-16 code units in the exact JSON.",
  ),
  limit: z
    .number()
    .int()
    .min(4)
    .max(48 * 1024)
    .default(4 * 1024)
    .describe(
      "Maximum UTF-8 bytes of the JSON fragment; wire encoding can require a smaller fragment.",
    ),
}).meta({
  anyOf: [{ required: ["nodeIds"] }, { required: ["edgeIds"] }, { required: ["slideIds"] }],
});
const coordinate = z.number().min(-1_000_000).max(1_000_000);
const tablePreviewInput = z.strictObject({
  id: page.id,
  revision: page.revision,
  nodeId: id,
  format: z
    .enum(["rows", "display", "styles", "schema"])
    .default("rows")
    .describe(
      "Transformed raw rows, formatted text, resolved cell and header overrides by visible column (not theme defaults), or exact data.table.sourceSchema fragments.",
    ),
  offset: page.offset.describe(
    "Row offset, or UTF-16 offset in schema mode. Pin revision for continuations.",
  ),
  limit: z.number().int().min(1).max(32).default(5).describe("Rows per page."),
  columnOffset: z.number().int().nonnegative().default(0),
  columnLimit: z.number().int().min(1).max(32).default(12),
});
const dimension = z.number().gt(0).max(10_000);
const boardImageInput = z.strictObject({
  id: page.id,
  baseRevision: revision,
  mutationId: z.uuid(),
  nodeId: id,
  slideId: id.optional(),
  path: z
    .string()
    .min(1)
    .max(4096)
    .describe(
      "Project-relative PNG, JPEG, GIF or WebP. Max 5 MiB. No URLs or symbolic links.",
    ),
  x: coordinate,
  y: coordinate,
  width: dimension,
  height: dimension,
  title: z.string().max(500).optional(),
  alt: z.string().max(2000).optional(),
  fit: z.enum(["contain", "cover"]).default("contain"),
  crop: boardImageSchema.shape.crop,
  cornerRadius: boardImageSchema.shape.cornerRadius,
  borderWidth: boardImageSchema.shape.borderWidth,
  borderColor: boardImageSchema.shape.borderColor,
  rotation: shapeSpecSchema.shape.rotation.describe("Clockwise degrees around the image block center."),
});
const copyBoardInput = z.strictObject({
  id: page.id.describe("Destination board or presentation."),
  baseRevision: revision,
  mutationId: z.uuid(),
  sourceBoardId: page.id,
  sourceRevision: revision,
  slideId: id
    .optional()
    .describe("Destination slide. Required only for a presentation."),
  items: z
    .array(
      z.strictObject({
        nodeId: id,
        newId: id,
        x: coordinate,
        y: coordinate,
        width: dimension.optional(),
        height: dimension.optional(),
      }),
    )
    .min(1)
    .max(maxSpatialNodes)
    .describe(
      "One entry per source card. Include every child of a selected frame. Preserve dimensions by omitting them.",
    ),
  edges: z
    .array(z.strictObject({ edgeId: id, newId: id }))
    .max(maxSpatialNodes)
    .optional()
    .describe(
      "Optional connectors with both endpoints in items. Free endpoints require board_patch.",
    ),
});
const direction = z.enum(["up", "down"]);
const withContents = z.boolean().optional().describe(
  "Include frame children, their group peers and fully enclosed blocks of free frames recursively. Preview with includeContents:true.",
);
const spatialOperation = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("layer"),
    nodeIds: ids,
    direction,
  }).describe("Move selection including group peers one layer up (front) or down (back) within each stack."),
  z.strictObject({
    type: z.literal("edge_layer"),
    edgeId: id,
    direction,
  }).describe("Move one connector up or down within the slide's edge stack."),
  z.strictObject({
    type: z.literal("group"),
    nodeIds: ids.min(2),
    edgeIds: ids.optional(),
  }).describe("Group nodes including existing groups. Optional edgeIds add loose connectors."),
  z.strictObject({
    type: z.literal("ungroup"),
    nodeIds: ids,
  }).describe("Dissolve each selected group including its loose connectors."),
  z.strictObject({
    type: z.literal("scale"),
    nodeIds: ids,
    factor: z.number().positive(),
    anchor: z.strictObject({ x: coordinate, y: coordinate }),
  }).describe("Scale selection about an absolute point, including group peers, frame contents and internal edges. Clamped like UI."),
  z
    .strictObject({
      type: z.literal("snap_to_grid"),
      nodeIds: ids,
    })
    .describe(
      "Snap the selected group to its slide guides and margins, retaining relative positions.",
    ),
  z
    .strictObject({
      type: z.literal("move"),
      nodeIds: ids,
      withContents,
      dx: coordinate,
      dy: coordinate,
    })
    .describe(
      "Translate every selected node by the same board-coordinate delta.",
    ),
  z
    .strictObject({
      type: z.literal("place"),
      id,
      withContents,
      x: coordinate,
      y: coordinate,
    })
    .describe(
      "Translate the node so the top-left of its painted bounds is at x,y.",
    ),
  z.strictObject({
    type: z.literal("align"),
    nodeIds: ids,
    action: z.enum(["left", "center-x", "right", "top", "center-y", "bottom"]),
    anchorId: id
      .optional()
      .describe(
        "An unchanged reference node. Without it, align to the painted bounds of the group.",
      ),
  }).meta({
    anyOf: [{ required: ["anchorId"] }, { properties: { nodeIds: { minItems: 2 } } }],
  }),
  z
    .strictObject({
      type: z.literal("distribute"),
      nodeIds: ids.min(3),
      axis: z.enum(["x", "y"]),
    })
    .describe(
      "Equalize painted gaps along one axis while holding both outer nodes fixed. Requires enough span to preserve node order.",
    ),
  z
    .strictObject({
      type: z.literal("resize"),
      id,
      withContents: withContents.describe("For a free frame, scale the full selection from includeContents:true with the frame."),
      width: dimension.optional(),
      height: dimension.optional(),
      anchor: z
        .enum([
          "top-left",
          "top-right",
          "bottom-left",
          "bottom-right",
          "center",
        ])
        .default("top-left"),
    })
    .meta({
      description: "Set unrotated width, height or both. Preserve the chosen point of the painted bounds. Supplied dimensions of non-line shapes must be at least 40.",
      anyOf: [{ required: ["width"] }, { required: ["height"] }],
    }),
]);
const spatialInput = z.strictObject({
  id: z.uuid(),
  baseRevision: revision.describe(
    "Exact current revision from read_board_scene or read_board.",
  ),
  mutationId: z.uuid(),
  operations: z
    .array(spatialOperation)
    .min(1)
    .max(32)
    .describe(
      "One canvas per operation. Atomic, ordered, at most 32 nodes (including anchors, peers and implied changes) and 32 edited edges. Claim affected objects first.",
    ),
});

export const sceneInputSchema = toolInputSchema(sceneInput);
export const itemsInputSchema = toolInputSchema(itemsInput);
export const tablePreviewInputSchema = toolInputSchema(tablePreviewInput);
export const copyBoardItemsInputSchema = toolInputSchema(copyBoardInput);
export const boardImageInputSchema = toolInputSchema(boardImageInput);
export const spatialInputSchema = toolInputSchema(spatialInput);

function pagedBoard(
  ops: WorkspaceOperations,
  input: { id: string; revision?: number; offset: number },
) {
  if (input.offset > 0 && input.revision === undefined)
    throw problem(
      400,
      "Укажите ревизию первой страницы",
      "BOARD_REVISION_REQUIRED",
    );
  return input.revision === undefined
    ? ops.board(input.id)
    : ops.boardAtRevision(input.id, input.revision);
}

export async function previewBoardTable(
  ops: WorkspaceOperations,
  services: Pick<AgentToolServices, "result" | "rows">,
  input: unknown,
) {
  const args = tablePreviewInput.parse(input);
  const board = pagedBoard(ops, {
    ...args,
    offset: args.offset || args.columnOffset,
  });
  const [node] = selectedItems(byId(board.document.nodes), [args.nodeId]);
  const owner = board.document.nodes.find(n => n.id === node.data.linkedTableId);
  return previewTableData(services, resolveChart(node, owner).data, {
    ...args,
    revision: board.revision,
    slide: node.slideId !== undefined,
  });
}

function selectedItems<T extends { id: string }>(
  all: ReadonlyMap<string, T>,
  keys: readonly string[] | undefined,
) {
  const unique = new Set(keys);
  if (unique.size !== (keys?.length ?? 0))
    throw problem(
      400,
      "Укажите каждый объект только один раз",
      "DUPLICATE_BOARD_ITEM",
    );
  return [...unique].map((key) => {
    const item = all.get(key);
    if (!item)
      throw problem(404, "Объект доски не найден", "BOARD_ITEM_NOT_FOUND");
    return item;
  });
}

function byId<T extends { id: string }>(items: readonly T[]) {
  return new Map(items.map((item) => [item.id, item]));
}

export function addBoardImage(ops: WorkspaceOperations, input: unknown) {
  const args = boardImageInput.parse(input);
  const {
    id,
    nodeId,
    baseRevision,
    mutationId,
    path,
    x,
    y,
    width,
    height,
    slideId,
  } = args;
  const mimeType = new Map([
    [".png", "image/png"],
    [".jpeg", "image/jpeg"],
    [".jpg", "image/jpeg"],
    [".gif", "image/gif"],
    [".webp", "image/webp"],
  ]).get(extname(path).toLowerCase());
  if (!mimeType)
    throw problem(
      400,
      "Выберите PNG, JPEG, GIF или WebP.",
      "INVALID_BOARD_IMAGE",
    );
  return ops.store.once(`board-image:${id}`, mutationId, args, () => {
    if (ops.board(id).revision !== baseRevision)
      throw problem(
        409,
        "Доска изменилась. Прочитайте её заново.",
        "REVISION_CONFLICT",
      );
    const bytes = readProjectImageBytes(ops.store.context, path);
    ops.store.work.check([{ kind: "file", id: path }]);
    const image = storeBoardImage(ops.store, {
      name: basename(path),
      mimeType,
      dataUrl: `data:${mimeType};base64,${bytes.toString("base64")}`,
    });
    const node = {
      id: nodeId,
      type: "artifact",
      slideId,
      position: { x, y },
      width,
      height,
      data: {
        kind: "image",
        title: args.title ?? image.name,
        rotation: args.rotation,
        image: {
          ...image, fit: args.fit, alt: args.alt, crop: args.crop,
          cornerRadius: args.cornerRadius, borderWidth: args.borderWidth, borderColor: args.borderColor,
        },
      },
    };
    const saved = ops.patchBoard(id, {
      baseRevision,
      mutationId,
      operations: [{ type: "add_node", node }],
    });
    return { id, revision: saved.revision, nodeId, imageId: image.id };
  });
}

/** Snapshot transfer without round-tripping potentially large rows, cell
 * outputs or custom chart sources through the model. Never edit the origin. */
export function copyBoardItems(ops: WorkspaceOperations, input: unknown) {
  const args = copyBoardInput.parse(input);
  const { id, mutationId, sourceBoardId, slideId, baseRevision } = args;
  return ops.store.once(`board-copy:${id}`, mutationId, args, () => {
    const source = ops.board(sourceBoardId);
    const target = id === sourceBoardId ? source : ops.board(id);
    if (
      source.revision !== args.sourceRevision ||
      target.revision !== baseRevision
    )
      throw problem(
        409,
        "Документ изменился. Прочитайте обе ревизии заново.",
        "REVISION_CONFLICT",
      );
    if (
      target.document.slides
        ? !target.document.slides.some((slide) => slide.id === slideId)
        : slideId !== undefined
    )
      throw problem(
        400,
        "Проверьте слайд назначения.",
        "BOARD_SLIDE_NOT_FOUND",
      );
    const newIds = new Map(args.items.map((item) => [item.nodeId, item.newId]));
    const selected = selectedItems(
      byId(source.document.nodes),
      args.items.map((item) => item.nodeId),
    );
    const edges = selectedItems(
      byId(source.document.edges),
      args.edges?.map((item) => item.edgeId),
    );
    ops.store.work.check([
      ...selected.map((node) => ({
        kind: "board-node" as const,
        boardId: sourceBoardId,
        id: node.id,
      })),
      ...edges.map((edge) => ({
        kind: "board-edge" as const,
        boardId: sourceBoardId,
        id: edge.id,
      })),
    ]);
    const groupIds = new Map<string, string>();
    const nodes = selected.map((node, index) => {
      if (
        getBoardFrame(node.data)?.childIds.some((child) => !newIds.has(child))
      )
        throw problem(
          400,
          "Добавьте все дочерние блоки фрейма.",
          "INCOMPLETE_FRAME",
        );
      const { x, y, width, height } = args.items[index];
      const ownerId = node.data.linkedTableId;
      const independent = ownerId && (slideId || (id !== sourceBoardId && !newIds.has(ownerId)));
      const resolved = independent
        ? detachChart(resolveChart(node,source.document.nodes.find(n => n.id === ownerId)))
        : node;
      const copy = copyFrameNode(resolved, newIds, groupIds);
      delete copy.data.sourceOnly;
      const { data } = copy;
      if (
        (node.slideId !== undefined) !== (slideId !== undefined) &&
        data.kind === "result" &&
        data.view !== "custom" &&
        data.visualTableEnabled === false &&
        data.visualTable
      ) {
        // A legacy disabled sheet can still be active on a board. Resolve it
        // using the pinned schema, without reading any rows or editing the source.
        const result = ops.store.db.query(
          "SELECT id,columns FROM result_sets WHERE id=?1",
          [data.resultSetId],
        ).rows[0];
        const boardGrid = savedBoardSqlTable(data, result);
        if (boardGrid && slideId !== undefined) {
          data.visualTable = boardGrid;
          data.visualTableEnabled = true;
        } else if (boardGrid) {
          // Copy only the slide's visible snapshot. The dormant sheet on
          // the original slide must not silently override values on the board.
          delete data.visualTable;
        }
      }
      copy.slideId = slideId;
      copy.position = { x, y };
      if (width !== undefined) copy.width = width;
      if (height !== undefined) copy.height = height;
      return { type: "add_node", node: copy };
    });
    const links = edges.map((edge, index) => {
      const from = edge.source && newIds.get(edge.source);
      const to = edge.target && newIds.get(edge.target);
      if (!from || !to)
        throw problem(
          400,
          "Для связи нужны оба скопированных блока.",
          "INCOMPLETE_EDGE",
        );
      return {
        type: "add_edge",
        edge: {
          ...edge,
          id: args.edges![index].newId,
          slideId,
          source: from,
          target: to,
        },
      };
    });
    const saved = ops.patchBoard(id, {
      baseRevision,
      mutationId,
      operations: [...nodes, ...links],
    });
    const receipt = {
      id,
      revision: saved.revision,
      nodeIds: nodes.map(({ node }) => node.id),
      edgeIds: links.map(({ edge }) => edge.id),
    };
    return wireBytes(receipt) <= 8000
      ? receipt
      : {
          id,
          revision: saved.revision,
          nodeCount: nodes.length,
          edgeCount: links.length,
        };
  });
}

// Tool replies are JSON text within a JSON envelope. Leave room for that
// envelope, including the JSON-RPC id and content fields.
function pageBudget(input: unknown) {
  return input && typeof input === "object" && "limit" in input
    ? 47 * 1024
    : 8192;
}
const wireBytes = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(JSON.stringify(value)));
function truncated(text: string, length: number) {
  const prefix = text.slice(0, length);
  return /[\uD800-\uDBFF]$/u.test(prefix) ? prefix.slice(0, -1) : prefix;
}

export function readBoardItems(ops: WorkspaceOperations, input: unknown) {
  const args = itemsInput.parse(input);
  const budget = pageBudget(input);
  if (args.slideIds && ops.store.work.assertActor()?.worker)
    throw problem(
      403,
      "Объект вне назначенной области работы.",
      "AGENT_WORK_SCOPE",
    );
  if (!args.nodeIds?.length && !args.edgeIds?.length && !args.slideIds?.length)
    throw problem(
      400,
      "Укажите идентификаторы блоков, связей или слайдов",
      "BOARD_ITEMS_REQUIRED",
    );
  const board = pagedBoard(ops, args);
  const nodes = selectedItems(byId(board.document.nodes), args.nodeIds);
  const edges = selectedItems(byId(board.document.edges), args.edgeIds);
  const slides =
    args.slideIds &&
    selectedItems(byId(board.document.slides ?? []), args.slideIds);
  const fields = args.dataFields && new Set(args.dataFields);
  const json = JSON.stringify({
    nodes: fields
      ? nodes.map(({ id, data }) => ({
          id,
          data: Object.fromEntries(
            Object.entries(data).filter(([key]) => fields.has(key)),
          ),
        }))
      : nodes,
    edges,
    ...(slides && { slides }),
  });
  const offset = args.offset;
  if (
    offset > json.length ||
    (offset > 0 && /^[\uDC00-\uDFFF]/u.test(json.slice(offset, offset + 1)))
  )
    throw problem(400, "Неверное смещение фрагмента", "INVALID_BOARD_OFFSET");
  const makeReply = (end: number) => {
    const jsonChunk = truncated(json.slice(offset, end), end - offset);
    const next = offset + jsonChunk.length;
    return {
      id: board.id,
      revision: board.revision,
      offset,
      nextOffset: next < json.length ? next : null,
      totalLength: json.length,
      jsonChunk,
    };
  };

  // More code units never take fewer UTF-8 bytes, either before or after
  // JSON escaping. Binary search the largest safe prefix without splitting
  // an astral character across responses.
  let lo = offset;
  let hi = Math.min(json.length, offset + args.limit);
  while (lo < hi) {
    const end = Math.ceil((lo + hi) / 2);
    const reply = makeReply(end);
    if (
      Buffer.byteLength(reply.jsonChunk) <= args.limit &&
      wireBytes(reply) <= budget
    )
      lo = end;
    else hi = end - 1;
  }
  return makeReply(lo);
}

function axisRelation(
  start: number,
  end: number,
  referenceStart: number,
  referenceEnd: number,
  before: string,
  after: string,
) {
  if (end <= referenceStart)
    return { side: before, gap: referenceStart - end, overlap: 0 };
  if (start >= referenceEnd)
    return { side: after, gap: start - referenceEnd, overlap: 0 };
  return {
    side: "overlap",
    gap: 0,
    overlap: Math.min(end, referenceEnd) - Math.max(start, referenceStart),
  };
}

function relation(box: VisualBounds, nodeId: string, ref: VisualBounds) {
  const x = axisRelation(box.x, box.right, ref.x, ref.right, "left", "right");
  const y = axisRelation(
    box.y,
    box.bottom,
    ref.y,
    ref.bottom,
    "above",
    "below",
  );
  return {
    nodeId,
    x: x.side,
    y: y.side,
    gapX: x.gap,
    gapY: y.gap,
    overlapX: x.overlap,
    overlapY: y.overlap,
  };
}

function compactEdge(edge: BoardEdge, layer: number, included?: boolean) {
  return {
    type: "edge" as const,
    id: edge.id,
    slideId: edge.slideId,
    groupId: edge.groupId,
    layer,
    included,
    title: edge.label ? truncated(edge.label, 100) : undefined,
    labelPosition: edge.labelPosition,
    labelOffset: edge.labelOffset,
    // Free endpoints have exact coordinates. Attached endpoints identify a
    // handle, whose rendered coordinates are resolved by the browser.
    source: edge.sourcePoint
      ? { point: edge.sourcePoint, handle: edge.sourceHandle }
      : { nodeId: edge.source, handle: edge.sourceHandle ?? "right" },
    target: edge.targetPoint
      ? { point: edge.targetPoint, handle: edge.targetHandle }
      : { nodeId: edge.target, handle: edge.targetHandle ?? "left" },
    path: edge.appearance?.path ?? "smoothstep",
    bend: edge.bend,
    startArrow: edge.appearance?.startArrow ?? false,
    endArrow: edge.appearance?.endArrow ?? true,
  };
}

function spatialSelection(nodes: BoardNode[], selected: ReadonlySet<string>) {
  // A child can bring in a group whose peers are frames themselves. Both
  // helpers only add IDs, so the preview and the edit reach the same fixed set.
  let members = selected;
  for (;;) {
    const next = frameGestureIds(nodes, groupSelectionIds(nodes, members));
    if (next.size === members.size) return next;
    members = next;
  }
}

export function readBoardScene(ops: WorkspaceOperations, input: unknown) {
  const args = sceneInput.parse(input);
  const budget = pageBudget(input);
  const board = pagedBoard(ops, args);
  const document = board.document;
  const kind = boardKind(document);
  const { area } = args;
  if (area && (args.nodeIds || args.edgeIds || args.includeContents || (kind === "presentation" && !args.slideId)))
    throw problem(400, "Для area укажите один холст без фокуса на объектах. На презентации нужен slideId.", "INVALID_SCENE_AREA");
  const boardNodes = byId(document.nodes);
  const parents = new Map(
    document.nodes.flatMap((node) =>
      (getBoardFrame(node.data)?.childIds ?? []).map(
        (child) => [child, node.id] as const,
      ),
    ),
  );
  const boardEdges = byId(document.edges);
  const focus = selectedItems(boardNodes, args.nodeIds);
  const focusEdges = selectedItems(boardEdges, args.edgeIds);
  const slideId = args.slideId ?? focus[0]?.slideId ?? focusEdges[0]?.slideId;
  const slide = document.slides?.find((slide) => slide.id === slideId);
  const size = presentationSize(slide ?? document.slides?.[0]);
  if (
    (slideId !== undefined && !slide) ||
    [...focus, ...focusEdges].some((item) => item.slideId !== slideId)
  )
    throw problem(
      404,
      "Слайд или объект на слайде не найден",
      "BOARD_SLIDE_NOT_FOUND",
    );

  const layers = new Map<string, { layer: number; frameDepth?: number }>();
  for (const [depth, indices] of boardLayerStacks(document.nodes, slideId))
    indices.forEach((index, i) => layers.set(document.nodes[index].id, {
      layer: i + 1,
      frameDepth: depth < 0 ? undefined : depth,
    }));
  const nodes = document.nodes.filter((node) => node.slideId === slideId);
  const edges = document.edges.filter((edge) => edge.slideId === slideId);
  const edgeLayers = new Map(edges.map((edge, i) => [edge.id, i + 1]));
  const members = args.includeContents && focus.length
    ? spatialSelection(nodes, new Set(args.nodeIds))
    : undefined;
  const memberLinks = members && new Set(selectionEdges(nodes, edges, members));
  const edgeItem = (edge: BoardEdge) =>
    compactEdge(edge, edgeLayers.get(edge.id)!, memberLinks?.has(edge) || undefined);
  const bounds = new Map<string, VisualBounds>();
  const nodeBounds = (node: BoardNode) => {
    const value = bounds.get(node.id) ?? getNodeVisualBounds(node);
    bounds.set(node.id, value);
    return value;
  };
  const relations = (node: BoardNode) =>
    focus
      .filter((reference) => reference.id !== node.id)
      .map((reference) =>
        relation(nodeBounds(node), reference.id, nodeBounds(reference)),
      )
      .sort((a, b) => Math.hypot(a.gapX, a.gapY) - Math.hypot(b.gapX, b.gapY));

  function compactNode(node: BoardNode) {
    const frame = getBoardFrame(node.data);
    const shape = node.data.kind === "shape" ? node.data.shape : undefined;
    const box = nodeBounds(node);
    return {
      type: "node" as const,
      id: node.id,
      slideId: node.slideId,
      kind: node.data.kind,
      ...(node.data.kind === "result" || node.data.kind === "table"
        ? {
            view: node.data.view ?? "table",
            linkedTableId: node.data.linkedTableId,
            sourceOnly: node.data.sourceOnly,
            chartKind:
              node.data.view === "chart" ? node.data.chart?.kind : undefined,
          }
        : {}),
      parentId: parents.get(node.id),
      groupId: node.groupId,
      ...layers.get(node.id),
      included: members?.has(node.id) || undefined,
      layout: frame?.layout,
      memberCount: frame?.childIds.length,
      title: truncated(node.data.title, 100),
      shape: shape?.type,
      bounds: box,
      outsideSlide: (slide && (box.x < -1e-9 || box.y < -1e-9 ||
        box.right > size.width + 1e-9 || box.bottom > size.height + 1e-9)) || undefined,
      rotation: getNodeRotation(node),
      // Patterned strokes may end before the nominal path endpoint.
      line: getNodeLineEndpoints(node),
      relations: focus.length ? relations(node).slice(0, 4) : undefined,
      textPreview:
        args.includeTextPreview && node.data.text
          ? truncated(node.data.text, 120)
          : undefined,
    };
  }
  const toSlide = (item: NonNullable<typeof slide>) => ({
    type: "slide" as const,
    id: item.id,
    title: truncated(item.title, 100),
    ...presentationSize(item),
    lockAspectRatio: item.lockAspectRatio ?? false,
  });
  type SceneItem = ReturnType<
    typeof compactNode | typeof compactEdge | typeof toSlide
  >;
  let candidateItems: (() => SceneItem)[];
  if (area) {
    // Keep original layer numbers and pagination order. Touching a boundary
    // without covering the interior does not occupy space in the rectangle.
    const right = area.x + area.width, bottom = area.y + area.height;
    candidateItems = nodes.filter(node => {
      if (node.data.sourceOnly) return false;
      const box = nodeBounds(node);
      return box.x < right && box.right > area.x && box.y < bottom && box.bottom > area.y;
    }).map(node => () => compactNode(node));
  } else if (kind === "presentation" && !slide) {
    candidateItems = (document.slides ?? []).map((item) => () => toSlide(item));
  } else {
    if (focus.length || focusEdges.length) {
      const focusedIds = new Set(focus.map((node) => node.id));
      const contents = nodes.filter((node) => members?.has(node.id) && !focusedIds.has(node.id));
      for (const node of contents) focusedIds.add(node.id);
      const links = [
        ...byId([
          ...focusEdges,
          ...edges.filter(
            (edge) =>
              memberLinks?.has(edge) ||
              (edge.source !== undefined && focusedIds.has(edge.source)) ||
              (edge.target !== undefined && focusedIds.has(edge.target)),
          ),
        ]).values(),
      ];
      const linkedIds = new Set(
        links.flatMap((edge) => [edge.source, edge.target]),
      );
      const nearby = focus.length
        ? nodes
            .filter(
              (node) => !focusedIds.has(node.id) && !linkedIds.has(node.id),
            )
            .map((node) => {
              const closest = relations(node)[0];
              return { node, distance: Math.hypot(closest.gapX, closest.gapY) };
            })
            .sort((a, b) => a.distance - b.distance)
            .slice(0, 12)
            .map(({ node }) => node)
        : [];
      candidateItems = [
        ...focus.map((node) => () => compactNode(node)),
        ...contents.map((node) => () => compactNode(node)),
        ...links.map((edge) => () => edgeItem(edge)),
        ...nodes
          .filter((node) => linkedIds.has(node.id) && !focusedIds.has(node.id))
          .map((node) => () => compactNode(node)),
        ...nearby.map((node) => () => compactNode(node)),
      ];
    } else {
      candidateItems = [
        ...nodes.map((node) => () => compactNode(node)),
        ...edges.map((edge) => () => edgeItem(edge)),
      ];
    }
  }
  const totalItems = candidateItems.length;
  if (args.offset > totalItems)
    throw problem(400, "Неверное смещение страницы", "INVALID_BOARD_OFFSET");
  const items: SceneItem[] = [];
  let nextOffset: number | null = null;
  const result = {
    id: board.id,
    revision: board.revision,
    kind,
    name: truncated(board.name, 100),
    remainingNodes: BOARD_NODE_LIMIT - document.nodes.length,
    ...(area && { area, edgesNotChecked: edges.length }),
    slideId,
    ...(slide && {
      design: {
        ...size,
        lockAspectRatio: slide.lockAspectRatio ?? false,
        skipped: slide.skipped ?? false,
        hasSpeakerNotes: Boolean(slide.speakerNotes),
        background: slide.background,
        backgroundGradient: slide.backgroundGradient,
        grid: slide.grid ?? DEFAULT_PRESENTATION_GRID,
      },
    }),
    frame:
      kind === "presentation" && (slide || document.slides?.every(item => {
        const other = presentationSize(item);
        return other.width === size.width && other.height === size.height;
      }))
        ? { x: 0, y: 0, right: size.width, bottom: size.height }
        : undefined,
    offset: args.offset,
    totalItems,
    items,
  };
  for (const buildItem of candidateItems.slice(args.offset, args.offset + args.limit)) {
    const cursor = args.offset + items.length;
    items.push(buildItem());
    nextOffset = cursor + 1 === totalItems ? null : cursor + 1;
    if (wireBytes({ ...result, nextOffset }) > budget) {
      if (items.length === 1)
        throw problem(
          413,
          "Сузьте выбор объектов или явно задайте limit для подробной страницы.",
          "BOARD_SCENE_ITEM_TOO_LARGE",
        );
      items.pop();
      nextOffset = cursor;
      break;
    }
  }
  return { ...result, nextOffset };
}

function preservesPaintedOrder(
  original: BoardNode[],
  distributed: BoardNode[],
  axis: Axis,
) {
  const order = original
    .map((node) => ({ id: node.id, start: getNodeVisualBounds(node)[axis] }))
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  const starts = new Map(
    distributed.map((node) => [node.id, getNodeVisualBounds(node)[axis]]),
  );
  return order.every(
    ({ id }, index) =>
      index === 0 || starts.get(id)! + 1e-9 >= starts.get(order[index - 1].id)!,
  );
}

function checkShapeResize(
  node: BoardNode,
  { width, height }: { width?: number; height?: number },
) {
  if (node.data.kind !== "shape") return;
  const shape = resolveShape(node.data.shape);
  if (shape.type === "line") return;
  if (
    (width !== undefined && width < 40) ||
    (height !== undefined && height < 40) ||
    (width ?? node.width ?? 480) <= shape.strokeWidth ||
    (height ?? node.height ?? 300) <= shape.strokeWidth
  )
    throw problem(
      400,
      "Укажите для изменяемой стороны не менее 40, а для каждой стороны — больше толщины контура",
      "BOARD_SHAPE_TOO_SMALL",
    );
}

function sameCanvas(items: (BoardNode | BoardEdge)[]) {
  const slideId = items[0].slideId;
  if (items.some((item) => item.slideId !== slideId))
    throw problem(
      400,
      "Пространственная операция ограничена одним слайдом",
      "BOARD_SLIDE_MISMATCH",
    );
  return slideId;
}

function spatialStep(
  document: BoardDocument,
  op: z.infer<typeof spatialOperation>,
  affected: Set<string>,
  affectedEdges: Set<string>,
): BoardDocument {
  const { nodes, edges } = document;
  if (op.type === "edge_layer") {
    const [edge] = selectedItems(byId(edges), [op.edgeId]);
    affectedEdges.add(edge.id);
    return { ...document, edges: moveEdgeLayer(edges, edge.slideId, edge.id, op.direction) };
  }
  const requested = "nodeIds" in op ? op.nodeIds : [op.id];
  const index = byId(nodes);
  const selected = selectedItems(index, requested);
  const anchor =
    op.type === "align" && op.anchorId !== undefined
      ? selectedItems(index, [op.anchorId])[0]
      : undefined;
  const slideId = sameCanvas(anchor ? [...selected, anchor] : selected);
  const canvas = nodes.filter((node) => node.slideId === slideId);
  const selectedIds = new Set(requested);
  for (const id of requested) affected.add(id);
  if (anchor) affected.add(anchor.id);

  if (op.type === "group" || op.type === "ungroup") {
    const loose = op.type === "group" ? selectedItems(byId(edges), op.edgeIds) : [];
    sameCanvas([...selected, ...loose]);
    const members = groupSelectionIds(canvas, selectedIds);
    const old = new Set(selected.flatMap((node) => (node.groupId ? [node.groupId] : [])));
    if (
      selected.some((node) => node.data.sourceOnly) ||
      loose.some(
        (edge) =>
          (!edge.sourcePoint && !edge.targetPoint) ||
          (edge.source && !members.has(edge.source)) ||
          (edge.target && !members.has(edge.target)) ||
          (edge.groupId && !old.has(edge.groupId)),
      )
    )
      throw problem(
        400,
        "Выберите видимые блоки и свободные стрелки этой группы",
        "BOARD_GROUP_SELECTION",
      );
    const sameGroup = old.size === 1 && selected.every((node) => node.groupId);
    const groupId = op.type === "ungroup" ? undefined : sameGroup ? selected[0].groupId : randomUUID();
    return {
      ...document,
      nodes: assignGroup(nodes, members, groupId),
      edges: edges.map((edge) => {
        if (
          edge.slideId !== slideId ||
          !(loose.includes(edge) || (edge.groupId && old.has(edge.groupId)))
        )
          return edge;
        const next = { ...edge };
        if (groupId) next.groupId = groupId;
        else delete next.groupId;
        return next;
      }),
    };
  }
  if (op.type === "layer")
    return { ...document, nodes: moveBoardLayers(nodes, slideId, selectedIds, op.direction) };

  // Layout helpers recalculate every frame they receive. Other slides may
  // retain older layout values and their nodes can be interleaved with ours.
  const local = { ...document, nodes: canvas };
  const restore = (result: BoardDocument): BoardDocument => {
    if (canvas.length === nodes.length) return result;
    const updated = byId(result.nodes);
    return { ...result, nodes: nodes.map((node) => updated.get(node.id) ?? node) };
  };
  const expand = op.type === "scale" || ("withContents" in op && op.withContents);
  const members = expand ? spatialSelection(canvas, selectedIds) : selectedIds;
  for (const id of members) affected.add(id);
  if (op.type === "scale") return restore(resizeGroup(local, members, op.anchor, op.factor));

  let transformed: BoardNode[];
  switch (op.type) {
    case "align":
      if (anchor ? selected.every((node) => node.id === anchor.id) : selected.length < 2)
        throw problem(400, "Для выравнивания нужны разные объекты", "BOARD_ALIGNMENT_SELECTION");
      transformed = alignBoardNodes(selected, selectedIds, op.action, anchor);
      break;
    case "distribute":
      transformed = alignBoardNodes(
        selected,
        selectedIds,
        op.axis === "x" ? "distribute-x" : "distribute-y",
      );
      if (!preservesPaintedOrder(selected, transformed, op.axis))
        throw problem(
          400,
          "Недостаточно места для равных промежутков без изменения порядка блоков",
          "BOARD_DISTRIBUTION_SPAN",
        );
      break;
    case "snap_to_grid": {
      const slide = document.slides?.find((item) => item.id === selected[0].slideId);
      if (!slide) throw problem(400, "Для привязки к сетке выберите блоки слайда");
      // An explicit snap_to_grid operation also works on a hidden grid.
      const delta = presentationInsertionOffset(
        unionBounds(selected.map(getNodeVisualBounds)),
        slide.grid ?? DEFAULT_PRESENTATION_GRID,
        true,
        slide,
      );
      transformed = selected.map((node) => translateBoardNode(node, delta.x, delta.y));
      break;
    }
    case "move":
    case "place": {
      let dx: number, dy: number;
      if (op.type === "move") {
        ({ dx, dy } = op);
      } else {
        const target = placeBoardNode(selected[0], op.x, op.y);
        dx = target.position.x - selected[0].position.x;
        dy = target.position.y - selected[0].position.y;
      }
      transformed = [...members].map((id) => translateBoardNode(index.get(id)!, dx, dy));
      break;
    }
    case "resize":
      if (op.width === undefined && op.height === undefined)
        throw problem(400, "Укажите ширину или высоту", "BOARD_RESIZE_DIMENSIONS");
      checkShapeResize(selected[0], op);
      transformed = [resizeBoardNode(selected[0], op, op.anchor)];
      if (op.withContents) {
        if (getBoardFrame(selected[0].data)?.layout !== "free")
          throw problem(
            400,
            "Для масштабирования содержимого нужен свободный фрейм",
            "BOARD_FREE_FRAME_REQUIRED",
          );
        return restore(resizeFrameContents(local, transformed[0], members));
      }
      break;
  }
  const changes = byId(transformed);
  const resolved = reconcileFrameNodes(
    canvas,
    canvas.map((node) => changes.get(node.id) ?? node),
  );
  // An external row/column layout can pin a group member. Never let the
  // layer order decide whether a loose endpoint follows the rest of the group.
  if (expand) {
    for (const node of resolved) {
      const target = changes.get(node.id);
      if (!node.groupId || !target) continue;
      if (Math.abs(node.position.x - target.position.x) > 1e-9 ||
          Math.abs(node.position.y - target.position.y) > 1e-9)
        throw problem(
          400,
          "Автораскладка удерживает часть группы. Переместите её вместе с родительским фреймом.",
          "BOARD_GROUP_LAYOUT",
        );
    }
  }
  return restore({
    ...document,
    nodes: resolved,
    edges: expand ? moveGroupEdges(canvas, resolved, edges, affectedEdges, slideId) : edges,
  });
}

export function applyBoardSpatial(ops: WorkspaceOperations, input: unknown) {
  const args = spatialInput.parse(input);
  const receipt = ops.updateBoardGeometry(args, (current) => {
    const affected = new Set<string>();
    const affectedEdges = new Set<string>();
    let document = current.document;
    for (const op of args.operations) {
      const next = spatialStep(document, op, affected, affectedEdges);
      // Include both sides of any layer swap, auto-layout and implicit group edits.
      next.nodes.forEach((node, i) => {
        if (node === document.nodes[i]) return;
        affected.add(node.id);
        if (
          Math.abs(node.position.x) > 1_000_000 ||
          Math.abs(node.position.y) > 1_000_000 ||
          (node.width ?? 0) > 10_000 ||
          (node.height ?? 0) > 10_000
        )
          throw problem(
            400,
            "Координаты выходят за пределы доски",
            "BOARD_COORDINATES_OUT_OF_RANGE",
          );
      });
      next.edges.forEach((edge, i) => {
        if (edge !== document.edges[i]) affectedEdges.add(edge.id);
      });
      if (affected.size > maxSpatialNodes || affectedEdges.size > maxSpatialNodes)
        throw problem(400, "Слишком много объектов в одной операции доски", "TOO_MANY_BOARD_ITEMS");
      document = next;
    }
    ops.store.work.check([
      ...[...affected].map((id) => ({
        kind: "board-node" as const,
        boardId: current.id,
        id,
      })),
      ...[...affectedEdges].map((id) => ({ kind: "board-edge" as const, boardId: current.id, id })),
    ]);
    return document;
  });
  if (wireBytes(receipt) <= 8000) return receipt;
  const compact = {
    id: receipt.id,
    revision: receipt.revision,
    changed: [...receipt.changed],
    changedNodeCount: receipt.changed.length,
    changedEdgeCount: "changedEdgeIds" in receipt ? (receipt.changedEdgeIds?.length ?? 0) : 0,
    truncated: true,
  };
  while (compact.changed.length && wireBytes(compact) > 8000) compact.changed.pop();
  return compact;
}
