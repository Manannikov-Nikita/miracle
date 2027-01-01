import { JSDOM } from "jsdom";
import JSZip from "jszip";
import { afterEach, expect, it, vi } from "vitest";
import type { Board, BoardNode, ChartSpec } from "../src/shared/types";
import { createTableSpec } from "../src/shared/tableModel";
import { createFunctionPlot } from "../src/shared/function-plot";
import { buildPresentationPowerPoint } from "../src/client/board/presentation-powerpoint";
import { captureSlide } from "../src/client/board/presentation-export";

vi.mock("../src/client/board/presentation-export", () => ({
  captureSlide: vi.fn(),
}));

const source: Board = {
  id: "deck",
  name: "Доли",
  revision: 1,
  updatedAt: "",
  document: {
    schemaVersion: 1,
    kind: "presentation",
    slides: [{ id: "slide", title: "Конверсия", background: "#ffffff" }],
    nodes: [],
    edges: [],
  },
};

function chart(options: Partial<ChartSpec>, id = "metric"): BoardNode {
  return {
    id,
    type: "artifact",
    slideId: "slide",
    position: { x: 120, y: 80 },
    width: 720,
    height: 360,
    data: {
      kind: "result",
      title: "Оплаты",
      view: "chart",
      resultSetId: "split",
      chart: {
        kind: "bar",
        x: "month",
        y: ["rate"],
        series: "segment",
        showLabels: true,
        legend: true,
        ...options,
      },
    },
  };
}

const columns = [
  { id: "month", name: "Месяц", type: "String" },
  { id: "rate", name: "Конверсия", type: "Float64" },
  { id: "segment", name: "Сегмент", type: "String" },
];

function prepare(nodes: BoardNode[]) {
  vi.stubGlobal("fetch", async (path: string) =>
    Response.json(
      path.endsWith("/table")
        ? {
            rows: [
              ["Май", 0.1234, "A"],
              ["Май", 0, "B"],
              ["Июнь", 0.174, "B"],
              ["Июль", 0.226, "A"],
              ["Июль", 0.387, "B"],
            ],
          }
        : { id: "split", columns },
    ),
  );
  return buildPresentationPowerPoint({
    ...source,
    document: { ...source.document, nodes },
  });
}

async function archive(...nodes: BoardNode[]) {
  const writer = await prepare(nodes);
  return JSZip.loadAsync(await writer.write({ outputType: "nodebuffer" }));
}

const windows: JSDOM[] = [];
afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function xml(file: JSZip.JSZipObject) {
  const dom = new JSDOM(await file.async("string"), {
    contentType: "text/xml",
  });
  windows.push(dom);
  return dom.window.document;
}

const elements = (parent: Document | Element, name: string) =>
  Array.from(parent.getElementsByTagNameNS("*", name));
const text = (parent: Document | Element, name: string) =>
  elements(parent, name).map((child) => child.textContent);

it.each(["bar", "line", "area"] as const)(
  "aligns sparse %s series in both the editable workbook and the chart cache",
  async (kind) => {
    const zip = await archive(chart({ kind, numberFormat: "percent" }));
    const plot = await xml(zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0]);
    const series = elements(plot, "ser");
    expect(elements(plot, "legend")).toHaveLength(1);
    expect(text(elements(plot, "valAx")[0], "t")).toContain("Конверсия");
    expect(series.map((item) => text(elements(item, "tx")[0], "v")[0])).toEqual(
      ["A", "B"],
    );
    for (const item of series) {
      expect(text(elements(item, "cat")[0], "v")).toEqual([
        "Май",
        "Июнь",
        "Июль",
      ]);
      expect(text(elements(item, "cat")[0], "f")).toEqual(["Sheet1!$A$2:$A$4"]);
    }
    expect(text(elements(series[0], "val")[0], "v")).toEqual([
      "0.1234",
      "",
      "0.226",
    ]);
    expect(text(elements(series[1], "val")[0], "v")).toEqual([
      "0",
      "0.174",
      "0.387",
    ]);
    expect(elements(plot, "dispBlanksAs")[0].getAttribute("val")).toBe("gap");
    const workbook = await JSZip.loadAsync(
      await zip.file(/\.xlsx$/)[0].async("uint8array"),
    );
    const sheet = await xml(workbook.file("xl/worksheets/sheet1.xml")!);
    const strings = text(
      await xml(workbook.file("xl/sharedStrings.xml")!),
      "t",
    );
    const values = elements(sheet, "row")
      .slice(1)
      .map((row) =>
        elements(row, "c").map((cell) =>
          cell.getAttribute("t") === "s"
            ? strings[Number(cell.textContent)]
            : cell.textContent,
        ),
      );
    expect(values).toEqual([
      ["Май", "0.1234", "0"],
      ["Июнь", "", "0.174"],
      ["Июль", "0.226", "0.387"],
    ]);
  },
);

it.each([
  { split: false, headers: ["Конверсия"] },
  { split: true, headers: ["Column1 (2)", "Column1 (3)"] },
])(
  "keeps the series cache and nonempty XLSX headers aligned with split=$split",
  async ({ split, headers }) => {
    const item = chart({ series: split ? "segment" : undefined });
    item.data.table = {
      ...createTableSpec(columns),
      filters: split ? [] : [{ column: "segment", op: "eq", value: "A" }],
      columns: {
        segment: {
          mappings: ["A", "B"].map((value) => ({ value, text: "Column1" })),
        },
      },
    };
    const zip = await archive(item);
    const plot = await xml(zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0]);
    expect(elements(plot, "legend")).toHaveLength(split ? 1 : 0);
    expect(
      elements(plot, "ser").map((s) => text(elements(s, "tx")[0], "v")[0]),
    ).toEqual(headers);
    const workbook = await JSZip.loadAsync(
      await zip.file(/\.xlsx$/)[0].async("uint8array"),
    );
    const table = await xml(workbook.file("xl/tables/table1.xml")!);
    expect(
      elements(table, "tableColumn").map((col) => col.getAttribute("name")),
    ).toEqual(["Column1", ...headers]);
  },
);

it("keeps plain palette assignments editable and excludes inactive colors", async () => {
  const zip = await archive(
    chart({
      palette: "cool",
      seriesStyles: {
        '["rate","segment","A"]': { color: "#123456" },
        '["rate","segment","B"]': { color: "#BFA8EF" },
      },
    }),
  );
  const plot = await xml(zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0]);
  expect(
    elements(plot, "ser").map((item) =>
      elements(item, "srgbClr")[0].getAttribute("val")?.toLowerCase(),
    ),
  ).toEqual(["75b9f2", "bfa8ef"]);
});

it("keeps ordinary and stacked line charts distinct across a mixed deck", async () => {
  const zip = await archive(
    chart({ kind: "line" }, "first"),
    chart({ kind: "bar" }, "middle"),
    chart({ kind: "line", stacked: true }, "last"),
  );
  const files = zip
    .file(/^ppt\/charts\/chart\d+\.xml$/)
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  const charts = await Promise.all(files.map(xml));
  expect(
    charts.map((plot) => elements(plot, "grouping")[0]?.getAttribute("val")),
  ).toEqual(["standard", "clustered", "stacked"]);
});

it.each([
  ["percent", "0.##%"],
  ["percent100", '0.##"%"'],
  ["decimal", "#,##0.##"],
] as const)(
  "uses the %s format on the axis and on the data labels",
  async (numberFormat, code) => {
    const zip = await archive(chart({ numberFormat }));
    const plot = await xml(zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0]);
    for (const scope of [
      ...elements(plot, "dLbls"),
      ...elements(plot, "valAx"),
    ]) {
      const format = elements(scope, "numFmt")[0];
      expect(format.getAttribute("formatCode")).toBe(code);
      expect(format.getAttribute("sourceLinked")).toBe("0");
    }
    expect(text(plot, "formatCode")).toEqual([code, code]);
  },
);

it("preserves explicit axis precision, units, scale and limits", async () => {
  const zip = await archive(
    chart({
      numberFormat: "decimal",
      axisSettings: {
        left: {
          min: 0,
          max: 1e7,
          step: 1e6,
          scale: "million",
          decimals: 2,
          unit: "₽ & <шт>",
        },
      },
    }),
  );
  const plot = await xml(zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0]);
  const axis = elements(plot, "valAx")[0];
  const code = '#,##0.00,," млн ₽ & <шт>"';
  expect(elements(axis, "numFmt")[0].getAttribute("formatCode")).toBe(code);
  expect(text(plot, "formatCode")).toEqual([code, code]);
  expect(elements(axis, "min")[0].getAttribute("val")).toBe("0");
  expect(elements(axis, "max")[0].getAttribute("val")).toBe("10000000");
  expect(elements(axis, "majorUnit")[0].getAttribute("val")).toBe("1000000");
});

it("refuses to substitute another column for a missing metric", async () => {
  await expect(prepare([chart({ y: ["missing"] })])).rejects.toThrow(
    /Конверсия.*Оплаты/,
  );
});

it("keeps a native chart when the stored label column is inactive", async () => {
  const zip = await archive(chart({ labelColumn: "segment", showLabels: false }));
  const plot = await xml(zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0]);
  expect(elements(plot, "barChart")).toHaveLength(1);
  expect(elements(plot, "showVal").every((el) => el.getAttribute("val") !== "1")).toBe(true);
});

it("inherits the percentage scale and precision of the metric column", async () => {
  const item = chart({ numberFormat: "percent" });
  item.data.table = {
    ...createTableSpec(columns),
    columns: { rate: { format: "percent100", decimals: 3 } },
  };
  const zip = await archive(item);
  const plot = await xml(zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0]);
  expect(text(plot, "formatCode")).toEqual(['0.000"%"', '0.000"%"']);
});

it("labels histogram intervals separately from their frequency", async () => {
  const zip = await archive(
    chart({
      kind: "histogram",
      x: "rate",
      y: [],
      series: undefined,
      numberFormat: "percent",
      binCount: 2,
    }),
  );
  const plot = await xml(zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0]);
  const labels = text(elements(plot, "cat")[0], "v");
  expect(elements(plot, "legend")).toHaveLength(0);
  expect(labels).toEqual(["[0%; 19,35%)", "[19,35%; 38,7%]"]);
  expect(text(plot, "formatCode")).toEqual(["#,##0"]);
  expect(text(plot, "t")).toEqual(
    expect.arrayContaining(["Частота", "Конверсия"]),
  );
});

it("applies the local surface to an editable chart and uses matching axis ink", async () => {
  const item = chart({
    surface: { mode: "solid", color: "#171717", padding: 18, radius: 16 },
  });
  const zip = await archive(item);
  const plot = await xml(zip.file(/^ppt\/charts\/chart\d+\.xml$/)[0]);
  const slide = await xml(zip.file("ppt/slides/slide1.xml")!);
  expect(
    elements(slide, "srgbClr").map((el) => el.getAttribute("val")),
  ).toContain("171717");
  expect(elements(slide, "prstGeom")[0].getAttribute("prst")).toBe("roundRect");
  expect(
    elements(plot, "srgbClr").map((el) =>
      el.getAttribute("val")?.toLowerCase(),
    ),
  ).toContain("a9adb1");
});

it.each([
  { kind: "function-plot" },
  { kind: "heatmap" },
  { kind: "line", labelColumn: "segment" },
  { kind: "line", analysis: { aggregate: "avg" } },
  { kind: "line", analysis: { month: true } },
  { kind: "line", analysis: { filter: { column: "segment", value: "A" } } },
  { kind: "line", analysis: { metricAggregates: { rate: "median" } } },
  { kind: "line", analysis: { formulas: {
    "calc:share": { name: "Доля", expression: "sum(rate)/count(*)" },
  } } },
  {
    kind: "bar",
    seriesStyles: {
      '["rate","segment","A"]': { color: "#123456", borderWidth: 3 },
    },
  },
  { kind: "sparkline", kpi: { enabled: true } },
  { kind: "bar", stacked: true, stackMode: "percent" },
] as const)(
  "provides parent surfaces for $kind snapshots without unrelated siblings",
  async (spec) => {
    const dom = new JSDOM();
    windows.push(dom);
    vi.stubGlobal("document", dom.window.document);
    const canvas = dom.window.document.createElement("canvas");
    vi.spyOn(
      dom.window.HTMLCanvasElement.prototype,
      "getContext",
    ).mockReturnValue({
      drawImage: vi.fn(),
      canvas,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(canvas, "toDataURL").mockReturnValue("data:image/png;base64,AAAA");
    vi.mocked(captureSlide).mockReset().mockResolvedValue(canvas);
    const item: BoardNode = spec.kind === "function-plot"
      ? {
          ...chart({}),
          data: { kind: "function-plot", functionPlot: createFunctionPlot(), title: "Синусоида" },
        }
      : chart({
          ...spec,
          ...("analysis" in spec && "formulas" in spec.analysis && { y: ["calc:share"] }),
          surface: { mode: "auto" },
        });
    const frame = (
      id: string,
      childIds: string[],
      background: string,
    ): BoardNode => ({
      ...item,
      id,
      data: {
        kind: "frame",
        title: id,
        frame: { childIds, layout: "free", gap: 0, padding: 0, background },
      },
    });
    const original = [
      frame("outer", ["inner"], "#eeeeee"),
      frame("inner", ["metric", "other"], "#111111"),
      chart({}, "other"),
      item,
    ];
    if (spec.kind === "function-plot") {
      const zip = await archive(...original);
      const page = await xml(zip.file("ppt/slides/slide1.xml")!);
      expect(elements(page, "pic")).toHaveLength(1);
      expect(elements(page, "pic")[0].outerHTML).toContain("Синусоида");
    } else await prepare(original);
    expect(captureSlide).toHaveBeenCalledOnce();
    const [snapshot, slide, mode] = vi.mocked(captureSlide).mock.calls[0];
    expect(mode).toBe(spec.kind === "function-plot" ? "transparent-plot" : "slide");
    expect(slide.background).toBe("#ffffff");
    expect(snapshot.document.nodes).toEqual([
      original[0],
      frame("inner", ["metric"], "#111111"),
      item,
    ]);
    expect(original[1].data.frame).toMatchObject({
      childIds: ["metric", "other"],
    });
  },
);
