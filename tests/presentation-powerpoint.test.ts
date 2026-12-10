import { afterEach, expect, it, vi } from "vitest";
import JSZip from "jszip";
import { JSDOM } from "jsdom";
import { SHAPE_OPTIONS } from "../src/shared/shapes";
import type { Board, BoardNode } from "../src/shared/types";
import { buildPresentationPowerPoint } from "../src/client/board/presentation-powerpoint";

const node = (id: string, data: BoardNode["data"]): BoardNode => ({
  id,
  slideId: "first",
  type: "artifact",
  position: { x: 120, y: 240 },
  width: 360,
  height: 180,
  data,
});
const board: Board = {
  id: "deck",
  name: "Экспорт",
  revision: 1,
  updatedAt: "",
  document: {
    schemaVersion: 1,
    kind: "presentation",
    slides: [
      {
        id: "first",
        title: "Первый",
        background: "#ffffff",
        speakerNotes: "Проверить текущий квартал",
      },
      {
        id: "hidden",
        skipped: true,
        title: "Скрытый",
        background: "#123456",
        speakerNotes: "Секретные заметки",
      },
    ],
    nodes: [
      node("text", {
        kind: "text",
        title: "Заголовок",
        text: "Изменяемый текст",
        textStyle: { bold: true, fontSize: 40 },
      }),
      node("panel", {
        kind: "frame",
        title: "Подложка",
        frame: {
          background: "#ffffff",
          cornerRadius: 26,
          layout: "free",
          padding: 0,
          gap: 0,
          childIds: [],
        },
      }),
      node("shape", {
        kind: "shape",
        title: "Фигура",
        shape: { type: "diamond", rotation: 30 },
      }),
      node("chart", {
        kind: "result",
        title: "Продажи",
        resultSetId: "data",
        view: "chart",
        chart: {
          kind: "bar",
          x: "month",
          y: ["sales"],
          legend: true,
          customPalette: { id: "local", name: "Продажи", colors: ["#123ABC"] },
        },
      }),
      node("table", {
        kind: "result",
        title: "Строки",
        resultSetId: "data",
        view: "table",
      }),
      {
        ...node("hidden", {
          kind: "text",
          title: "Скрытый",
          text: "Запасной материал",
        }),
        slideId: "hidden",
      },
    ],
    edges: [],
  },
};
afterEach(() => vi.unstubAllGlobals());

it("writes a portable 16:9 PPTX with native charts, tables, geometry, editable text and speaker notes", async () => {
  vi.stubGlobal("fetch", async (path: string) =>
    Response.json(
      path.endsWith("/table")
        ? {
            rows: [
              ["Январь", 20],
              ["Февраль", 35],
            ],
          }
        : {
            id: "data",
            columns: [
              { id: "month", name: "Месяц", type: "String" },
              { id: "sales", name: "Продажи", type: "Int32" },
            ],
          },
    ),
  );
  const deck = await buildPresentationPowerPoint(board);
  const bytes = await deck.write({ outputType: "nodebuffer" });
  const zip = await JSZip.loadAsync(bytes);
  const xml = (path: string) => zip.file(path)!.async("string");
  async function checkXmlParts(archive: JSZip) {
    for (const [path, part] of Object.entries(archive.files)) {
      if (/\.(xml|rels)$/.test(path)) {
        const document = new JSDOM(await part.async("string"), {
          contentType: "text/xml",
        });
        document.window.close();
      } else if (path.endsWith(".xlsx")) {
        await checkXmlParts(
          await JSZip.loadAsync(await part.async("uint8array")),
        );
      }
    }
  }
  await checkXmlParts(zip);
  expect(zip.file("ppt/slides/slide2.xml")).toBeNull();
  const slide = await xml("ppt/slides/slide1.xml");
  expect(slide).toContain("Изменяемый текст");
  expect(slide).toContain('typeface="Arial"');
  expect(slide).toContain('name="adj" fmla="val 14444"'); // 26px / 180px short edge.
  expect(await xml("ppt/charts/chart1.xml")).toContain('sz="1200"');
  expect(slide).toContain('<a:off x="914400" y="1828800"');
  expect(slide).toContain('prst="diamond"');
  expect(slide).toContain('rot="1800000"');
  expect(slide).toContain("<a:tbl>");
  expect(slide).toContain("Февраль");
  expect(slide).not.toContain("Запасной материал");
  expect(await xml("ppt/notesSlides/notesSlide1.xml")).toContain(
    "Проверить текущий квартал",
  );
  expect(await xml("ppt/charts/chart1.xml")).toContain("<c:barChart>");
  expect(await xml("ppt/charts/chart1.xml")).toContain("Февраль");
  expect(await xml("ppt/charts/chart1.xml")).toContain(
    '<a:srgbClr val="123ABC"',
  );
  expect(
    Object.keys(zip.files).some(
      (p) => p.startsWith("ppt/embeddings/") && p.endsWith(".xlsx"),
    ),
  ).toBe(true);
});

it("rejects decks with no included slides", async () => {
  await expect(
    buildPresentationPowerPoint({
      ...board,
      document: {
        ...board.document,
        slides: board.document.slides!.map((s) => ({ ...s, skipped: true })),
      },
    }),
  ).rejects.toThrow("Нет слайдов");
});

it("keeps sparse stacked bar segments aligned by date in the editable chart", async () => {
  vi.stubGlobal("fetch", async (path: string) =>
    Response.json(
      path.endsWith("/table")
        ? {
            rows: [
              ["2026-12-02", 14, "pending"],
              ["2026-12-01", 3, "paid"],
              ["2026-12-03", 8, "paid"],
              ["2026-12-01", 2, "paid"],
              ["2026-12-02", -1, "pending"],
            ],
          }
        : {
            id: "status-data",
            columns: [
              { id: "day", name: "Дата", type: "String" },
              { id: "sales", name: "Продажи", type: "Int32" },
              { id: "status", name: "Статус", type: "String" },
            ],
          },
    ),
  );
  const deck = await buildPresentationPowerPoint({
    ...board,
    document: {
      ...board.document,
      nodes: [
        node("status-chart", {
          kind: "result",
          title: "Оплаты по датам",
          resultSetId: "status-data",
          view: "chart",
          chart: {
            kind: "bar",
            x: "day",
            y: ["sales"],
            legend: true,
            series: "status",
            sort: "asc",
            stacked: true,
          },
        }),
      ],
    },
  });
  const zip = await JSZip.loadAsync(
    await deck.write({ outputType: "nodebuffer" }),
  );
  const [chart] = zip.file(/^ppt\/charts\/chart\d+\.xml$/);
  expect(chart).toBeDefined();
  const xml = await chart.async("string");
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  try {
    const elements = (parent: Document | Element, name: string) => [
      ...parent.getElementsByTagNameNS("*", name),
    ];
    const bar = elements(dom.window.document, "barChart")[0];
    expect(elements(bar, "grouping")[0].getAttribute("val")).toBe("stacked");
    const dates = ["2026-12-01", "2026-12-02", "2026-12-03"];
    const byStatus = Object.fromEntries(
      elements(bar, "ser").map((series) => {
        const read = (section: string) =>
          elements(elements(series, section)[0], "v").map(
            (value) => value.textContent,
          );
        return [read("tx")[0], { dates: read("cat"), values: read("val") }];
      }),
    );
    expect(byStatus).toEqual({
      "Продажи · paid": { dates, values: ["5", "", "8"] },
      "Продажи · pending": { dates, values: ["", "13", ""] },
    });
  } finally {
    dom.window.close();
  }
});

it("preserves every native shape kind and the endpoint orientation of a line", async () => {
  const shapeNodes = SHAPE_OPTIONS.map(({ type }) =>
    node(type, {
      kind: "shape",
      title: type,
      shape: { type, lineDirection: "diagonal-up", lineEnd: "arrow" },
    }),
  );
  const result = await buildPresentationPowerPoint({
    ...board,
    document: { ...board.document, nodes: shapeNodes },
  });
  const zip = await JSZip.loadAsync(
    await result.write({ outputType: "nodebuffer" }),
  );
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  for (const name of [
    "rect",
    "roundRect",
    "ellipse",
    "triangle",
    "diamond",
    "hexagon",
    "rightArrow",
    "line",
  ]) {
    expect(xml).toContain('prst="' + name + '"');
  }
  expect(xml).toContain('type="triangle"');
});

it.each([
  {
    type: "rectangle",
    width: 360,
    height: 180,
    radius: 25.25,
    preset: "roundRect",
    adjustment: "val 25250",
  },
  {
    type: "rounded-rectangle",
    width: 180,
    height: 360,
    radius: 50,
    preset: "roundRect",
    adjustment: "val 50000",
  },
  {
    type: "rounded-rectangle",
    width: 360,
    height: 180,
    radius: undefined,
    preset: "roundRect",
    adjustment: "val 16000",
  },
  {
    type: "rectangle",
    width: 360,
    height: 180,
    radius: 0,
    preset: "rect",
    adjustment: null,
  },
  {
    type: "rounded-rectangle",
    width: 180,
    height: 360,
    radius: 0,
    preset: "rect",
    adjustment: null,
  },
] as const)(
  "writes $type ($width × $height, radius $radius) with the matching native geometry",
  async ({ type, width, height, radius, preset, adjustment }) => {
    const shape = node("shape", {
      kind: "shape",
      title: "Фигура",
      shape: { type, cornerRadius: radius },
    });
    const deck = await buildPresentationPowerPoint({
      ...board,
      document: { ...board.document, nodes: [{ ...shape, width, height }] },
    });
    const zip = await JSZip.loadAsync(
      await deck.write({ outputType: "nodebuffer" }),
    );
    const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
    const dom = new JSDOM(xml, { contentType: "text/xml" });
    try {
      const [geometry] = dom.window.document.getElementsByTagNameNS(
        "*",
        "prstGeom",
      );
      expect(geometry.getAttribute("prst")).toBe(preset);
      const guide = geometry.getElementsByTagNameNS("*", "gd")[0];
      expect(guide?.getAttribute("name") ?? null).toBe(
        adjustment === null ? null : "adj",
      );
      expect(guide?.getAttribute("fmla") ?? null).toBe(adjustment);
    } finally {
      dom.window.close();
    }
  },
);
