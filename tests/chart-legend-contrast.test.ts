// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { contrastRatio } from "../src/client/board/chart-surface";
import { mountBoardChart } from "./helpers/chart-render";

const chart = mountBoardChart();
const styles = document.createElement("style");
// Keep the legend readable even when the workspace controls load last.
styles.textContent = [
  "chart-kit/charts.css",
  "board-base.css",
  "board.css",
  "presentation-show.css",
  "markdown-result.css",
]
  .map((path) => readFileSync(`src/client/board/${path}`, "utf8"))
  .join("\n");
beforeEach(() => document.head.append(styles));
afterEach(() => styles.remove());

it.each([
  ["board-workspace presentation-workspace", "#777777", "#172033"],
  ["board-workspace presentation-show", "#777777", "#172033"],
  ["board-workspace presentation-presenter", "#777777", "#172033"],
  ["board-workspace presentation-export-scene", "#777777", "#172033"],
  ["md-result-preview", "#777777", "#172033"],
  ["md-result-preview", "#777777", "#ffffff"],
  ["board-workspace", undefined, "#ffffff"],
  ["board-workspace", undefined, "#777777"],
] as const)(
  "uses the chart surface for visible and hidden legend labels in %s",
  async (hostClass, presentationBackground, fill) => {
    await chart.render({
      presentationBackground,
      spec: {
        kind: "bar",
        x: "x",
        y: ["y"],
        legend: true,
        legendPosition: "bottom",
        surface: { mode: "solid", color: fill },
      },
      columns: [
        { id: "x", name: "Период", type: "String" },
        { id: "y", name: "Итого", type: "Int64" },
      ],
      series: [
        { name: "План", data: [["Май", 15]] },
        { name: "Факт", data: [["Май", 20]], seriesStyle: { opacity: 0.8 } },
      ],
    });
    chart.host.className = hostClass;
    const plot = chart.host.querySelector<HTMLElement>(".bk-chart")!;
    const ink = plot.style.getPropertyValue("--bk-text");
    expect(contrastRatio(fill, ink)).toBeGreaterThanOrEqual(4.5);
    const legend = plot.querySelector<HTMLElement>(".bk-legend")!;
    expect(getComputedStyle(legend).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(getComputedStyle(legend).borderRadius).toBe("");
    const buttons =
      plot.querySelectorAll<HTMLButtonElement>(".bk-legend button");
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      const label = button.lastElementChild!;
      // jsdom reports the winning var() reference without substituting its value.
      expect(getComputedStyle(label).color).toBe("var(--bk-text)");
      await act(async () => button.click());
      expect(button.getAttribute("aria-pressed")).toBe("false");
      expect(getComputedStyle(button).opacity).toBe("1");
      expect(getComputedStyle(label).color).toBe("var(--bk-text)");
      expect(getComputedStyle(label).textDecoration).toBe("line-through");
      expect(
        Number(getComputedStyle(button.firstElementChild!).opacity),
      ).toBeLessThan(1);
    }
  },
);
