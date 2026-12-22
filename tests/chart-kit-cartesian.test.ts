import { expect, it } from "vitest";
import { cartesianGeometry } from "../src/client/board/chart-kit/cartesian-geometry";
import { chartSeries } from "../src/client/board/model";
import type { Cell, ChartSpec } from "../src/shared/types";

const columns = [
  { id: "x", name: "Месяц", type: "String" },
  { id: "n", name: "Продажи", type: "Float64" },
  { id: "m", name: "План", type: "Float64" },
  { id: "group", name: "Регион", type: "String" },
];
const spec: ChartSpec = {
  kind: "composed",
  x: "x",
  y: ["n", "m"],
  legend: true,
};
function geometry(rows: Cell[][], saved = spec) {
  const series = chartSeries(columns, rows, saved);
  return cartesianGeometry(
    { series, spec: saved, colors: series.map(() => "#aaa") },
    420,
    220,
  );
}
it("draws area, bar and line layers in order and splits paths on nulls", () => {
  const rows = [
    ["A", 1, 10],
    ["B", 2, null],
    ["C", 3, 30],
  ];
  const mixed = geometry(rows);
  expect(mixed.marks.map((s) => s.style)).toEqual(["bar", "line"]);
  expect(mixed.marks[1].stroke.match(/M/g)).toHaveLength(2);
  const changed = geometry(rows, {
    ...spec,
    metricStyles: { n: "bar", m: "area" },
  });
  expect(changed.marks.map((s) => s.style)).toEqual(["area", "bar"]);
  expect(changed.marks[0].fill).toContain("Z");
});
it("keeps sparse breakdown paths in shared axis order and preserves coincident observations", () => {
  const rows = [
    ["May", 1, 1, "a"],
    ["June", 2, 1, "a"],
    ["June", 3, 1, "b"],
    ["May", 4, 1, "b"],
    ["May", 5, 1, "b"],
  ];
  const g = geometry(rows, {
    ...spec,
    kind: "line",
    y: ["n"],
    series: "group",
  });
  expect(g.categories).toEqual(["May", "June"]);
  expect(g.marks[1].points.map((p) => p.value)).toEqual([4, 5, 3]);
});
it.each([
  [-8e15, 8e15],
  [0, Number.MIN_VALUE],
])("keeps finite scales for %s to %s", (a, b) => {
  const g = geometry(
    [
      ["A", a],
      ["B", b],
    ],
    { ...spec, kind: "line", y: ["n"] },
  );
  expect(g.scale(a)).toBeGreaterThan(g.scale(b));
  expect(g.ticks.length).toBeGreaterThan(0);
  expect(g.ticks.every(Number.isFinite)).toBe(true);
});
it("reserves room on both ends for signed horizontal value labels even without axes", () => {
  const g = geometry(
    [
      ["A", -100, 1],
      ["B", 100, 1],
    ],
    {
      ...spec,
      kind: "bar",
      orientation: "horizontal",
      showLabels: true,
      showXAxis: false,
      showYAxis: false,
    },
  );
  expect(g.scale(-100)).toBeGreaterThan(28);
  expect(g.scale(100)).toBeLessThan(420 - 21);
});

it("reveals clipped horizontal categories before lengthening bars", () => {
  const name = "Северо-восточный район города и ближайшие пригороды";
  const bars: ChartSpec = {
    ...spec,
    kind: "bar",
    orientation: "horizontal",
    y: ["n"],
  };
  const series = chartSeries(columns, [[name, 14]], bars);
  const layout = (width: number, patch: Partial<ChartSpec> = {}) => {
    const g = cartesianGeometry(
      { series, spec: { ...bars, ...patch }, colors: ["#aaa"] },
      width,
      240,
    );
    return {
      label: g.categoryLabel(0, g.axisLeft - 18),
      plot: g.right - g.left,
      axis: g.axisLeft,
    };
  };
  const small = layout(350);
  const medium = layout(430);
  const large = layout(600);
  expect(small.label).toMatch(/…$/);
  expect(medium.label.length).toBeGreaterThan(small.label.length);
  expect(medium.plot).toBe(small.plot);
  expect(large.label).toBe(name);
  expect(layout(700).plot).toBe(large.plot + 100);
  expect(layout(350)).toEqual(small);
  expect(layout(700, { categoryLabelPriority: false }).axis).toBe(98);
  expect(layout(700, { showYAxis: false }).axis).toBe(8);
});

it("scales composed metrics independently and uses each bar's own zero baseline", () => {
  const values = [
    ["A", -1e12, 0.1],
    ["B", 2e12, 0.3],
  ];
  const saved: ChartSpec = {
    ...spec,
    metricStyles: { n: "area", m: "bar" },
    composedAxes: { right: { numberFormat: "percent", visible: false } },
  };
  const g = geometry(values, saved);
  expect(g.showRightY).toBe(false);
  const [left, right] = g.marks;
  expect(right.numberFormat).toBe("percent");
  expect(left.points[1].endPx).toBe(g.scale(2e12));
  expect(right.points[1].endPx).toBe(g.secondary.scale(0.3));
  expect(right.points[1].basePx).toBe(g.bottom);
  expect(left.points[0].basePx).toBeLessThan(g.bottom);
  expect(right.points[0].endPx - right.points[1].endPx).toBeGreaterThan(50);
  const bothLeft = geometry(values, { ...saved, metricAxes: { m: "left" } });
  expect(bothLeft.marks[1].points[1].endPx).toBe(bothLeft.scale(0.3));
});
