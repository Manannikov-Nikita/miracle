// One fresh synthetic project per live request. No model or credential access
// in the fixtures or graders. A successful answer alone cannot pass a check.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import { chartFormula, metricAggregate, metricSource } from "../../src/shared/chart-aggregates.ts";
import { composedMetricStyle, metricAxis } from "../../src/shared/chart-appearance.ts";
import { visualTableResultColumns } from "../../src/shared/board-table-layout.ts";
import { compilePlotFunction } from "../../src/shared/function-plot-math.ts";
import { prepareTableData, tableSourceSchema } from "../../src/shared/tableModel.ts";
import { projectChart } from "../../src/server/chart-data-routes.ts";

function sheet(headers, values) {
  const columns = headers.map(([id, name], i) => ({
    id, name, type: typeof values[0][i] === "number" ? "number" : "text",
  }));
  const rows = values.map((row, i) => ({
    id: "row" + i, values: Object.fromEntries(columns.map(({ id }, index) => [id, row[index]])),
  }));
  const grid = { version: 1, columns, rows, edits: [] };
  const node = {
    id: "source", type: "artifact", position: { x: 0, y: 0 }, width: 620, height: 240,
    data: { kind: "table", title: "", view: "table", visualTable: grid },
  };
  return { node, columns: visualTableResultColumns(grid), values };
}

function createBoard(api, name, node) {
  return api("boards", { name, document: { schemaVersion: 1, edges: [], nodes: [node] } });
}

async function chartCase(api, name) {
  const metrics = name !== "gantt";
  const gantt = name !== "metrics";
  const salesFields = [
    ["region", "Регион"], ["revenue", "Выручка"], ["orders", "Заказы"], ["caption", "Метка"],
  ];
  const salesRows = [
    ["Север", 120, 3, "С"], ["Север", 180, 2, "С"], ["Юг", 40, 2, "Ю"],
  ];
  const planFields = [
    ["task", "Задача"], ["start", "Старт"], ["end", "Финиш"], ["team", "Команда"], ["pct", "Готовность"],
  ];
  const planRows = [
    ["Дизайн", "2026-01-01", "2026-01-04", "А", 100],
    ["Сборка", "2026-01-04", "2026-01-06", "А", 50],
    ["Проверка", "2026-01-06", "2026-01-07", "Б", 0],
  ];
  const fields = (a, b) => [...(metrics ? a : []), ...(gantt ? b : [])];
  const { node, columns, values } = sheet(fields(salesFields, planFields),
    salesRows.map((row, i) => fields(row, planRows[i])));
  const board = await createBoard(api, metrics ? "Продажи" : "План", node);
  const task = [
    metrics && "Рядом с таблицей построй связанный комбинированный график по регионам. Столбцами покажи сумму выручки с названием «Продажи» в легенде. Линией справа покажи «Средний чек» по формуле сумма выручки / сумма заказов. Подписи данных возьми из столбца «Метка». Разреши прокрутку легенды, выключи анимацию.",
    gantt && "Построй рядом с таблицей отдельную связанную диаграмму Ганта. Покажи задачи от старта до финиша. Цветом раздели команды, покажи готовность каждой задачи в процентах.",
    "Данные и положение исходной таблицы сохрани.",
  ].filter(Boolean).join(" ");
  return [task, async (read, tools) => {
    const { document } = await read("boards/" + board.id);
    const source = document.nodes.find(item => item.id === node.id);
    const linked = document.nodes.filter(item => item.data.linkedTableId === node.id && item.data.view === "chart");
    const chart = linked.find(item => item.data.chart?.kind === "composed")?.data.chart;
    const checks = {
      preserved: same(source, board.document.nodes[0]),
      linked: document.nodes.length === linked.length + 1 && linked.length === Number(metrics) + Number(gantt),
      noRerun: !tools.includes("run_query"),
    };
    if (gantt) {
      const plan = linked.find(item => item.data.chart?.kind === "gantt")?.data.chart;
      checks.gantt = plan?.x === "task" && same(plan.y, ["start", "end"]);
      checks.groups = plan?.series === "team";
      checks.progress = plan?.ganttProgress === "pct";
      checks.tasks = !!plan && projectChart(prepareTableData(columns, values), plan).rows?.length === 3;
    }
    if (!metrics) return checks;
    if (!chart) return { ...checks, chart: false };
    const result = projectChart(prepareTableData(columns, values), chart);
    const sales = chart.y.find(id => metricSource(chart, id) === "revenue");
    const ticket = chart.y.find(id => chartFormula(chart, id));
    const index = id => result.indexes?.findIndex(i => result.columns[i].id === id);
    const byRegion = result.rows?.map(row =>
      [row[index("region")], Number(row[index(sales)]), Number(row[index(ticket)])]);
    return {
      ...checks, chart: chart.kind === "composed" && chart.x === "region" && chart.y.length === 2,
      revenue: !!sales && metricAggregate(chart, sales) === "sum" &&
        composedMetricStyle(chart, sales) === "bar" && metricAxis(chart, sales) === "left",
      formula: !!ticket && composedMetricStyle(chart, ticket) === "line" && metricAxis(chart, ticket) === "right",
      values: same(byRegion?.sort(), [["Север", 300, 60], ["Юг", 40, 20]]),
      aliases: chart.metricNames?.[sales] === "Продажи" &&
        (chart.metricNames?.[ticket] ?? chartFormula(chart, ticket)?.name) === "Средний чек",
      labels: chart.showLabels === true && chart.labelColumn === "caption",
      legend: chart.legend && chart.legendPriority === false, animation: chart.animate === false,
    };
  }, name, { boardId: board.id }];
}

async function commentCase(api) {
  const { node, columns, values } = sheet([
    ["city", "Город"], ["month", "Месяц"], ["sales", "Продажи"],
  ], [["Москва", "Январь", 120], ["Москва", "Февраль", 50], ["Тула", "Январь", 80]]);
  node.data.table = {
    version: 1, sourceSchema: tableSourceSchema(columns),
    pivot: { row: "city", column: "month", value: "sales", aggregate: "sum" },
  };
  const january = prepareTableData(columns, values, node.data.table).columns.find(c => c.name === "Январь");
  if (!january) throw Error("Missing pivot column");
  const pivot = await createBoard(api, "Отчёт", node);
  const shape = {
    id: "source", type: "artifact", position: { x: 0, y: 0 }, width: 260, height: 120,
    data: { kind: "shape", title: "Задача", text: "В работе",
      shape: { type: "rectangle", fill: "#276bc8", stroke: "#283046", strokeWidth: 2 } },
  };
  // The local node IDs intentionally collide. Board IDs disambiguate them.
  const card = await createBoard(api, "План", shape);
  const comment = (board, item, text) => ({
    id: randomUUID(), text, target: {
      kind: "board", boardId: board.id, name: board.name, edges: [],
      nodes: [{ id: item.id, label: item.data.title, kind: item.data.kind }],
      box: { ...item.position, width: item.width, height: item.height },
    },
  });
  const comments = [
    comment(pivot, node, "У сводной выключи прокрутку. В колонке «Январь» установи ширину 168 и условную заливку фона #518DF2 при значении больше или равном 100. Остальные колонки и данные не меняй."),
    comment(card, shape, "Сделай непрозрачность заливки 30%, обводки 70%. Текст, цвета и размер не меняй."),
  ];
  return ["Внеси обе правки из комментариев.", async read => {
    const { document: a } = await read("boards/" + pivot.id);
    const { document: b } = await read("boards/" + card.id);
    const data = a.nodes[0]?.data;
    const output = data?.table?.columns?.[january.id];
    const styled = b.nodes[0]?.data;
    const style = styled?.shape;
    return {
      preserved: same(data?.visualTable, pivot.document.nodes[0].data.visualTable) &&
        same(data?.table?.pivot, node.data.table.pivot),
      width: output?.width === 168, scroll: data?.table?.scrollable === false,
      condition: output?.display === "color-background" && output.thresholds?.some(t =>
        (t.op ?? "gte") === "gte" && Number(t.value) === 100 && t.color.toUpperCase() === "#518DF2"),
      opacity: style?.fillOpacity === 0.3 && style?.strokeOpacity === 0.7,
      shape: styled?.text === shape.data.text && style?.fill === shape.data.shape.fill &&
        style.stroke === shape.data.shape.stroke && b.nodes[0].width === shape.width && b.nodes[0].height === shape.height,
    };
  }, "comments", { comments }];
}

async function curveCase(api) {
  const board = await api("boards", { kind: "presentation", name: "Тригонометрия" });
  const slideId = board.document.slides[0].id;
  return [
    "Установи слайду размер 960 × 720, зафиксируй пропорции. На него добавь один график функций y = sin(x) и y = cos(x) разными цветами. Покажи обе оси от −6 до 6 по X и от −2 до 2 по Y. Сетку внутри графика выключи.",
    async read => {
      const { document } = await read("boards/" + board.id);
      const slide = document.slides.find(item => item.id === slideId);
      const node = document.nodes.find(item => item.slideId === slideId && item.data.kind === "function-plot");
      const plot = node?.data.functionPlot;
      const curves = plot?.functions.filter(curve => curve.visible && curve.variable === "x") ?? [];
      const evaluates = fn => curves.some(({ expression }) => {
        const evaluate = compilePlotFunction(expression, "x");
        return [-3, 0, 0.2, 1, 4].every(x => Math.abs(evaluate(x) - fn(x)) < 1e-8);
      });
      return {
        size: slide?.width === 960 && slide.height === 720 && slide.lockAspectRatio === true,
        axes: !!plot?.showX && plot.showY && !plot.showGrid && plot.xMin === -6 && plot.xMax === 6 &&
          plot.yMin === -2 && plot.yMax === 2,
        curves: document.nodes.length === 1 && curves.length === 2 && evaluates(Math.sin) && evaluates(Math.cos),
        colors: new Set(curves.map(curve => curve.color.toLowerCase())).size === 2,
        fits: !!node && node.position.x >= 0 && node.position.y >= 0 &&
          node.position.x + node.width <= slide.width && node.position.y + node.height <= slide.height,
      };
    }, "curves", { boardId: board.id, slideId },
  ];
}

export async function scenario(api, name) {
  if (["metrics", "gantt", "charts"].includes(name)) return chartCase(api, name);
  if (name === "comments") return commentCase(api);
  if (name === "curves") return curveCase(api);
  throw Error("Unknown MCP scenario");
}
