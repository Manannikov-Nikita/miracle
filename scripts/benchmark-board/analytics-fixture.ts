import type { BoardDocument, BoardNode, BoardNodeData, ChartSpec } from "../../src/shared/types";
import type { TextStyleRun } from "../../src/shared/text-style";
import type { VisualTableSpec } from "../../src/shared/visual-table";

// One section is a small dashboard. The first four fit on a single horizontal
// path at editing zoom, with one instance of each table size.
export const tableSizes = [500, 250, 100, 50] as const;
export const panelSize = 960;
export const panelBlocks = 25;
export const panelCount = 40;
export const panelViewport = (index: number) => ({ x: 8 - index * panelSize * .8, y: 104, zoom: .8 });
export const rowDate = (size: number, index: number) =>
  new Date(Date.UTC(2026, 11, 32 - size + index)).toISOString().slice(0, 10);
const shops = ["Север", "Центр", "Восток", "Юг", "Запад"];
const products = ["Косметика", "Парфюмерия", "Уход", "Одежда", "Книги", "Спорт", "Техника", "Товары для дома"];
const channels = ["Поиск", "Ссылки", "Почта", "Каталог", "Сети", "Реклама"];
const colors = ["#84B6F7", "#84D5B3", "#F2C482", "#C39BE7"];
const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });

export function analyticsWorkload(board: BoardDocument) {
  const charts: Record<string, number> = {}, tables: Record<string, number> = {};
  let texts = 0, runs = 0, rows = 0, cells = 0;
  for (const { data } of board.nodes) {
    if (data.kind === "text") {
      texts++;
      runs += data.textRuns?.length ?? 0;
    } else if (data.view === "chart" && data.linkedTableId && data.chart) {
      charts[data.chart.kind] = (charts[data.chart.kind] ?? 0) + 1;
    } else if (data.visualTable?.rows) {
      const size = data.visualTable.rows.length;
      tables[size] = (tables[size] ?? 0) + 1;
      rows += size;
      cells += size * data.visualTable.columns.length;
    }
  }
  return { charts, tables, texts, runs, rows, cells };
}

function richText(parts: [string, Omit<TextStyleRun, "start" | "end">][], fontSize = 14): BoardNodeData {
  let text = "";
  const textRuns = parts.map(([content, style]) => {
    const start = text.length;
    text += content;
    return { start, end: text.length, ...style };
  });
  return { kind: "text", title: text.split("\n")[0], text, textRuns,
    textStyle: { fontSize, sizing: "fixed", lineHeight: 1.15, padding: 3 } };
}

function salesTable(panel: number) {
  const size = tableSizes[panel % tableSizes.length];
  const rows = Array.from({ length: size }, (_, i) => {
    // All values, dates and IDs are deterministic across builds and time zones.
    const date = rowDate(size, i);
    const channel = channels[(panel + i) % channels.length];
    const plan = 14000 + 520 * panel + 15 * i;
    const orders = Math.round(plan / 105 * (1 + .16 * Math.sin(i / 9) + .09 * Math.cos(i * 2 + panel)));
    const sales = orders * (99 + (i * 13 + panel) % 18);
    return { id: "r" + i, values: { date, channel, orders, sales, plan } };
  });
  const spec: VisualTableSpec = {
    version: 1, headerRow: true, scrollable: true, rows, edits: [],
    columns: [
      { id: "date", name: "Дата", type: "text", width: 106 },
      { id: "channel", name: "Канал", type: "text", width: 86 },
      { id: "orders", name: "Заказы", type: "number", width: 92 },
      { id: "sales", name: "Выручка", type: "number", width: 92 },
      { id: "plan", name: "План", type: "number", width: 80 },
    ],
    formatting: [
      { target: { kind: "header" }, style: { bold: true, background: "#314156", textColor: "#E7EFFA" } },
      { target: { kind: "column", columnId: "sales" }, style: { bold: true, textColor: "#57AF93" } },
      { target: { kind: "column", columnId: "plan" }, style: { italic: true } },
    ],
  };
  return { rows, spec };
}

export function analyticsBoard(): BoardDocument {
  const nodes: BoardNode[] = [];
  for (let panel = 0; panel < panelCount; panel++) {
    const originX = panel % 8 * panelSize, originY = Math.floor(panel / 8) * panelSize;
    function put(x: number, y: number, width: number, height: number, data: BoardNodeData) {
      const id = String(nodes.length);
      nodes.push({ id, type: "artifact", data, position: { x: originX + x, y: originY + y }, width, height });
      return id;
    }
    const { rows, spec } = salesTable(panel);
    const size = rows.length;
    put(14, 8, 586, 40, richText([
      [products[panel % 8], { bold: true, fontSize: 24 }],
      ["  /  " + shops[Math.floor(panel / 8)], { italic: true, textColor: colors[panel % 4] }],
    ], 19));
    put(615, 12, 326, 35, richText([
      [rows[0].values.date, { fontFamily: "mono" }], ["  —  ", { bold: true }],
      [rows[size - 1].values.date, { fontFamily: "mono", underline: true }],
    ]));
    const metrics = ["Заказы", "Выручка", "План", "Средний чек"];
    // The same shape at offset 2 is the drag handle on both group routes.
    metrics.forEach((text, i) => put(16 + i * 234, 568, 222, 44, {
      kind: "shape", title: text, text,
      shape: { type: "rounded-rectangle", cornerRadius: 9, fill: colors[i] },
      textStyle: { fontSize: 17, bold: true, textAlign: "center", verticalAlign: "middle", textColor: "#162032" },
    }));
    const linkedTableId = put(16, 54, 480, 246, {
      kind: "table", title: "Продажи за " + size + " дней", visualTable: spec,
    });
    const plot = (x: number, y: number, width: number, title: string, chart: ChartSpec) =>
      put(x, y, width, 246, { kind: "table", view: "chart", title, linkedTableId,
        chart: { showGrid: true, animate: false, ...chart } });
    plot(508, 54, 432, "Выручка и план", { kind: "line", x: "date", y: ["sales", "plan"], legend: true });
    plot(16, 311, 458, "Заказы по дням", { kind: "area", x: "date", y: ["orders"], palette: "cool", legend: false });
    plot(486, 311, 454, "Заказы по каналам", {
      kind: "bar", x: "channel", y: ["orders"], analysis: { aggregate: "sum" },
      palette: "warm", legend: false, showLabels: true,
    });
    [7, 30, size].forEach((days, row) => {
      const period = rows.slice(-days);
      const sum = (field: "orders" | "sales" | "plan") => period.reduce((n, r) => n + r.values[field], 0);
      const orders = sum("orders"), sales = sum("sales");
      [orders, sales, sum("plan"), sales / orders].forEach((v, i) =>
        put(16 + i * 234, 624 + row * 74, 222, 68, richText([
          [number.format(v), { fontSize: 22, bold: true, textColor: colors[i] }],
          [i ? " ₽" : " шт.", { fontSize: 15, italic: true }],
          ["\nЗа ", { fontSize: 13 }], [days + " дней", { underline: true, fontSize: 13 }],
        ])));
    });
    const last = rows[size - 1].values;
    const delta = last.sales - last.plan;
    [ ["Канал", last.channel], ["Заказы", number.format(last.orders)], ["К плану", (delta > 0 ? "+" : "") + number.format(delta) + " ₽"] ]
      .forEach(([title, value], i) => put(16 + i * 312, 856, 304, 70, richText([
        [title + "  ", { bold: true }], [value, { fontFamily: "mono", textColor: colors[i] }],
        ["\nНа " + last.date, { italic: true, fontSize: 13 }],
      ])));
    if (nodes.length !== (panel + 1) * panelBlocks) throw Error("Изменился состав раздела");
  }
  return { schemaVersion: 1, nodes, edges: [], viewport: panelViewport(0) };
}
