import type { FastifyInstance, FastifyRequest } from "fastify";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Cell, ResultSet } from "../shared/types.js";
import type { TableViewData } from "../shared/tableTypes.js";
import {
  CHART_POINT_LIMIT,
  isCalendarHeatmap,
} from "../shared/chart-appearance.js";
import { calendarDayReader } from "../shared/chart-calendar.js";
import { ganttInterval } from "../shared/chart-gantt.js";
import {
  chartFormula,
  chartMetricColumns,
  hasChartAggregation,
  metricAggregate,
  metricSource,
} from "../shared/chart-aggregates.js";
import { compileChartExpression } from "../shared/chart-expression.js";
import { jsonValuesEqual } from "../shared/json-values.js";
import { chartSpecSchema } from "../shared/board-schema.js";
import { tableSpecSchema } from "../shared/table-schema.js";
import { visualTableSpecSchema } from "../shared/visual-table.js";
import {
  visualTableResultColumns,
  evaluatedVisualTableLayout,
} from "../shared/board-table-layout.js";
import { chartAggregate, prepareTableData } from "../shared/tableModel.js";
import { problem } from "./project-store.js";
import { checkTableSourceMetadata } from "./custom-chart-data.js";
import { tableRequestSignal, withTableSlot } from "./table-scheduler.js";
import { createTableResponseCache } from "./table-response-cache.js";

const querySchema = chartSpecSchema.pick({
  kind: true,
  heatmapLayout: true,
  x: true,
  y: true,
  series: true,
  labelColumn: true,
  ganttProgress: true,
  countRows: true,
  analysis: true,
});
const requestSchema = z.strictObject({
  resultSetId: z.uuid().optional(),
  visualTable: visualTableSpecSchema.optional(),
  table: tableSpecSchema.optional(),
  visibleColumns: z.array(z.string().max(200)).max(2000).optional(),
  query: querySchema,
});
type Input = z.infer<typeof requestSchema>;
type Source = Omit<Input, "query">;
const limitMessage =
  "Более 5 000 точек. Выберите группировку, сузьте фильтр или используйте гистограмму.";

/** Apply local selection only after the common table filters, formulas and pivot.
 * Keep schema for the editor but send only the plotted columns. */
export function projectChart(data: TableViewData, query: Input["query"]) {
  const { columns: source, sourceRowCount } = data;
  const columns = chartMetricColumns(query, source);
  const { x, y, series, labelColumn, analysis } = query;
  const index = (id?: string) => columns.findIndex((c) => c.id === id);
  const sourceIndex = (id?: string) => source.findIndex((c) => c.id === id);
  const xIndex = sourceIndex(x),
    seriesIndex = sourceIndex(series);
  const histogram = query.kind === "histogram";
  const gantt = query.kind === "gantt";
  const groupable = !histogram && !gantt && query.kind !== "scatter";
  const count = !!query.countRows && groupable;
  const aggregate = hasChartAggregation(query);
  const calendarDay =
    (count || aggregate) && isCalendarHeatmap(query)
      ? calendarDayReader()
      : undefined;
  const yIndexes = count || histogram ? [] : y.map(index);
  const metrics = [...new Set(yIndexes)];
  const progressIndex = gantt ? sourceIndex(query.ganttProgress) : -1;
  const indexes = [
    ...new Set([xIndex, seriesIndex, ...metrics, progressIndex].filter((i) => i >= 0)),
  ];
  // An axis, series or metric used as the label keeps its plotted value.
  // An additional label travels with the row but never becomes a group key.
  const labelIndex = index(labelColumn);
  const labelSlot = labelIndex >= 0 && !indexes.includes(labelIndex) ? indexes.length : -1;
  if (labelSlot >= 0) indexes.push(labelIndex);
  const result = {
    columns,
    sourceRowCount,
    indexes,
    summaries: {},
    ranges: {},
  };
  const empty = (message?: string) => ({
    ...result,
    rows: [],
    filteredRowCount: 0,
    message,
  });
  if (labelColumn && labelIndex === -1)
    return empty("Столбец подписей отсутствует в источнике. Выберите другой столбец.");
  if (gantt && (y.length !== 2 || metrics.includes(-1)))
    return empty("Для диаграммы Ганта выберите начало и конец интервала.");
  if (gantt && query.ganttProgress && progressIndex < 0)
    return empty("Столбец прогресса отсутствует в источнике. Выберите другой столбец.");
  if (xIndex === -1 || (series && seriesIndex === -1) || metrics.includes(-1))
    return empty(
      "Поля графика отсутствуют в источнике. Замените их в настройках.",
    );
  const filter = analysis?.filter;
  const filterIndex = sourceIndex(filter?.column);
  if (filter && filterIndex < 0)
    return empty("Поле фильтра отсутствует в источнике. Выберите другое поле.");
  const month = analysis?.month && groupable;
  if (aggregate && (metrics.includes(xIndex) || metrics.includes(seriesIndex)))
    return empty(
      "Для агрегации выберите метрику, отличную от полей группировки.",
    );
  // Compile against the unmodified source once, before grouping. In particular,
  // count(column) in a formula still sees the original values and nulls.
  const calculations = new Map<number, (rows: Cell[][]) => Cell>();
  if (aggregate) {
    for (const metric of metrics) {
      const id = columns[metric].id;
      const slot = indexes.indexOf(metric);
      const formula = chartFormula(query, id);
      if (formula) {
        if (metric < source.length)
          return empty("Идентификатор формулы совпадает с полем источника.");
        try {
          calculations.set(slot, compileChartExpression(formula.expression, source));
        } catch (error) {
          if (error instanceof Error) return empty(`«${formula.name}»: ${error.message}`);
          throw error;
        }
      } else {
        const method = metricAggregate(query, id)!;
        const input = metricSource(query, id);
        if (input !== id && metric < source.length)
          return empty("Идентификатор метрики совпадает с полем источника.");
        const column = sourceIndex(input);
        if (column < 0) return empty("В таблице нет выбранного столбца метрики.");
        if (column === xIndex || column === seriesIndex)
          return empty("Для агрегации выберите метрику, отличную от полей группировки.");
        calculations.set(slot, rows => chartAggregate(rows, column, method));
      }
    }
  }
  const groups = new Map<
    string,
    { values: Cell[]; rows: Cell[][]; size: number }
  >();
  const rows: Cell[][] = [];
  let filteredRowCount = 0;
  const marksPerRow = gantt ? 1 : Math.max(1, metrics.length);
  const tooMany = (n: number) =>
    !histogram && n * marksPerRow > CHART_POINT_LIMIT;
  for (const row of data.rows) {
    if (filter && String(row[filterIndex] ?? "") !== filter.value) continue;
    filteredRowCount++;
    // Gantt uses two endpoints for one mark. A missing endpoint omits the
    // whole task, just as in the client rendering of a local snapshot.
    if (gantt) {
      try {
        if (!ganttInterval(row[yIndexes[0]], row[yIndexes[1]], row[progressIndex])) continue;
      } catch (error) {
        if (error instanceof Error) return empty(error.message);
        throw error;
      }
    }
    const values = indexes.map((i) => row[i] ?? null);
    if (month && values[0] !== null) {
      const match = /^(\d{4}-(?:0[1-9]|1[0-2]))(?:-|$)/.exec(String(values[0]));
      if (!match)
        return empty(
          "Для группировки по месяцам нужна дата в формате ГГГГ-ММ-ДД.",
        );
      values[0] = match[1] + "-01";
    }
    // Group timestamps by UTC day before aggregating and applying the point limit.
    if (calendarDay) {
      try {
        values[0] = calendarDay(values[0]);
      } catch (error) {
        if (error instanceof Error) return empty(error.message);
        throw error;
      }
    }
    if (!count && !aggregate) {
      rows.push(values);
      if (tooMany(rows.length))
        return empty(gantt ? "Более 5 000 интервалов. Сузьте выборку с помощью фильтра." : limitMessage);
      continue;
    }
    const key = JSON.stringify([values[0], row[seriesIndex] ?? null]);
    let group = groups.get(key);
    if (!group) {
      group = { values, rows: [], size: 0 };
      groups.set(key, group);
      if (tooMany(groups.size)) return empty(limitMessage);
    } else if (labelSlot >= 0 && !jsonValuesEqual(group.values[labelSlot], values[labelSlot])) {
      group.values[labelSlot] = null;
    }
    group.size++;
    if (aggregate) group.rows.push(row);
  }
  const groupCounts = count ? ([] as number[]) : undefined;
  for (const group of groups.values()) {
    for (const [slot, calculate] of calculations) {
      try {
        group.values[slot] = calculate(group.rows);
      } catch (error) {
        if (error instanceof Error && indexes[slot] >= source.length)
          return empty(`«${columns[indexes[slot]].name}»: ${error.message}`);
        throw error;
      }
    }
    rows.push(group.values);
    groupCounts?.push(group.size);
  }
  return { ...result, rows, filteredRowCount, groupCounts };
}

export function registerChartDataRoutes(
  app: FastifyInstance,
  need: (req: FastifyRequest) => void,
  getResult: (id: string) => Promise<ResultSet>,
  read: (id: string, offset: number, limit: number) => Promise<Cell[][]>,
) {
  const responses = createTableResponseCache(4 * 1024 ** 2);
  type Job = {
    promise: Promise<TableViewData>;
    controller: AbortController;
    users: number;
  };
  const jobs = new Map<string, Job>();
  // At most one small decoded family survives a wave of chart requests.
  let recent: { key: string; data: TableViewData } | undefined;
  let timer: NodeJS.Timeout | undefined;
  app.addHook("onClose", async () => {
    clearTimeout(timer);
    recent = undefined;
    responses.clear();
    for (const job of jobs.values()) job.controller.abort();
  });
  async function prepare(input: Source, signal: AbortSignal) {
    return withTableSlot(signal, async (slot) => {
      const { visualTable: grid, table, visibleColumns } = input;
      const result = input.resultSetId
        ? await getResult(input.resultSetId)
        : undefined;
      if (result)
        checkTableSourceMetadata(
          result.rowCount,
          result.columns.length,
          result.byteCount,
        );
      const source = result
        ? { result, rows: await read(result.id, 0, result.rowCount) }
        : undefined;
      if (source && source.rows.length !== source.result.rowCount)
        throw problem(422, "Снимок неполный. Обновите таблицу.");
      signal.throwIfAborted();
      const columns = grid
        ? visualTableResultColumns(grid, result?.columns)
        : result!.columns;
      const layout = grid
        ? evaluatedVisualTableLayout(
            grid,
            table,
            result?.columns,
            visibleColumns,
          )
        : table;
      const rows = grid
        ? (
            await (
              await import("./visual-table.js")
            ).evaluateVisualTableSnapshot({
              table: grid,
              source,
              signal,
              slot,
            })
          ).rows
        : source!.rows;
      signal.throwIfAborted();
      return prepareTableData(columns, rows, layout, visibleColumns, false);
    });
  }
  async function load(input: Input, signal: AbortSignal, version?: string) {
    const { query, ...source } = input;
    const key = createHash("sha256")
      .update(JSON.stringify([source, version]))
      .digest("hex");
    if (recent?.key === key) return projectChart(recent.data, query);
    let job = jobs.get(key);
    if (!job) {
      const controller = new AbortController();
      const promise = prepare(source, controller.signal).then((data) => {
        if (
          !controller.signal.aborted &&
          data.rows.length * data.columns.length <= 250000 &&
          Buffer.byteLength(JSON.stringify(data)) <= 4 * 1024 ** 2
        ) {
          recent = { key, data };
          clearTimeout(timer);
          timer = setTimeout(() => {
            recent = undefined;
          }, 2500);
          timer.unref();
        }
        return data;
      });
      job = { promise, controller, users: 0 };
      jobs.set(key, job);
    }
    const active = job;
    active.users++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (--active.users === 0) {
        jobs.delete(key);
        active.controller.abort();
      }
    };
    signal.addEventListener("abort", release, { once: true });
    try {
      const data = await active.promise;
      signal.throwIfAborted();
      return projectChart(data, query);
    } finally {
      signal.removeEventListener("abort", release);
      release();
    }
  }
  app.post("/api/chart-data", async (req, reply) => {
    need(req);
    const requestSignal = tableRequestSignal(reply);
    const input = requestSchema.parse(req.body);
    if (
      (!input.resultSetId && !input.visualTable) ||
      (input.visualTable &&
        input.visualTable.sourceResultSetId !== input.resultSetId)
    )
      throw problem(422, "Источник таблицы не совпадает со снимком.");
    const result = input.resultSetId
      ? await getResult(input.resultSetId)
      : undefined;
    const version =
      result &&
      JSON.stringify([result.createdAt, result.rowCount, result.byteCount]);
    try {
      const buffer = await responses.read(
        [input, version],
        requestSignal,
        (signal) => load(input, signal, version),
      );
      if (buffer.length > 20 * 1024 ** 2)
        throw problem(422, "Данные графика превышают 20 МиБ. Сузьте выборку.");
      return reply.type("application/json").send(buffer);
    } catch (error) {
      if (
        error instanceof Error &&
        !("statusCode" in error) &&
        !requestSignal.aborted
      )
        throw problem(422, error.message);
      throw error;
    }
  });
}
