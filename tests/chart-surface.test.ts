// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { ChartSpec } from "../src/shared/types";
import { chartSpecSchema } from "../src/shared/board-schema";
import {
  boardSurface,
  resolveChartSurface,
  contrastRatio,
  barLabelInk,
} from "../src/client/board/chart-surface";
import { mountBoardChart } from "./helpers/chart-render";

const spec: ChartSpec = {
  kind: "line",
  x: "month",
  y: ["sales"],
  legend: true,
};
const auto: ChartSpec = { ...spec, surface: { mode: "auto" } };
describe("chart surface", () => {
  it.each([
    ["miracle", "#202225"],
    ["blueprint", "#172033"],
    ["material-dark", "#141218"],
    ["material-light", "#fdf7ff"],
  ] as const)("uses the %s canvas for transparent cards and keeps the axes readable", (theme, canvas) => {
    const result = resolveChartSurface(spec, [], undefined, undefined, theme);
    expect(result.visible).toBe(boardSurface(theme));
    expect(result.visible).toBe(canvas);
    expect(result.axes).toBeGreaterThanOrEqual(4.5);
    expect(resolveChartSurface(
      { ...spec, surface: { mode: "solid", color: "#f7e6be" } },
      [], undefined, undefined, theme,
    ).visible).toBe("#f7e6be");
  });

  const chart = mountBoardChart();
  it("names the least visible series after applying opacity", () => {
    const inks = [
      { color: "#ffffff", name: "План" },
      { color: "#ffffff", name: "Факт", opacity: 0.1 },
      { color: "#82aaff", name: "Прогноз" },
    ];
    const result = resolveChartSurface(spec, inks, "#172033");
    expect(result.weakestSeries).toBe("Факт");
    expect(result.marks).toBeLessThan(3);
  });
  it("measures sRGB contrast, including a series' configured opacity", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21);
    expect(contrastRatio("#227E70", "#777777")).toBeCloseTo(1.09);
    expect(
      resolveChartSurface(spec, [{ color: "#000000", opacity: 0.5 }], "#ffffff")
        .marks,
    ).toBeCloseTo(3.98);
    expect(
      resolveChartSurface(spec, [{ color: "#000000", opacity: 0 }], "#ffffff")
        .marks,
    ).toBe(1);
  });
  it("leaves saved charts transparent and handles gradients conservatively", () => {
    const old = resolveChartSurface(spec, ["#227E70"], "#777777");
    expect(old.fill).toBeUndefined();
    expect(old.quality).toBeLessThan(1);
    expect(resolveChartSurface(auto, ["#227E70"], "#777777")).toMatchObject({
      fill: "#ffffff",
      visible: "#ffffff",
    });
    expect(
      resolveChartSurface(auto, ["#82aaff"], "#172033").fill,
    ).toBeUndefined();
    expect(
      resolveChartSurface(auto, ["#82aaff"], "#172033", "#ffffff").fill,
    ).toEqual("#172033");
    expect(
      resolveChartSurface(auto, ["#82aaff"], "#ffffff").quality,
    ).toBeGreaterThan(1);
  });
  it("adapts axes and legend to the actual fill and preserves author colors", async () => {
    const data = {
      columns: [
        { id: "month", name: "Месяц", type: "String" },
        { id: "sales", name: "Продажи", type: "Float64" },
      ],
      series: [
        {
          name: "Продажи",
          data: [
            ["Март", 2],
            ["Апрель", 5],
          ] as [string, number][],
        },
      ],
      presentationBackground: "#ffffff",
    };
    await chart.render({ ...data, spec: auto });
    const node = chart.host.querySelector<HTMLElement>(".bk-chart")!;
    expect(node.style.getPropertyValue("--bk-surface")).toBe("#172033");
    expect(node.style.getPropertyValue("--bk-muted")).toBe("#a9adb1");
    expect(node.style.padding).toBe("8px");
    const swatch = chart.host.querySelector<HTMLElement>(".bk-key")!;
    expect(swatch.style.background).toBe("rgb(130, 170, 255)");
    await chart.render({
      ...data,
      spec: {
        ...spec,
        surface: { mode: "solid", color: "#ffffee", padding: 0, radius: 14 },
      },
    });
    expect(node.style.getPropertyValue("--bk-surface")).toBe("#ffffee");
    expect(node.style.getPropertyValue("--bk-muted")).toBe("#475569");
    expect(node.style.borderRadius).toBe("14px");
    expect(node.style.padding).toBe("0px");
    expect(swatch.style.background).toBe("rgb(130, 170, 255)");
    await chart.render({ ...data, spec });
    expect(node.style.backgroundColor).toBe("");
    expect(node.style.padding).toBe("");
    expect(node.style.borderRadius).toBe("");
  });
  it("separates lines from columns in Auto and honors explicit styles", async () => {
    const columns = [
      { id: "month", name: "Месяц", type: "String" },
      { id: "sales", name: "Продажи", type: "Float64" },
      { id: "units", name: "Штук", type: "Float64" },
    ];
    const spec: ChartSpec = {
      ...auto,
      kind: "composed",
      y: ["sales", "units"],
    };
    const series = spec.y.map((metricId) => ({
      name: metricId,
      metricId,
      data: [
        ["Март", 2],
        ["Апрель", 5],
      ] as [string, number][],
    }));
    await chart.render({ spec, columns, series });
    expect(
      chart.host.querySelector(".bk-line-outline")?.getAttribute("stroke"),
    ).toBe("var(--bk-surface)");
    await chart.render({
      spec,
      columns,
      series: [series[0], { ...series[1], seriesStyle: { borderWidth: 0 } }],
    });
    expect(chart.host.querySelector(".bk-line-outline")).toBeNull();
    expect(barLabelInk("#172033")).toBe("#eeeff0");
    expect(
      contrastRatio(barLabelInk("#777777"), "#777777"),
    ).toBeGreaterThanOrEqual(4.5);
    expect(barLabelInk("#172033", 0.15, "#ffffff")).toBe("#000000");
  });
  it("checks bounds and color encoding when persisting a surface", () => {
    for (const surface of [
      { mode: "wrong" },
      { mode: "solid", color: "bad" },
      { mode: "solid", padding: 65 },
      { mode: "auto", radius: -1 },
    ])
      expect(chartSpecSchema.safeParse({ ...spec, surface }).success).toBe(
        false,
      );
  });
});
