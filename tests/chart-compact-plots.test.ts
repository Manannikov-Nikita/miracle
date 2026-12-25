// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { contrastRatio } from "../src/client/board/chart-surface";
import MatrixPlot from "../src/client/board/chart-kit/MatrixPlot";
import TrendPlot from "../src/client/board/chart-kit/TrendPlot";
import type { ChartPlotProps } from "../src/client/board/chart-kit/plot-types";
import { trendLine } from "../src/client/board/chart-kit/bklit/trend-line";

let host: HTMLElement;
let root: Root;
const props: ChartPlotProps = {
  label: "Динамика",
  colors: ["#e0f0ff", "#1da0ff"],
  columns: [],
  spec: { kind: "heatmap", x: "period", y: ["value"], legend: true },
  series: [
    {
      name: "Север",
      xCategories: ["Q1", "Q2", "Q3"],
      data: [
        ["Q1", -30],
        ["Q2", 0],
        ["Q3", null],
      ],
      displayData: [
        { x: "I", value: "−30 шт." },
        { x: "II", value: "0 шт." },
        { x: "III", value: "пусто" },
      ],
    },
    { name: "Юг", data: [["Q2", 100]] },
  ],
};
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(500);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(300);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const tooltipText = () => host.querySelector('[role="tooltip"]')?.textContent;
async function key(key: string) {
  await act(async () => {
    host
      .querySelector("svg[tabindex]")!
      .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}
it("draws the whole heat matrix, differentiates missing cells and zero, and reads formatted values with the keyboard", async () => {
  await act(async () => root.render(createElement(MatrixPlot, props)));
  const rects = [...host.querySelectorAll(".matrix-column rect")];
  expect(rects).toHaveLength(6);
  expect(rects[1].getAttribute("fill")).toBe("none");
  expect(rects[2].getAttribute("fill")).toBe(props.colors[0]);
  expect(Number(rects[2].getAttribute("fill-opacity"))).toBeGreaterThan(
    Number(rects[0].getAttribute("fill-opacity")),
  );
  expect(host.querySelector(".matrix-scale")?.textContent).toBe("-30100");
  await key("ArrowRight");
  expect(tooltipText()).toContain("0 шт.");
  expect(host.querySelector(".matrix-focus")).toBeTruthy();
  expect(host.querySelector("svg")?.getAttribute("aria-describedby")).toBe(
    host.querySelector('[role="tooltip"]')?.id,
  );
  expect(host.querySelector(".matrix-plot mask")).toBeTruthy();
  await key("ArrowDown");
  expect(tooltipText()).toContain("Q2Юг100");
  await key("Home");
  expect(tooltipText()).toContain("Q1Юг—");
  await act(async () =>
    root.render(
      createElement(MatrixPlot, {
        ...props,
        spec: {
          ...props.spec,
          legend: false,
          showXAxis: false,
          showYAxis: false,
        },
      }),
    ),
  );
  expect(host.querySelector(".matrix-scale, .matrix-tick")).toBeNull();
});

async function renderCalendar(
  layout: "week" | "month" | "year",
  data: ChartPlotProps["series"][number]["data"],
  showLabels = true,
  options: Pick<
    ChartPlotProps["spec"],
    "showDayNumbers" | "calendarMonths"
  > = {},
) {
  await act(async () =>
    root.render(
      createElement(MatrixPlot, {
        ...props,
        spec: { ...props.spec, heatmapLayout: layout, showLabels, ...options },
        series: [{ name: "Поездки", data }],
      }),
    ),
  );
}

it("hides calendar metrics independently from dates and hover details", async () => {
  await renderCalendar("month", [["2026-06-01", 123]], false);
  expect(host.querySelector(".matrix-value")).toBeNull();
  expect(host.querySelector(".matrix-day")?.textContent).toBe("1");
  await key("Home");
  expect(tooltipText()).toContain("Поездки123");
});

it.each(["week", "month"] as const)(
  "hides %s day numbers independently from centered values and tooltips",
  async (layout) => {
    const data: ChartPlotProps["series"][number]["data"] = [["2026-06-01", 42]];
    await renderCalendar(layout, data, true, { showDayNumbers: false });
    expect(host.querySelector(".matrix-day")).toBeNull();
    const value = host.querySelector(".matrix-value")!;
    const cell = host.querySelector('[data-date="2026-06-01"] rect')!;
    expect(value.textContent).toBe("42");
    expect(Number(value.getAttribute("y"))).toBeCloseTo(
      Number(cell.getAttribute("y")) + Number(cell.getAttribute("height")) / 2,
    );
    await renderCalendar(layout, data, false, { showDayNumbers: false });
    expect(host.querySelector(".matrix-column text")).toBeNull();
    await key("Home");
    expect(tooltipText()).toContain("1 июня 2026");
    expect(tooltipText()).toContain("Поездки42");
  },
);

it("slides three aligned months across New Year with blank margins, keyboard navigation and a shared scale", async () => {
  await renderCalendar(
    "month",
    [
      ["2023-12-31", 1],
      ["2024-01-01", 1],
      ["2024-02-29", 2],
      ["2024-03-01", 100],
    ],
    false,
    { showDayNumbers: false, calendarMonths: 3 },
  );
  const headings = () =>
    [...host.querySelectorAll(".matrix-period strong")].map(
      (el) => el.textContent?.split(" ")[0],
    );
  const dates = () =>
    [...host.querySelectorAll("[data-date]")].map((el) =>
      el.getAttribute("data-date"),
    );
  const color = (date: string) =>
    host
      .querySelector(`[data-date="${date}"] rect`)
      ?.getAttribute("fill-opacity");
  expect(headings()).toEqual(["Декабрь", "Январь", "Февраль"]);
  expect(dates()).toHaveLength(91);
  expect(new Set(dates()).size).toBe(91);
  expect(color("2023-12-31")).toBe(color("2024-01-01"));
  const leap = color("2024-02-29");
  expect(Number(leap)).toBeLessThan(0.3);
  await key("Home");
  await key("ArrowUp");
  expect(tooltipText()).toContain("1 декабря 2023");
  await key("ArrowDown");
  await key("ArrowRight");
  await key("ArrowRight");
  await key("ArrowRight");
  expect(tooltipText()).toContain("11 декабря 2023");
  await key("PageDown");
  expect(headings()).toEqual(["Январь", "Февраль", "Март"]);
  expect(dates()).toHaveLength(91);
  expect(color("2024-02-29")).toBe(leap);
  await key("Home");
  await key("ArrowLeft");
  expect(tooltipText()).toContain("1 января 2024");
  await key("PageUp");
  expect(headings()).toEqual(["Декабрь", "Январь", "Февраль"]);
});

it("places leap day under Thursday and distinguishes a zero from an empty date while paging", async () => {
  await renderCalendar("month", [
    ["2024-02-01", 0],
    ["2024-02-29", 31],
    ["2024-03-01", 70],
  ]);
  const days = () => host.querySelectorAll("[data-date]");
  const period = () => host.querySelector(".matrix-period strong")?.textContent;
  const buttons = host.querySelectorAll<HTMLButtonElement>(
    ".matrix-period button",
  );
  expect(days()).toHaveLength(29);
  expect(period()).toContain("Февраль 2024");
  expect(buttons[0].disabled).toBe(true);
  expect(
    host
      .querySelectorAll(".matrix-column")[3]
      .querySelector('[data-date="2024-02-29"] .matrix-value')?.textContent,
  ).toBe("31");
  expect(
    host.querySelector('[data-date="2024-02-01"] .matrix-value')?.textContent,
  ).toBe("0");
  expect(
    host.querySelector('[data-date="2024-02-02"] .matrix-value'),
  ).toBeNull();
  await key("Home");
  expect(tooltipText()).toContain("Поездки0");
  await key("ArrowRight");
  expect(tooltipText()).toContain("2 февраля");
  expect(tooltipText()).toContain("Поездки—");
  await key("End");
  expect(tooltipText()).toContain("29 февраля");
  expect(tooltipText()).toContain("Поездки31");
  await key("PageDown");
  expect(period()).toContain("Март 2024");
  expect(tooltipText()).toBeUndefined();
  expect(days()).toHaveLength(31);
  expect(buttons[1].disabled).toBe(true);
  expect(host.querySelector(".matrix-scale")?.textContent).toBe("070");
  await act(async () => buttons[0].click());
  expect(period()).toContain("Февраль 2024");
});

it("aligns weekly columns to Monday and carries Sunday into the next year", async () => {
  await renderCalendar("week", [
    ["2023-12-31", 8],
    ["2024-01-01", 13],
  ]);
  const weeks = host.querySelectorAll(".matrix-column");
  expect(weeks).toHaveLength(2);
  expect(weeks[0].firstElementChild?.getAttribute("data-date")).toBe(
    "2023-12-25",
  );
  expect(weeks[1].lastElementChild?.getAttribute("data-date")).toBe(
    "2024-01-07",
  );
  expect(host.querySelector(".matrix-period button")).toBeNull();
  await key("End");
  await key("ArrowLeft");
  expect(tooltipText()).toContain("31 декабря 2023");
  expect(tooltipText()).toContain("Поездки8");
  await key("ArrowDown");
  expect(tooltipText()).toContain("1 января 2024");
  expect(tooltipText()).toContain("Поездки13");
});

it("shows a complete calendar year in four rows of three months and pages by year", async () => {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(760);
  await renderCalendar(
    "year",
    [
      ["2024-02-29", 4],
      ["2024-03-31", 7],
      ["2024-04-01", 11],
      ["2025-01-01", 11],
    ],
    false,
    { calendarMonths: 2, showDayNumbers: false },
  );
  const days = () =>
    [...host.querySelectorAll("[data-date]")].map((el) =>
      el.getAttribute("data-date"),
    );
  const headers = [...host.querySelectorAll(".matrix-month")];
  expect(headers).toHaveLength(12);
  expect(new Set(headers.map((h) => h.getAttribute("x"))).size).toBe(3);
  expect(new Set(headers.map((h) => h.getAttribute("y"))).size).toBe(4);
  expect(headers.slice(0, 4).map((h) => h.textContent)).toEqual([
    "Январь",
    "Февраль",
    "Март",
    "Апрель",
  ]);
  expect(headers[11].textContent).toBe("Декабрь");
  expect(host.querySelector(".matrix-period strong")?.textContent).toBe("2024");
  expect(days()).toHaveLength(366);
  expect(new Set(days()).size).toBe(366);
  expect(days()).toContain("2024-02-29");
  expect(host.querySelector(".matrix-column text")).toBeNull();
  const svg = host.querySelector("svg[tabindex]")!;
  vi.spyOn(svg, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 500, 760),
  );
  async function pointAt(target: Element) {
    const position = (attr: string) => Number(target.getAttribute(attr));
    await act(async () => {
      svg.dispatchEvent(
        new MouseEvent("pointermove", {
          bubbles: true,
          clientX: position("x") + position("width") / 2,
          clientY: position("y") + position("height") / 2,
        }),
      );
    });
  }
  await pointAt(host.querySelector('[data-date="2024-03-31"] rect')!);
  expect(tooltipText()).toContain("31 марта 2024");
  await key("ArrowRight");
  expect(tooltipText()).toContain("1 апреля 2024");
  expect(tooltipText()).toContain("Поездки11");
  await key("ArrowLeft");
  expect(tooltipText()).toContain("31 марта 2024");
  await pointAt(headers[3]);
  expect(tooltipText()).toBeUndefined();
  await pointAt(host.querySelector('[data-date="2024-12-31"] rect')!);
  expect(tooltipText()).toContain("31 декабря 2024");
  await key("PageDown");
  expect(host.querySelector(".matrix-period strong")?.textContent).toBe("2025");
  expect(days()).toHaveLength(365);
  expect(days()).not.toContain("2025-02-29");
  expect(host.querySelector(".matrix-scale")?.textContent).toBe("411");
  await key("PageUp");
  expect(days()).toHaveLength(366);
});

it("contrasts heatmap values against the painted tiles without outlining digits", async () => {
  await act(async () =>
    root.render(
      createElement(MatrixPlot, {
        ...props,
        colors: ["#ffffff"],
        presentationBackground: "#000000",
        spec: { ...props.spec, showLabels: true },
        series: [
          {
            name: "Пн",
            data: [
              ["08", 0],
              ["09", 10],
            ],
          },
        ],
      }),
    ),
  );
  const values = [...host.querySelectorAll(".matrix-value")];
  expect(values.map((value) => value.textContent)).toEqual(["0", "10"]);
  expect(host.querySelector(".matrix-value[stroke]")).toBeNull();
  // The same white fill at 20% and 100% on black yields two opposite surfaces.
  const [low, high] = values.map((value) => value.getAttribute("fill")!);
  expect(contrastRatio(low, "#333333")).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(high, "#ffffff")).toBeGreaterThanOrEqual(4.5);
});

it("uses the available heatmap width and sizes the left gutter to the row labels", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(900);
  async function firstTileX(name: string) {
    await act(async () =>
      root.render(
        createElement(MatrixPlot, {
          ...props,
          series: [{ ...props.series[0], name }, props.series[1]],
        }),
      ),
    );
    const cells = host.querySelectorAll(".matrix-column rect");
    const last = cells[cells.length - 1];
    expect(
      Number(last.getAttribute("x")) + Number(last.getAttribute("width")),
    ).toBeGreaterThan(880);
    return Number(cells[0].getAttribute("x"));
  }
  const short = await firstTileX("Сб");
  expect(short).toBeLessThan(60);
  expect(await firstTileX("Воскресенье")).toBeGreaterThan(short + 20);
});

it("renders independent trend rows and exposes formatted category and null values", async () => {
  await act(async () =>
    root.render(
      createElement(TrendPlot, {
        ...props,
        spec: { ...props.spec, kind: "sparkline" },
      }),
    ),
  );
  expect(host.querySelectorAll(".trend-line")).toHaveLength(2);
  expect(
    host.querySelectorAll(".trend-row")[1].querySelector("circle"),
  ).toBeTruthy();
  await key("End");
  expect(tooltipText()).toBe("IIIСеверпусто");
  await key("Home");
  expect(tooltipText()).toBe("IСевер−30 шт.");
  expect(host.querySelector("svg")?.getAttribute("aria-describedby")).toBe(
    host.querySelector('[role="tooltip"]')?.id,
  );
  expect(
    host.querySelector(".trend-row[data-active] .trend-marker"),
  ).toBeTruthy();
  expect(host.querySelector('.trend-scroll [role="tooltip"]')).toBeNull();
  await key("Escape");
  expect(tooltipText()).toBeUndefined();
  expect(host.querySelector(".trend-row[data-active]")).toBeNull();
});
it("centres flat curves, breaks the path at nulls and supports signed Float64 extrema", () => {
  expect(trendLine([Number.MAX_VALUE], 200, 60).points).toEqual([
    { x: 100, y: 30 },
  ]);
  const { points, path } = trendLine(
    [-Number.MAX_VALUE, 0, null, Number.MAX_VALUE],
    200,
    60,
  );
  expect(points.map((p) => p.y)).toEqual([55, 30, NaN, 5]);
  expect(path.match(/M/g)).toHaveLength(2);
});

it("gives each KPI its own persistent header above the interactive sparkline", async () => {
  await act(async () =>
    root.render(
      createElement(TrendPlot, {
        ...props,
        spec: {
          ...props.spec,
          kind: "sparkline",
          showLabels: true,
          kpi: { enabled: true },
        },
      }),
    ),
  );
  const headers = host.querySelectorAll(".trend-kpi");
  expect(headers).toHaveLength(2);
  expect(headers[0].textContent).toContain("Север");
  expect(headers[0].textContent).toContain("II → III");
  expect(headers[1].textContent).toContain("Юг");
  expect(host.querySelector(".trend-latest")).toBeNull();
  await key("End");
  expect(tooltipText()).toBe("IIIСеверпусто");
  expect(host.querySelectorAll(".trend-kpi")).toHaveLength(2);
});

it("keeps a densely populated row visible at subpixel column widths", async () => {
  const data: [string, number][] = Array.from({ length: 600 }, (_, i) => [
    String(i),
    i,
  ]);
  await act(async () =>
    root.render(
      createElement(MatrixPlot, {
        ...props,
        series: [{ name: "Измерение", data }],
      }),
    ),
  );
  const cell = host.querySelector(".matrix-column rect")!;
  expect(Number(cell.getAttribute("width"))).toBeLessThan(1);
  expect(Number(cell.getAttribute("height"))).toBeGreaterThan(12);
});

it.each(["sparkline", "heatmap"] as const)(
  "retargets the existing %s focus overlay while pointer scrubbing and snaps it on a keyboard command",
  async (kind) => {
    await act(async () =>
      root.render(
        createElement(kind === "heatmap" ? MatrixPlot : TrendPlot, {
          ...props,
          spec: { ...props.spec, kind },
        }),
      ),
    );
    const svg = host.querySelector("svg")!;
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 500, 300),
    );
    const mark = kind === "heatmap" ? ".matrix-focus" : ".trend-marker";
    const gotoPoint = async (index: number) => {
      const cell = host
        .querySelectorAll(".matrix-column")
        [index]?.querySelector("rect");
      const x = cell
        ? Number(cell.getAttribute("x")) +
          Number(cell.getAttribute("width")) / 2
        : 5 + 245 * index;
      const y = cell
        ? Number(cell.getAttribute("y")) +
          Number(cell.getAttribute("height")) / 2
        : 30;
      await act(async () => {
        svg.dispatchEvent(
          new MouseEvent("pointermove", {
            bubbles: true,
            clientX: x,
            clientY: y,
          }),
        );
      });
    };
    await gotoPoint(0);
    const overlay = host.querySelector<SVGGraphicsElement>(mark)!;
    const initial = overlay.style.transform;
    await gotoPoint(1);
    expect(host.querySelector(mark)).toBe(overlay);
    expect(overlay.style.transform).not.toBe(initial);
    expect(overlay.closest("[data-pointer]")).toBeTruthy();
    expect(tooltipText()).toContain("0 шт.");
    await key("Home");
    expect(overlay.closest("[data-pointer]")).toBeNull();
    expect(
      host.querySelector('[role="tooltip"]')?.hasAttribute("data-motion"),
    ).toBe(false);
    expect(overlay.style.transform).toBe(initial);
    expect(tooltipText()).toContain("−30 шт.");
  },
);

it("multiplies tile intensity by style opacity and preserves missing tiles", async () => {
  await act(async () =>
    root.render(
      createElement(MatrixPlot, {
        ...props,
        series: [
          {
            ...props.series[0],
            seriesStyle: {
              color: "#336699",
              borderColor: "#222222",
              borderWidth: 2,
              opacity: 0.5,
            },
            pointStyles: [
              undefined,
              {
                color: "#ee9933",
                opacity: 0.25,
                borderColor: "#113355",
                borderStyle: "dotted",
                pattern: "dots",
              },
            ],
          },
        ],
      }),
    ),
  );
  const [low, high, missing] = host.querySelectorAll(".matrix-column rect");
  expect(low.getAttribute("fill")).toBe("#336699");
  expect(low.getAttribute("fill-opacity")).toBe("0.1");
  expect(high.getAttribute("fill")).toBe(
    `url(#${host.querySelector("pattern")!.id})`,
  );
  expect(high.getAttribute("stroke")).toBe("#113355");
  expect(high.getAttribute("stroke-dasharray")).toBe("1 3");
  expect(high.getAttribute("fill-opacity")).toBe("0.25");
  expect(missing.getAttribute("fill")).toBe("none");
  expect(missing.getAttribute("stroke")).toBe("currentColor");
  await key("ArrowRight");
  expect(
    host.querySelector<HTMLElement>(".chart-tooltip-swatch")?.style
      .backgroundColor,
  ).toBe("rgb(238, 153, 51)");
});

it("styles an incoming sparkline segment and marker while sharing its geometry with keyboard focus", async () => {
  await act(async () =>
    root.render(
      createElement(TrendPlot, {
        ...props,
        spec: { ...props.spec, kind: "sparkline" },
        series: [
          {
            name: "Север",
            data: [
              ["A", 0],
              ["B", 2],
              ["C", 1],
              ["D", null],
              ["E", 3],
            ],
            seriesStyle: { color: "#336699" },
            pointStyles: [
              undefined,
              {
                color: "#ee9933",
                pattern: "dots",
                borderColor: "#3300aa",
                borderStyle: "dashed",
                borderWidth: 2,
                opacity: 0.5,
              },
            ],
          },
        ],
      }),
    ),
  );
  const lines = host.querySelectorAll(".trend-context .trend-line");
  expect(lines).toHaveLength(2);
  const pattern = `url(#${host.querySelector("pattern")!.id})`;
  expect(lines[0].getAttribute("stroke")).toBe(pattern);
  expect(lines[0].getAttribute("stroke-dasharray")).toBe("5 3");
  expect(lines[0].hasAttribute("pathLength")).toBe(false);
  expect(lines[0].previousElementSibling?.getAttribute("stroke")).toBe(
    "#3300aa",
  );
  expect(lines[1].getAttribute("stroke")).toBe("#336699");
  const [matched, single] = host.querySelectorAll(".trend-context circle");
  expect(matched.getAttribute("fill")).toBe(pattern);
  expect(single.getAttribute("fill")).toBe("#336699");
  await key("ArrowRight");
  expect(host.querySelector("use")?.getAttribute("href")).toBe(
    `#${lines[0].parentElement!.id}`,
  );
  expect(
    host.querySelector(".trend-marker circle:last-child")?.getAttribute("fill"),
  ).toBe(pattern);
  expect(
    host.querySelector<HTMLElement>(".chart-tooltip-swatch")?.style
      .backgroundColor,
  ).toBe("rgb(238, 153, 51)");
  await key("ArrowRight");
  await key("ArrowRight");
  expect(tooltipText()).toContain("—");
  expect(host.querySelector(".trend-marker")).toBeNull();
});

it("keeps a legacy sparkline and isolated marks in its series color while inspection uses the table color", async () => {
  await act(async () =>
    root.render(
      createElement(TrendPlot, {
        ...props,
        spec: { ...props.spec, kind: "sparkline" },
        series: [
          {
            name: "Север",
            data: [
              ["A", 0],
              ["B", 2],
              ["C", null],
              ["D", 1],
            ],
            displayData: [
              { x: "A", value: "0", color: "#ee9933" },
              { x: "B", value: "2" },
              { x: "C", value: "—" },
              { x: "D", value: "1", color: "#ee9933" },
            ],
          },
        ],
      }),
    ),
  );
  const line = host.querySelector(".trend-line")!;
  expect(line.getAttribute("stroke")).toBe(props.colors[0]);
  expect(line.getAttribute("pathLength")).toBe("1");
  expect(
    host.querySelector(".trend-context circle")?.getAttribute("fill"),
  ).toBe(props.colors[0]);
  await key("End");
  expect(
    host.querySelector(".trend-marker circle:last-child")?.getAttribute("fill"),
  ).toBe("#ee9933");
});
