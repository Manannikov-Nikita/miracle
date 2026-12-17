// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chartSpecSchema } from "../src/shared/board-schema";
import { CHART_DATE_FORMATS, formatChartDate } from "../src/shared/chart-date";
import CartesianPlot from "../src/client/board/chart-kit/CartesianPlot";
import MatrixPlot from "../src/client/board/chart-kit/MatrixPlot";
import type { ChartPlotProps } from "../src/client/board/chart-kit/plot-types";
import type { ChartSpec } from "../src/shared/types";

const spec: ChartSpec = {
  kind: "line",
  legend: false,
  x: "date",
  y: ["count"],
};

it("preserves old and new date formats in saved charts and distinguishes each preview", () => {
  const previews = CHART_DATE_FORMATS.map((categoryDateFormat) => {
    const saved = chartSpecSchema.parse({ ...spec, categoryDateFormat });
    expect(saved.categoryDateFormat).toBe(categoryDateFormat);
    return formatChartDate("2026-07-23 14:30:00", saved.categoryDateFormat);
  });
  expect(new Set(previews).size).toBe(previews.length);
  expect(previews).toEqual(
    expect.arrayContaining([
      "23.07",
      "23 июл",
      "23 июля",
      "23 июля 2026",
      "июль 23",
      "июль",
      "июль 2026",
      "23",
      "23 июл 14:30",
    ]),
  );
});

it("keeps month precision, UTC boundaries, invalid values and Russian inflections", () => {
  expect(formatChartDate("2026-05", "D MMMM YYYY")).toBe("май 2026");
  expect(formatChartDate("2026-05", "MMMM D")).toBe("май");
  expect(formatChartDate("2026-05", "D")).toBe("2026-05");
  expect(formatChartDate("2026-05-01", "D MMMM")).toBe("1 мая");
  expect(formatChartDate("01.03.2024 01:00+03:00", "D MMMM")).toBe(
    "29 февраля",
  );
  expect(formatChartDate("1969-12-31T23:59:59.999999999Z", "D MMMM YYYY")).toBe(
    "31 декабря 1969",
  );
  expect(formatChartDate("2026-02-29", "D MMMM")).toBe("2026-02-29");
  expect(formatChartDate("Сентябрь", "D MMMM")).toBe("Сентябрь");
});

describe("chart date labels", () => {
  let host: HTMLElement;
  let root: Root;
  const width = 400;
  beforeEach(() => {
    host = document.createElement("div");
    root = createRoot(host);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(240);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function render(settings: Partial<ChartSpec>, count = 24, suffix = "") {
    const props: ChartPlotProps = {
      label: "Даты",
      colors: ["#168cff"],
      columns: [],
      spec: { ...spec, showYAxis: false, ...settings },
      series: [
        {
          name: "Операции",
          data: Array.from({ length: count }, (_, i) => [
            `2026-09-${String(i + 1).padStart(2, "0")}${suffix}`,
            i,
          ]),
        },
      ],
    };
    const matrix = settings.kind === "heatmap";
    await act(async () =>
      root.render(createElement(matrix ? MatrixPlot : CartesianPlot, props)),
    );
    return [
      ...host.querySelectorAll(matrix ? ".matrix-tick" : ".bk-category-tick"),
    ];
  }

  it.each(["line", "heatmap"] as const)(
    "fits both ends of a dense %s axis inside the SVG",
    async (kind) => {
      const labels = await render({ kind, categoryDateFormat: "D MMMM YYYY" });
      expect(labels.length).toBeGreaterThan(1);
      let previous = 0;
      for (const label of labels) {
        const text = label.firstChild!.textContent!;
        expect(text).toMatch(/^\d+ сентября 2026$/);
        const x = Number(label.getAttribute("x"));
        const half = (text.length * (kind === "heatmap" ? 7 : 6.4)) / 2;
        expect(x - half).toBeGreaterThanOrEqual(previous);
        expect(x + half).toBeLessThanOrEqual(width);
        previous = x + half;
      }
    },
  );

  it("measures unformatted timestamps in automatic mode and preserves tooltip data", async () => {
    const labels = await render({}, 16, " 12:34:56");
    expect(labels.length).toBeGreaterThan(1);
    expect(labels[0].firstChild?.textContent).toBe("2026-09-01 12:34:56");
    expect(labels[0].querySelector("title")?.textContent).toBe(
      "2026-09-01 12:34:56",
    );
    await act(() => {
      host
        .querySelector("svg")!
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
        );
    });
    expect(host.querySelector(".bk-category-chip")?.textContent).toBe(
      "2026-09-01 12:34:56",
    );
    const rotated = await render({
      categoryDateFormat: "D MMMM YYYY",
      xLabelAngle: 90,
      xLabelStep: 2,
    });
    expect(rotated).toHaveLength(12);
    expect(rotated[0].getAttribute("transform")).toContain("rotate(-90");
    expect(rotated[0].firstChild?.textContent).toBe("1 сентября 2026");
    expect(rotated[0].querySelector("title")?.textContent).toBe("2026-09-01");
  });

  it.each(["line", "heatmap"] as const)(
    "uses complete, shorter dates when every %s tick is requested",
    async (kind) => {
      const labels = await render(
        { kind, categoryDateFormat: "D MMMM YYYY", xLabelStep: 1 },
        7,
      );
      expect(labels).toHaveLength(7);
      for (const [i, label] of labels.entries()) {
        expect(label.firstChild?.textContent).toMatch(
          new RegExp(`^(?:0${i + 1}\\.09|${i + 1} сен)$`),
        );
      }
    },
  );

  it("allocates room on Y for horizontal bars with month names", async () => {
    const labels = await render(
      {
        kind: "bar",
        orientation: "horizontal",
        showYAxis: true,
        categoryDateFormat: "D MMMM YYYY",
      },
      3,
    );
    expect(labels[0].firstChild?.textContent).toBe("1 сентября 2026");
    expect(Number(labels[0].getAttribute("x"))).toBeGreaterThan(15 * 6.4);
  });
});
