import { z } from "zod";
import { formatAgentObjectLink } from "../../shared/agent-object-link.js";
import { getNodeVisualBounds } from "../../shared/board-geometry.js";
import {
  boardDocumentSchema,
  chartSpecSchema,
} from "../../shared/board-schema.js";
import { isChartSource, resolveChart } from "../../shared/linked-charts.js";
import {
  boardKind,
  presentationSize,
} from "../../shared/presentation.js";
import type { Board, BoardNode } from "../../shared/types.js";
import { checkChartData, previewTableData } from "../board-table-preview.js";
import { problem } from "../project-store.js";
import type { WorkspaceOperations } from "../workspace-operations.js";
import type { AgentToolServices } from "./manager.js";
import { toolInputSchema } from "./tool-schema.js";

type Reader = Pick<AgentToolServices, "result" | "rows">;
const node = boardDocumentSchema.shape.nodes.element.shape;
const revision = z.int().nonnegative();
const maxCharts = 8;
const inspectInput = z.strictObject({
  id: z.uuid(),
  revision: revision.optional(),
  sourceId: node.id.optional(),
  chartIds: z.array(node.id).min(1).max(maxCharts).optional(),
  columnOffset: z.int().nonnegative().optional(),
});
const newChart = z.strictObject({
  id: node.id,
  title: node.data.options[0].shape.title,
  ...node.position.shape,
  width: node.width.unwrap(),
  height: node.height.unwrap(),
  chart: chartSpecSchema.strict(),
});
const createInput = z.strictObject({
  id: z.uuid(),
  baseRevision: revision,
  mutationId: z.uuid(),
  sourceId: node.id,
  charts: z.array(newChart).min(1).max(maxCharts),
});

// Keep discovery small. The full schema is available via chart_guide.
const chartFields = chartSpecSchema
  .pick({
    kind: true,
    x: true,
    y: true,
    series: true,
    legend: true,
    showLabels: true,
    labelColumn: true,
    ganttProgress: true,
    legendPriority: true,
    animate: true,
    stacked: true,
    stackMode: true,
    orientation: true,
    numberFormat: true,
  })
  .loose()
  .describe(
    "Native ChartSpec. Use column IDs. Mixed marks or two Y scales need kind:'composed'. metricNames maps Y IDs to chart-only labels. For analysis.metricAggregates, analysis.metricSources and analysis.formulas see chart_guide linked. Full schema in chart_guide.",
  );
export const inspectChartsSchema = toolInputSchema(inspectInput);
export const createChartsSchema = toolInputSchema(
  createInput.extend({
    charts: z
      .array(newChart.extend({ chart: chartFields }))
      .min(1)
      .max(maxCharts),
  }),
);

function card(item: BoardNode) {
  const { x, y, right, bottom } = getNodeVisualBounds(item);
  return {
    id: item.id,
    title: item.data.title,
    x,
    y,
    width: right - x,
    height: bottom - y,
    ...(item.slideId && { slideId: item.slideId }),
  };
}

function requireSource(board: Board, id: string) {
  const item = board.document.nodes.find((n) => n.id === id);
  if (!item || !isChartSource(item))
    throw problem(
      422,
      "Укажите исходную таблицу на этой доске.",
      "BOARD_TABLE_REQUIRED",
    );
  return item;
}

function layout(board: Board, target: BoardNode) {
  const bounds = getNodeVisualBounds(target);
  const size = presentationSize(board.document.slides?.find(slide => slide.id === target.slideId));
  const overlaps: string[] = [];
  for (const other of board.document.nodes) {
    if (
      other.id === target.id ||
      other.slideId !== target.slideId ||
      other.data.sourceOnly ||
      other.data.kind === "frame"
    )
      continue;
    const b = getNodeVisualBounds(other);
    if (
      bounds.x < b.right &&
      bounds.right > b.x &&
      bounds.y < b.bottom &&
      bounds.bottom > b.y
    )
      overlaps.push(other.id);
  }
  return {
    overlaps: overlaps.slice(0, 8),
    ...(overlaps.length > 8 && { overlapCount: overlaps.length }),
    ...(target.slideId && {
      outsideSlide:
        bounds.x < 0 ||
        bounds.y < 0 ||
        bounds.right > size.width ||
        bounds.bottom > size.height,
    }),
  };
}

type DataCheck = Awaited<ReturnType<typeof checkChartData>>;
function report(board: Board, item: BoardNode, data: DataCheck, index: number) {
  const { rows, checkedRows, partial, checks } = data;
  const spec = item.data.chart!;
  // Avoid copying thousands of optional per-series overrides into a receipt.
  const fields =
    Buffer.byteLength(JSON.stringify(spec)) > 1600
      ? { chart: chartFields.strip().parse(spec), settingsOmitted: true }
      : { chart: spec };
  return {
    ...card(item),
    sourceId: item.data.linkedTableId ?? item.id,
    ...fields,
    rows,
    checkedRows,
    partial,
    ...checks[index],
    ...layout(board, item),
  };
}

function header(board: Board) {
  const kind = boardKind(board.document);
  const url = formatAgentObjectLink({ kind, id: board.id });
  const label = kind === "board" ? "Открыть доску" : "Открыть презентацию";
  return {
    id: board.id,
    revision: board.revision,
    markdown: `[${label}](${url})`,
    rendering: "not_checked",
  };
}

async function validate(
  services: Reader,
  board: Board,
  source: BoardNode,
  charts: BoardNode[],
) {
  const first = charts[0];
  return checkChartData(
    services,
    resolveChart(first, source).data,
    {
      id: board.id,
      nodeId: first.id,
      revision: board.revision,
      slide: !!first.slideId,
    },
    charts.map((c) => c.data.chart!),
  );
}

export async function inspectBoardCharts(
  ops: WorkspaceOperations,
  services: Reader,
  input: unknown,
) {
  const { id, revision, sourceId, chartIds, columnOffset } =
    inspectInput.parse(input);
  if (columnOffset && revision === undefined)
    throw problem(
      400,
      "Для следующей страницы укажите ревизию.",
      "BOARD_REVISION_REQUIRED",
    );
  const board =
    revision === undefined ? ops.board(id) : ops.boardAtRevision(id, revision);
  const nodes = board.document.nodes;
  if (chartIds) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const groups = new Map<string, BoardNode[]>();
    for (const key of new Set(chartIds)) {
      const item = byId.get(key);
      if (item?.data.view !== "chart" || !item.data.chart)
        throw problem(
          422,
          "Укажите ID встроенного графика.",
          "BOARD_CHART_REQUIRED",
        );
      const owner = requireSource(board, item.data.linkedTableId ?? item.id);
      if (sourceId !== undefined && owner.id !== sourceId)
        throw problem(
          422,
          "График использует другую таблицу.",
          "CHART_SOURCE_MISMATCH",
        );
      // Local filters or reshaping require their own projection.
      const group =
        item.data.linkedView || !item.data.linkedTableId
          ? "local:" + key
          : "linked:" + owner.id;
      const batch = groups.get(group) ?? [];
      batch.push(item);
      groups.set(group, batch);
    }
    const reports = new Map<string, ReturnType<typeof report>>();
    for (const items of groups.values()) {
      const owner = requireSource(
        board,
        items[0].data.linkedTableId ?? items[0].id,
      );
      const data = await validate(services, board, owner, items);
      items.forEach((item, index) =>
        reports.set(item.id, report(board, item, data, index)),
      );
    }
    return {
      ...header(board),
      charts: chartIds.map((key) => reports.get(key)),
    };
  }

  const sources =
    sourceId !== undefined
      ? [requireSource(board, sourceId)]
      : nodes.filter(
          (n) =>
            isChartSource(n) &&
            !n.data.sourceOnly &&
            (n.data.view ?? "table") === "table",
        );
  if (sources.length !== 1)
    return {
      ...header(board),
      candidates: sources.slice(0, 8).map(card),
      total: sources.length,
      hint: "Choose the intended sourceId. For more candidates use read_board_scene.",
    };
  const source = sources[0];
  // Preview what a linked chart sees, including columns hidden only on the table.
  const linked = resolveChart(
    {
      ...source,
      data: {
        kind: "table",
        title: "",
        linkedTableId: source.id,
        view: "chart",
      },
    },
    source,
  );
  const page = await previewTableData(services, linked.data, {
    id,
    nodeId: source.id,
    revision: board.revision,
    slide: !!source.slideId,
    format: "rows",
    offset: 0,
    limit: 12,
    columnOffset: columnOffset ?? 0,
    columnLimit: 16,
  });
  if (!("rows" in page))
    throw problem(422, "Не удалось проверить источник графика.");
  const { result, offset, ...preview } = page;
  return {
    ...header(board),
    source: card(source),
    preview: {
      ...preview, columns: result.columns, partial: result.partial,
      ...(result.resultSetId && { resultSetId: result.resultSetId }),
    },
    otherBlocks: nodes.filter(
      (n) => n !== source && !n.data.sourceOnly && n.slideId === source.slideId,
    ).length,
  };
}

export async function createLinkedCharts(
  ops: WorkspaceOperations,
  services: Reader,
  input: unknown,
) {
  const args = createInput.parse(input);
  const { id, baseRevision, sourceId, mutationId, charts } = args;
  const scope = "board-charts:" + id;
  const conflict = (): never => {
    throw problem(
      409,
      "Доска изменилась. Прочитайте её заново.",
      "REVISION_CONFLICT",
    );
  };
  const board = ops.board(id);
  // Replays must return the original checks even after a later edit or refresh.
  if (board.revision !== baseRevision)
    return ops.store.once(scope, mutationId, args, conflict);
  if (boardKind(board.document) !== "board")
    throw problem(
      422,
      "Связанные графики доступны только на досках.",
      "BOARD_REQUIRED",
    );
  const source = requireSource(board, sourceId);
  // A fresh chart would silently ignore those overrides. Older charts can
  // retain dormant styles after a kind change, so keep reads unrestricted.
  for (const [i, { chart }] of charts.entries()) {
    if (chart.kind === "composed") continue;
    if (chart.y.some(id =>
      (chart.metricStyles && Object.hasOwn(chart.metricStyles, id) && chart.metricStyles[id] !== chart.kind) ||
      chart.metricAxes?.[id] === "right"
    )) {
      throw problem(422, `charts[${i}]: Mixed marks or a right axis require kind:'composed'. See chart_guide linked.`, "INVALID_CHART_DATA");
    }
  }
  const additions: BoardNode[] = charts.map(
    ({ id, title, x, y, width, height, chart }) => ({
      id,
      type: "artifact",
      position: { x, y },
      width,
      height,
      data: {
        kind: "table",
        title,
        linkedTableId: sourceId,
        view: "chart",
        chart,
      },
    }),
  );
  // Do not hold a write transaction across a snapshot read or formula evaluation.
  const data = await validate(services, board, source, additions);
  for (const [i, check] of data.checks.entries())
    if (check.warnings.length)
      throw problem(
        422,
        `charts[${i}]: ${check.warnings.join(" ")}`,
        "INVALID_CHART_DATA",
      );
  return ops.store.once(scope, mutationId, args, () => {
    if (ops.board(id).revision !== baseRevision) conflict();
    const saved = ops.patchBoard(id, {
      baseRevision,
      mutationId,
      operations: additions.map((node) => ({ type: "add_node", node })),
    });
    const byId = new Map(saved.document.nodes.map((n) => [n.id, n]));
    return {
      ...header(saved),
      source: card(requireSource(saved, sourceId)),
      charts: additions.map((item, i) =>
        report(saved, byId.get(item.id)!, data, i),
      ),
    };
  });
}
