// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";
import { ganttAxis } from "../src/client/board/chart-kit/gantt-geometry";
import { thumbnailGeometry } from "../src/client/board/chart-kit/thumbnail-geometry";
import { chartSeries } from "../src/client/board/model";
import type { Cell, ChartSpec } from "../src/shared/types";
import { mountBoardChart, textNodes } from "./helpers/chart-render";

const chart = mountBoardChart();
const columns = [
  { id: "task", name: "Задача", type: "String" },
  { id: "start", name: "Начало", type: "DateTime" },
  { id: "end", name: "Конец", type: "DateTime" },
  { id: "team", name: "Команда", type: "String" },
  { id: "done", name: "Прогресс", type: "Float64" },
  { id: "owner", name: "Автор", type: "String" },
];
const spec: ChartSpec = {
  kind: "gantt", x: "task", y: ["start", "end"], series: "team",
  ganttProgress: "done", showLabels: true, legend: true,
};
const rows: Cell[][] = [
  ["План", "2026-03-01", "2026-03-02", "A", 25, "Вася"],
  ["Пуск", "2026-03-05 09:00", "2026-03-05 09:00", "B", null, "Аня"],
  ["План", "2026-03-02", "2026-03-02", "A", 0, "Катя"],
];
const render = (options: Partial<ChartSpec> = {}, source = rows) => {
  const next = { ...spec, ...options };
  return chart.render({ columns, spec: next, series: chartSeries(columns, source, next) });
};
const svg = () => chart.host.querySelector<SVGSVGElement>('svg[role="img"]')!;
const captions = () => textNodes(chart.host, ".bk-gantt-caption");
const key = (key: string) => act(async () => {
  svg().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
});

it("keeps duplicate tasks, milestone, progress and conditional paint in global order", async () => {
  vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 2, 4));
  await render({
    markRules: [{
      when: { field: "column", columnId: "owner", op: "eq", value: "Катя" },
      style: { color: "#fc3232" },
    }],
  });
  expect(textNodes(chart.host, ".bk-gantt-row > text:first-child")).toEqual(["План", "Пуск", "План"]);
  expect(captions()).toEqual(["25%", "2026-03-05 09:00", "0%"]);
  expect(chart.host.querySelector(".bk-gantt-milestone")).toBeTruthy();
  expect(chart.host.querySelector(".bk-gantt-today")).toBeTruthy();
  const [bar, progress, next] = chart.host.querySelectorAll(".bk-gantt-row rect");
  expect(+progress.getAttribute("width")!).toBeCloseTo(+bar.getAttribute("width")! / 4);
  expect(+next.getAttribute("width")!).toBeCloseTo(+bar.getAttribute("width")! / 2);
  expect(next.getAttribute("fill")).toBe("#fc3232");
  const hide = chart.host.querySelector<HTMLButtonElement>(".bk-legend button")!;
  await act(async () => hide.click());
  expect(chart.host.querySelectorAll(".bk-gantt-row")).toHaveLength(1);
  expect(chart.host.querySelector(".bk-gantt-today")).toBeNull();
  expect(chart.host.querySelector(".bk-gantt-milestone")!.getAttribute("d")).not.toMatch(/NaN|Infinity/);
});

it("uses the chosen label column independently of both axes, legend and grid", async () => {
  await render({
    showGrid: false, showYAxis: false, showXAxis: false,
    series: undefined, labelColumn: "owner",
  });
  expect(chart.host.querySelector(".bk-gantt-grid, .bk-legend, .bk-gantt-axis")).toBeNull();
  expect(captions()).toEqual(["Вася", "Аня", "Катя"]);
  expect(svg().querySelectorAll("text")).toHaveLength(3);
  await key("Home");
  expect(chart.host.querySelector('[role="tooltip"]')?.textContent).toContain("Вася");
  await key("ArrowDown");
  expect(chart.host.querySelector('[role="tooltip"]')?.textContent).toContain("Пуск");
  await key("Escape");
  expect(chart.host.querySelector('[role="tooltip"]')).toBeNull();
});

it("moves to the final task on a long scrollable schedule without mounting every row", async () => {
  const many = Array.from({ length: 500 }, (_, i) => [`Этап ${i + 1}`, ...rows[0].slice(1)]);
  await render({}, many);
  await chart.resize(365, 180);
  const frame = chart.host.querySelector<HTMLDivElement>(".bk-gantt-scroll")!;
  expect(frame.classList.contains("nowheel")).toBe(true);
  expect(frame.querySelectorAll(".bk-gantt-row").length).toBeLessThan(12);
  await key("End");
  expect(frame.scrollTop).toBeGreaterThan(0);
  expect(chart.host.querySelector(".chart-tooltip-heading")?.textContent).toContain("Этап 500");
  expect(frame.textContent).toContain("Этап 500");
  await key("Home");
  expect(frame.scrollTop).toBe(0);
});

it("uses UTC boundaries and formats sparse and intraday axes without duplicate labels", () => {
  const start = Date.UTC(2026, 2, 29);
  const daily = ganttAxis(start, start + 2 * 86_400_000, 20, 600, undefined, true);
  expect(daily.ticks.map((t) => t.label).filter(Boolean)).toEqual(["29 мар", "30 мар"]);
  const hourly = ganttAxis(start, start + 3_600_000, 20, 600);
  expect(hourly.ticks[0].label).toBe("00:00");
  const annual = ganttAxis(start, Date.UTC(2028, 1, 21), 40, 780, "YYYY");
  expect(annual.ticks.map((t) => t.label).filter(Boolean)).toEqual(["2026", "2027", "2028"]);
});

it("preserves marks in overview and uses a separate loading silhouette", async () => {
  const series = chartSeries(columns, rows, spec);
  const { paths, guides } = thumbnailGeometry({ spec, series, colors: ["#002233", "#3399aa"] });
  expect(paths.map(({ d }) => d).join("")).not.toMatch(/NaN|Infinity/);
  expect(paths.some(({ d }) => d.includes("L"))).toBe(true);
  expect(paths.some(({ d }) => d.includes("h"))).toBe(true);
  expect(guides).toContain("V");
  await chart.render({ spec, series, columns, loading: true });
  expect(chart.host.querySelector(".bk-gantt-row")).toBeNull();
  expect(chart.host.querySelector('.chart-skeleton-frame[data-kind="gantt"]')).toBeTruthy();
  await render({}, [["Черновик", null, null]]);
  expect(chart.host.querySelector(".bk-no-series")?.textContent).toContain("Нет задач");
});
