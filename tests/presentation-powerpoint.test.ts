import { afterEach, expect, it, vi } from "vitest";
import JSZip from "jszip";
import { JSDOM } from "jsdom";
import { SHAPE_OPTIONS } from "../src/shared/shapes";
import { createTableSpec } from "../src/shared/tableModel";
import { createEmptyVisualTable } from "../src/shared/visual-table";
import type { Board, BoardNode } from "../src/shared/types";
import {
  buildPresentationPowerPoint,
  exportPresentationPowerPoint,
} from "../src/client/board/presentation-powerpoint";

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
        rotation: 45,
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
              ["Январь", 20, true, null],
              ["Февраль", 35, false, null],
            ],
          }
        : {
            id: "data",
            columns: [
              { id: "month", name: "Месяц", type: "String" },
              { id: "sales", name: "Продажи", type: "Int32" },
              { id: "paid", name: "Оплачено", type: "Bool" },
              { id: "note", name: "Примечание", type: "String" },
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
  expect(slide).toContain('rot="2700000"');
  expect(slide).toContain('typeface="Arial"');
  expect(slide).toContain('name="adj" fmla="val 14444"'); // 26px / 180px short edge.
  expect(await xml("ppt/charts/chart1.xml")).toContain('sz="1200"');
  expect(slide).toContain('<a:off x="914400" y="1828800"');
  expect(slide).toContain('prst="diamond"');
  expect(slide).toContain('rot="1800000"');
  expect(slide).toContain("<a:tbl>");
  expect(slide).toContain("☑");
  expect(slide).toContain("☐");
  expect(slide).not.toContain("—");
  expect(slide).toContain('<a:srgbClr val="DBEAFE"');
  // Two data rows plus the header occupy 84px of the 180px card.
  expect(slide).toContain('<a:ext cx="2743200" cy="640080"/>');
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

it("preserves widescreen dimensions with independent legacy and current pixel scales", async () => {
  const render = async (size: { width?: number; height?: number }) => {
    const slide = { ...board.document.slides![0], ...size };
    const deck = await buildPresentationPowerPoint({
      ...board,
      document: { ...board.document, slides: [slide], nodes: [board.document.nodes[0]] },
    });
    const zip = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
    const xml = await zip.file("ppt/presentation.xml")!.async("string");
    expect(xml).toContain('<p:sldSz cx="12192000" cy="6858000"/>');
    return zip.file("ppt/slides/slide1.xml")!.async("string");
  };
  const [legacy, current] = await Promise.all([
    render({}),
    render({ width: 1280, height: 720 }),
  ]);
  expect(legacy).toContain('<a:off x="914400" y="1828800"');
  expect(current).toContain('<a:off x="1143000" y="2286000"');
  expect(legacy).toContain('sz="2400"');
  expect(current).toContain('sz="3000"');
});

it("exports portrait page geometry and explains incompatible mixed page sizes", async () => {
  const [first, skipped] = board.document.slides!;
  const portrait = { ...first, width: 720, height: 1280 };
  const document = { ...board.document, slides: [portrait, skipped], nodes: [] };
  const deck = await buildPresentationPowerPoint({ ...board, document });
  const zip = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
  const xml = await zip.file("ppt/presentation.xml")!.async("string");
  expect(xml).toContain('<p:sldSz cx="6858000" cy="12192000"/>');
  await expect(buildPresentationPowerPoint({
    ...board,
    document: { ...document, slides: [portrait, { ...skipped, skipped: false }] },
  })).rejects.toThrow("HTML или PDF");
});

it("rotates the native PowerPoint picture around the original cropped frame", async () => {
  const picture = node("photo", {
    kind: "image",
    title: "Лес",
    rotation: 37.5,
    image: {
      id: "a".repeat(64),
      name: "forest.png",
      mimeType: "image/png",
      size: 42,
      crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
    },
  });
  const drawImage = vi.fn();
  vi.stubGlobal("Image", class {
    naturalWidth = 720;
    naturalHeight = 360;
    async decode() {}
  });
  vi.stubGlobal("document", {
    createElement: () => ({
      getContext: () => ({ scale: vi.fn(), drawImage }),
      toDataURL: () => "data:image/png;base64,AAAA",
    }),
  });
  const deck = await buildPresentationPowerPoint({
    ...board,
    document: { ...board.document, nodes: [picture] },
  });
  expect(drawImage).toHaveBeenCalledWith(
    expect.anything(), 180, 90, 360, 180, 0, 0, 360, 180,
  );
  const zip = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  expect(xml).toContain("<p:pic>");
  expect(xml).toContain('rot="2250000"');
  expect(xml).toContain('<a:off x="914400" y="1828800"');
  expect(xml).toContain('<a:ext cx="2743200" cy="1371600"');
});

const emuPerPixel = 914400 / 120;
it.each([
  { count: 2, heights: [28, 76, 76] },
  { count: 0, heights: [28] },
  { count: 12, heights: [28, 30.4, 30.4, 30.4, 30.4, 30.4] },
])(
  "fills resized native tables with $count data rows below a fixed header",
  async ({ count, heights }) => {
    const id = "resized-" + count;
    const columns = [{ id: "n", name: "Номер", type: "Int32" }];
    vi.stubGlobal("fetch", async (path: string) =>
      Response.json(
        path.endsWith("/table")
          ? { rows: Array.from({ length: count }, (_, i) => [i]) }
          : { id, columns },
      ),
    );
    const table = node(id, {
      kind: "result",
      title: "Таблица",
      view: "table",
      resultSetId: id,
      tableFillHeight: true,
    });
    const deck = await buildPresentationPowerPoint({
      ...board,
      document: { ...board.document, nodes: [table] },
    });
    const zip = await JSZip.loadAsync(
      await deck.write({ outputType: "nodebuffer" }),
    );
    const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
    const actual = [...xml.matchAll(/<a:tr h="(\d+)">/g)].map(([, h]) =>
      Number(h),
    );
    expect(actual).toEqual(
      heights.map((height) => Math.round(height * emuPerPixel)),
    );
    expect(xml).toContain(
      `<a:ext cx="2743200" cy="${actual.reduce((sum, h) => sum + h, 0)}"/>`,
    );
  },
);

it.each([
  { headerRow: false, count: 2, heights: [60, 60, 60] },
  { headerRow: true, count: 2, heights: [28, 76, 76] },
  { headerRow: false, count: 0, heights: [180] },
])("fills a resized manual table with headerRow=$headerRow and $count data rows", async ({ headerRow, count, heights }) => {
  const visualTable = createEmptyVisualTable();
  visualTable.headerRow = headerRow;
  visualTable.rows = visualTable.rows?.slice(0, count);
  vi.stubGlobal("fetch", async () => Response.json({
    rows: [["A", "", ""], ["B", "", ""]].slice(0, count),
  }));
  const table = node("resized-manual", {
    kind: "table", title: "", visualTable, tableFillHeight: true,
  });
  const deck = await buildPresentationPowerPoint({
    ...board, document: { ...board.document, nodes: [table] },
  });
  const zip = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  expect([...xml.matchAll(/<a:tr h="(\d+)">/g)].map(([, h]) => Number(h) / emuPerPixel))
    .toEqual(heights);
  expect(xml).toContain(`<a:ext cx="2743200" cy="${180 * emuPerPixel}"/>`);
});

it.each([false, true])(
  "keeps independent header and row typography and column alignment with tableFillHeight=%s",
  async (tableFillHeight) => {
    const id = "typography-" + tableFillHeight;
    const columns = [
      { id: "city", name: "Город", type: "String" },
      { id: "count", name: "Всего", type: "Int32" },
    ];
    vi.stubGlobal("fetch", async (path: string) =>
      Response.json(
        path.endsWith("/table")
          ? { rows: [["Тула", 2], ["Омск", 3], ["Казань", 4]] }
          : { id, columns },
      ),
    );
    const table = node(id, {
      kind: "result",
      title: "Города",
      view: "table",
      resultSetId: id,
      tableFillHeight,
      table: {
        ...createTableSpec(columns),
        columns: { count: { align: "right" } },
        appearance: {
          headerFontFamily: "serif",
          headerFontSize: 32,
          headerAlign: "center",
          rowFontFamily: "mono",
          rowFontSize: 24,
          rowAlign: "left",
        },
      },
    });
    const deck = await buildPresentationPowerPoint({
      ...board,
      document: { ...board.document, nodes: [table] },
    });
    const zip = await JSZip.loadAsync(
      await deck.write({ outputType: "nodebuffer" }),
    );
    const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
    const dom = new JSDOM(xml, { contentType: "text/xml" });
    try {
      const rows = [...dom.window.document.getElementsByTagNameNS("*", "tr")];
      const height = tableFillHeight ? 62.5 : 44;
      expect(
        rows.map((row) => Number(row.getAttribute("h")) / emuPerPixel),
      ).toEqual([55, height, height]);
      for (const [index, row] of rows.entries()) {
        const cells = [...row.getElementsByTagNameNS("*", "tc")];
        const align = cells.map((cell) =>
          cell.getElementsByTagNameNS("*", "pPr")[0].getAttribute("algn"),
        );
        expect(align).toEqual(index === 0 ? ["ctr", "ctr"] : ["l", "r"]);
        for (const cell of cells) {
          const run = cell.getElementsByTagNameNS("*", "rPr")[0];
          expect(run.getAttribute("sz")).toBe(index === 0 ? "1920" : "1440");
          const font = run.getElementsByTagNameNS("*", "latin")[0];
          expect(font.getAttribute("typeface")).toBe(
            index === 0 ? "Georgia" : "Courier New",
          );
        }
      }
    } finally {
      dom.window.close();
    }
  },
);

it.each([
  { striped: true, alternateBackground: "#efcdab", secondFill: "EFCDAB" },
  { striped: true, alternateBackground: undefined, secondFill: "EBEBEB" },
  { striped: false, alternateBackground: "#efcdab", secondFill: "FFFFFF" },
  { striped: true, secondFill: "222222", themeOnly: true },
])(
  "exports editable table colors, alternating rows and directional borders with $secondFill on the second row",
  async ({ striped, alternateBackground, secondFill, themeOnly }) => {
    const columns = [{ id: "city", name: "Город", type: "String" }];
    vi.stubGlobal("fetch", async (path: string) =>
      Response.json(
        path.endsWith("/table")
          ? { rows: [["Тула"], ["Самара"]] }
          : { id: "styled-result", columns },
      ),
    );
    const table = node("styled", {
      kind: "result",
      title: "Города",
      view: "table",
      resultSetId: "styled-result",
      table: {
        ...createTableSpec(columns),
        appearance: themeOnly
          ? { striped }
          : {
              headerColor: "#abcdef",
              headerBackground: "#112244",
              rowBackground: "#ffffff",
              rowColor: "#000000",
              striped,
              alternateBackground,
              horizontalLines: true,
              verticalLines: false,
            },
      },
    });
    const deck = await buildPresentationPowerPoint({
      ...board,
      document: {
        ...board.document,
        slides: [{ ...board.document.slides![0], background: "#101010" }],
        nodes: [table],
      },
    });
    const zip = await JSZip.loadAsync(
      await deck.write({ outputType: "nodebuffer" }),
    );
    const slide = await zip.file("ppt/slides/slide1.xml")!.async("string");
    const dom = new JSDOM(slide, { contentType: "text/xml" });
    try {
      const rows = [...dom.window.document.getElementsByTagNameNS("*", "tr")];
      expect(rows).toHaveLength(3);
      for (const [i, row] of rows.entries()) {
        const cell = row.getElementsByTagNameNS("*", "tcPr")[0];
        const fill = [...cell.children].find(
          (item) => item.localName === "solidFill",
        );
        expect(fill?.firstElementChild?.getAttribute("val")).toBe(
          [
            themeOnly ? "101010" : "112244",
            themeOnly ? "101010" : "FFFFFF",
            secondFill,
          ][i],
        );
        const text = row.getElementsByTagNameNS("*", "rPr")[0];
        expect(
          text.getElementsByTagNameNS("*", "srgbClr")[0].getAttribute("val"),
        ).toBe(
          (themeOnly ? ["A9ADB1", "EEEFF0"] : ["ABCDEF", "000000"])[
            i === 0 ? 0 : 1
          ],
        );
        for (const edge of ["lnL", "lnR", "lnT", "lnB"]) {
          const line = cell.getElementsByTagNameNS("*", edge)[0];
          expect(line.firstElementChild?.localName).toBe(
            !themeOnly && ["lnL", "lnR"].includes(edge)
              ? "noFill"
              : "solidFill",
          );
        }
      }
    } finally {
      dom.window.close();
    }
  },
);

it("exports a new manual table with an empty first row and an opaque slide-colored background", async () => {
  const visualTable = createEmptyVisualTable();
  vi.stubGlobal("fetch", async () => Response.json({
    rows: [["Омск", 1, 2], ["Тула", 3, 4]],
  }));
  const table = node("empty-captions", { kind: "table", title: "", visualTable });
  const deck = await buildPresentationPowerPoint({
    ...board,
    document: {
      ...board.document,
      slides: [{ ...board.document.slides![0], background: "#172942" }],
      nodes: [table],
    },
  });
  const zip = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  try {
    const rows = [...dom.window.document.getElementsByTagNameNS("*", "tr")];
    const cells = rows.map(row =>
      [...row.querySelectorAll("tc")].map(cell => cell.querySelector("t")?.textContent ?? ""),
    );
    expect(cells).toEqual([
      ["", "", ""],
      ["Омск", "1", "2"],
      ["Тула", "3", "4"],
    ]);
    for (const row of rows)
      expect(row.querySelector("tcPr > solidFill > srgbClr")?.getAttribute("val")).toBe("172942");
    expect(rows[1].querySelector("rPr > solidFill > srgbClr")?.getAttribute("val")).toBe("EEEFF0");
  } finally {
    dom.window.close();
  }
});

it.each([
  { headerRow: false, manual: false, reshape: false },
  { headerRow: false, manual: true, reshape: false },
  { headerRow: true, manual: false, reshape: false },
  { headerRow: undefined, manual: false, reshape: false },
  { headerRow: false, manual: true, reshape: true },
])("exports column names with headerRow=$headerRow, manual=$manual, reshape=$reshape", async ({ headerRow, manual, reshape }) => {
  const columns = [
    { id: "city", name: "Город", type: "text" as const },
    { id: "count", name: "Всего", type: "number" as const },
  ];
  const rows = [["Омск", 1], ["Тула", 2], ["Самара", 3]];
  vi.stubGlobal("fetch", async () => Response.json({ rows }));
  const table = node("first-line", {
    kind: "table",
    title: "Города",
    slideTable: { offset: 1, limit: 2 },
    table: {
      ...createTableSpec(columns),
      columns: { count: { align: "right" } },
      reshape: reshape ? { kind: "melt", columns: ["count"] } : undefined,
      appearance: {
        headerBackground: "#112244", headerColor: "#abcdef", headerFontFamily: "serif",
        headerFontSize: 32, headerAlign: "center",
        rowBackground: "#ffffff", rowColor: "#000000", rowFontFamily: "mono",
        rowFontSize: 20, rowAlign: "left", striped: true, alternateBackground: "#efcdab",
      },
    },
    visualTable: {
      version: 1, columns, headerRow, edits: [],
      rows: rows.map(([city, count], i) => ({ id: String(i), values: { city, count } })),
      formatting: manual ? [
        { target: { kind: "header" }, style: { italic: true } },
        { target: { kind: "headerCell", columnId: "count" }, style: { bold: true, background: "#123456" } },
      ] : undefined,
    },
  });
  const deck = await buildPresentationPowerPoint({ ...board, document: { ...board.document, nodes: [table] } });
  const zip = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  try {
    const output = [...dom.window.document.getElementsByTagNameNS("*", "tr")];
    const heading = headerRow !== false || reshape;
    expect(output.map(row => row.querySelector("t")?.textContent)).toEqual(["Город", "Тула", "Самара"]);
    expect(output.map(row => Number(row.getAttribute("h")) / emuPerPixel)).toEqual([heading ? 55 : 38, 38, 38]);
    const fill = (cell: Element) => cell.querySelector("tcPr > solidFill > srgbClr")?.getAttribute("val");
    expect(output.map(fill)).toEqual(heading ? ["112244", "FFFFFF", "EFCDAB"] : ["FFFFFF", "EFCDAB", "FFFFFF"]);
    const run = output[0].querySelector("rPr")!;
    expect(run.getAttribute("b") === "1").toBe(heading);
    expect(run.getAttribute("i") === "1").toBe(manual && !reshape);
    expect(run.getAttribute("sz")).toBe(heading ? "1920" : "1200");
    expect(run.querySelector("latin")?.getAttribute("typeface")).toBe(heading ? "Georgia" : "Courier New");
    expect(run.querySelector("srgbClr")?.getAttribute("val")).toBe(heading ? "ABCDEF" : "000000");
    if (!reshape) {
      const cells = [...output[0].querySelectorAll("tc")];
      expect(cells.map(cell => cell.querySelector("pPr")?.getAttribute("algn")))
        .toEqual(heading ? ["ctr", "ctr"] : ["l", "r"]);
      if (manual) {
        expect(cells[1].querySelector("rPr")?.getAttribute("b")).toBe("1");
        expect(fill(cells[1])).toBe("123456");
      }
    }
  } finally {
    dom.window.close();
  }
});

it("exports transformed header and cell styles independently of the source sheet", async () => {
  const columns = [
    { id: "city", name: "Город", type: "text" as const },
    { id: "count", name: "Всего", type: "number" as const },
  ];
  const rows = [
    { id: "first", values: { city: "Омск", count: 2 } },
    { id: "second", values: { city: "Тула", count: 3 } },
  ];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    expect(JSON.parse(String(init.body)).snapshot).toBeUndefined();
    return Response.json({ offset: 0, rows, totalRowCount: rows.length });
  });
  const table = node("melt-styles", {
    kind: "table",
    title: "По городам",
    slideTable: { offset: 1, limit: 1 },
    visualTable: {
      version: 1, columns, rows, edits: [],
      formatting: [{ target: { kind: "table" }, style: { background: "#AAAAAA" } }],
    },
    table: {
      ...createTableSpec(columns),
      reshape: { kind: "melt", columns: ["count"] },
      formatting: [
        { target: { kind: "headerCell", columnId: "reshape:melt:value" }, style: { background: "#102030" } },
        {
          target: {
            kind: "cell", columnId: "reshape:melt:value", rowId: JSON.stringify(["melt", "second", "count"]),
          },
          style: { background: "#ABCDEF" },
        },
      ],
    },
  });
  const deck = await buildPresentationPowerPoint({ ...board, document: { ...board.document, nodes: [table] } });
  const zip = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  try {
    const output = [...dom.window.document.getElementsByTagNameNS("*", "tr")];
    expect(output.map(row => row.querySelector("t")?.textContent)).toEqual(["Город", "Тула"]);
    expect(output.map(row => row.querySelectorAll("tc")[2]
      .querySelector("tcPr > solidFill > srgbClr")?.getAttribute("val"))).toEqual(["102030", "ABCDEF"]);
    expect(output[1].outerHTML).not.toContain('val="AAAAAA"');
  } finally {
    dom.window.close();
  }
});

it.each([undefined, 1.15] as const)("keeps local cell and axis styles across slide slices at spacing %s", async lineHeight => {
  const rows = [
    { id: "a", values: { city: "Омск", count: 3 } },
    { id: "b", values: { city: "Тула", count: 1 } },
    { id: "c", values: { city: "Самара", count: 2 } },
  ];
  const sorted = [rows[1], rows[2], rows[0]];
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    const { offset, snapshot } = JSON.parse(String(init.body));
    expect(snapshot).toBeUndefined();
    return Response.json({
      offset,
      rows: sorted.slice(offset, offset + 2),
      totalRowCount: sorted.length,
    });
  });
  const table = node("local-styles", {
    kind: "table",
    title: "Города",
    slideTable: { offset: 1, limit: 2 },
    visualTable: {
      version: 1,
      columns: [
        { id: "city", name: "Город", type: "text" },
        { id: "count", name: "Всего", type: "number" },
      ],
      rows,
      edits: [],
      sort: { columnId: "count", direction: "asc" },
      formatting: [
        {
          target: { kind: "column", columnId: "count" },
          style: { textAlign: "right", verticalAlign: "top", fontFamily: "mono", lineHeight },
        },
        { target: { kind: "row", rowId: "c" }, style: { background: "#123456", bold: true } },
        {
          target: { kind: "cell", columnId: "city", rowId: "c" },
          style: {
            textColor: "#abcdef", fontSize: 30, italic: true, underline: true,
            fontFamily: "local:Моя гарнитура", verticalAlign: "bottom",
          },
        },
        {
          target: { kind: "cell", columnId: "count", rowId: "a" },
          style: { fontSize: 144, verticalAlign: "middle" },
        },
      ],
    },
  });
  table.height = 360;
  const deck = await buildPresentationPowerPoint({
    ...board,
    document: { ...board.document, nodes: [table] },
  });
  const zip = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  try {
    const output = [...dom.window.document.getElementsByTagNameNS("*", "tr")];
    expect(output.map((row) => row.getElementsByTagNameNS("*", "t")[0].textContent))
      .toEqual(["Город", "Самара", "Омск"]);
    for (const [index, row] of output.entries()) {
      const count = row.getElementsByTagNameNS("*", "tc")[1];
      expect(count.getElementsByTagNameNS("*", "pPr")[0].getAttribute("algn")).toBe("r");
      expect(count.getElementsByTagNameNS("*", "spcPct")[0]?.getAttribute("val"))
        .toBe(lineHeight ? "115000" : undefined);
      expect(count.getElementsByTagNameNS("*", "latin")[0].getAttribute("typeface")).toBe("Courier New");
      expect(count.getElementsByTagNameNS("*", "tcPr")[0].getAttribute("anchor")).toBe(index === 2 ? "ctr" : "t");
    }
    const run = output[1].getElementsByTagNameNS("*", "rPr")[0];
    expect(run.getElementsByTagNameNS("*", "latin")[0].getAttribute("typeface")).toBe("Моя гарнитура");
    expect(output[1].getElementsByTagNameNS("*", "tcPr")[0].getAttribute("anchor")).toBe("b");
    expect(["b", "i", "u", "sz"].map((key) => run.getAttribute(key))).toEqual(["1", "1", "sng", "1800"]);
    expect(run.getElementsByTagNameNS("*", "srgbClr")[0].getAttribute("val")).toBe("ABCDEF");
    expect(Number(output[1].getAttribute("h")) / emuPerPixel).toBe(52);
    expect(Number(output[2].getAttribute("h")) / emuPerPixel).toBe(Math.ceil(144 * (lineHeight ?? 1.4)) + 10);
    const largest = output[2].getElementsByTagNameNS("*", "tc")[1];
    expect(largest.getElementsByTagNameNS("*", "rPr")[0].getAttribute("sz")).toBe("8640");
    expect(output[1].outerHTML.match(/val="123456"/g)).toHaveLength(2);
    expect(output[2].outerHTML).not.toContain('val="123456"');
  } finally {
    dom.window.close();
  }
});

it("preserves palette colors for threshold text and background fills in native tables", async () => {
  const columns = [
    { id: "a", name: "Текст", type: "Int32" },
    { id: "b", name: "Фон", type: "Int32" },
  ];
  const id = "threshold-colors";
  vi.stubGlobal("fetch", async (path: string) =>
    Response.json(path.endsWith("/table") ? { rows: [[5, 5], [4, 4]] } : { id, columns }));
  const table = node(id, {
    kind: "result", title: "Таблица", view: "table", resultSetId: id,
    table: {
      ...createTableSpec(columns),
      appearance: { striped: false, rowBackground: "#ffffff" },
      columns: {
        a: { display: "color-text", thresholds: [{ value: "5", color: "#216ABC" }] },
        b: { display: "color-background", thresholds: [{ value: "5", color: "#ff0000" }] },
      },
    },
  });
  const deck = await buildPresentationPowerPoint({ ...board, document: { ...board.document, nodes: [table] } });
  const zip = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
  const slide = await zip.file("ppt/slides/slide1.xml")!.async("string");
  const dom = new JSDOM(slide, { contentType: "text/xml" });
  try {
    const [, hit, miss] = dom.window.document.getElementsByTagNameNS("*", "tr");
    const [text, background] = hit.getElementsByTagNameNS("*", "tc");
    expect(text.outerHTML).toContain('val="216ABC"');
    expect(background.outerHTML).toContain('val="FFCCCC"');
    expect(miss.outerHTML).not.toMatch(/216ABC|FFCCCC/);
  } finally {
    dom.window.close();
  }
});

it("exports a slide slice using a full-column scale on its own surface", async () => {
  const columns = [{ id: "n", name: "Значение", type: "Int32" }];
  const id = "scale-slice";
  vi.stubGlobal("fetch", async (path: string) =>
    Response.json(path.endsWith("/table")
      ? { rows: [[0], [25], [50], [75], [100]] }
      : { id, columns }),
  );
  const table = node(id, {
    kind: "result",
    title: "Таблица",
    view: "table",
    resultSetId: id,
    slideTable: {
      offset: 1,
      limit: 3,
      surface: { mode: "solid", color: "#ffffff", padding: 10 },
    },
    table: {
      ...createTableSpec(columns),
      appearance: { striped: false },
      columns: { n: { display: "color-scale", colorScale: { min: "#ff0000", max: "#0000ff" } } },
    },
  });
  const deck = await buildPresentationPowerPoint({
    ...board,
    document: {
      ...board.document,
      slides: [{ ...board.document.slides![0], background: "#000000" }],
      nodes: [table],
    },
  });
  const zip = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
  const slide = await zip.file("ppt/slides/slide1.xml")!.async("string");
  const dom = new JSDOM(slide, { contentType: "text/xml" });
  try {
    expect(slide).toContain('name="Фон таблицы"');
    const frame = dom.window.document.getElementsByTagNameNS("*", "graphicFrame")[0];
    const transform = frame.getElementsByTagNameNS("*", "xfrm")[0];
    const position = transform.getElementsByTagNameNS("*", "off")[0];
    const size = transform.getElementsByTagNameNS("*", "ext")[0];
    const emuPerPixel = 7620;
    expect(Number(position.getAttribute("x"))).toBe(130 * emuPerPixel);
    expect(Number(position.getAttribute("y"))).toBe(250 * emuPerPixel);
    expect(Number(size.getAttribute("cx"))).toBe(340 * emuPerPixel);
    const rows = [...dom.window.document.getElementsByTagNameNS("*", "tr")].slice(1);
    expect(rows.map((row) => row.textContent?.trim())).toEqual(["25", "50", "75"]);
    expect(rows.map((row) => {
      const cell = row.getElementsByTagNameNS("*", "tcPr")[0];
      const fill = [...cell.children].find((item) => item.localName === "solidFill");
      return fill?.firstElementChild?.getAttribute("val");
    })).toEqual(["FFCCCC", "FFFFFF", "CCCCFF"]);
  } finally {
    dom.window.close();
  }
});

it("exports saved nested lists with hierarchical markers and keeps styles on the same words", async () => {
  const text = "1. Пункт\n\t1. Подпункт\n\t2. Второй\n\t\t1. Третий\n2. Итог";
  const start = text.indexOf("Третий");
  const nodes = [
    node("numbers", {
      kind: "text", title: "", text,
      textRuns: [{ start, end: start + "Третий".length, bold: true }],
    }),
    node("bullets", { kind: "note", title: "", text: "• План\n\t• Задача\n\t\t• Шаг" }),
    node("shape", {
      kind: "shape", title: "", shape: { type: "rectangle" },
      text: "1. Фигура\n\t1. Подпись",
    }),
  ];
  const deck = await buildPresentationPowerPoint({ ...board, document: { ...board.document, nodes } });
  const zip = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  try {
    const doc = dom.window.document;
    expect(Array.from(doc.getElementsByTagNameNS("*", "p"), p => p.textContent)).toEqual([
      "1. Пункт", "\t1.1 Подпункт", "\t1.2 Второй", "\t\t1.2.1 Третий", "2. Итог",
      "• План", "\t◦ Задача", "\t\t▪ Шаг",
      "1. Фигура", "\t1.1 Подпись",
    ]);
    const runs = Array.from(doc.getElementsByTagNameNS("*", "r"));
    expect(runs.filter(r => r.querySelector('rPr[b="1"]')).map(r => r.textContent)).toEqual(["Третий"]);
  } finally {
    dom.window.close();
  }
});

it("exports block and selected paragraph spacing on text, notes and shapes and leaves Auto unset", async () => {
  const nodes = [
    node("single", { kind: "text", title: "", text: "Раз", textStyle: { lineHeight: 1 } }),
    node("note", { kind: "note", title: "", text: "Два\nТри", textStyle: { lineHeight: 1.5 } }),
    node("shape", { kind: "shape", title: "", text: "Четыре", shape: { type: "rectangle", lineHeight: 2 } }),
    node("auto", { kind: "text", title: "", text: "Пять" }),
    node("spacing", {
      kind: "text", title: "", text: "Один\nДва\nТри\nИтог\n",
      textStyle: { lineHeight: 1.15 },
      textRuns: [
        { start: 5, end: 6, lineHeight: 2, bold: true },
        { start: 6, end: 8, lineHeight: 2 },
        { start: 9, end: 12, lineHeight: "auto" },
      ],
    }),
  ];
  const deck = await buildPresentationPowerPoint({ ...board, document: { ...board.document, nodes } });
  const zip = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  try {
    const paragraphs = dom.window.document.getElementsByTagNameNS("*", "p");
    expect(Array.from(paragraphs, p => [
      p.textContent,
      p.querySelector("pPr lnSpc spcPct")?.getAttribute("val"),
    ])).toEqual([
      ["Раз", "100000"],
      ["Два", "150000"],
      ["Три", "150000"],
      ["Четыре", "200000"],
      ["Пять", undefined],
      ["Один", "115000"],
      ["Два", "200000"],
      ["Три", undefined],
      ["Итог", "115000"],
      ["", "115000"],
    ]);
  } finally {
    dom.window.close();
  }
});

it("keeps inline style overrides and empty lines in one editable text box", async () => {
  const browser = new JSDOM();
  vi.stubGlobal("window", browser.window);
  vi.stubGlobal("document", browser.window.document);
  const createObjectURL = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValue("blob:test-presentation");
  const click = vi
    .spyOn(browser.window.HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});
  const styledBoard: Board = {
    ...board,
    document: {
      ...board.document,
      nodes: [
        node("styled-text", {
          kind: "text",
          title: "Текст",
          text: "До Цвет\nАкцент!\n\nФинал\n",
          textStyle: {
            background: "#FEDCBA",
            padding: 12,
            textColor: "#223344",
            fontSize: 40,
            fontFamily: "serif",
            bold: true,
            italic: true,
            underline: true,
            textAlign: "center",
            lineHeight: 1.15,
          },
          textRuns: [
            {
              start: 3,
              end: 14,
              textColor: "#123ABC",
              fontSize: 30,
              fontFamily: "caveat",
              bold: false,
              italic: false,
              underline: false,
              strikethrough: true,
            },
          ],
        }),
      ],
    },
  };
  let bytes: ArrayBuffer;
  try {
    await exportPresentationPowerPoint(styledBoard);
    expect(click).toHaveBeenCalledOnce();
    expect(click.mock.contexts[0].download).toBe("Экспорт.pptx");
    bytes = await createObjectURL.mock.calls[0][0].arrayBuffer();
  } finally {
    createObjectURL.mockRestore();
    click.mockRestore();
    browser.window.close();
  }
  const zip = await JSZip.loadAsync(bytes);
  const xml = new JSDOM(
    await zip.file("ppt/slides/slide1.xml")!.async("string"),
    { contentType: "text/xml" },
  );
  try {
    const drawing = "http://schemas.openxmlformats.org/drawingml/2006/main";
    const presentation =
      "http://schemas.openxmlformats.org/presentationml/2006/main";
    const boxes = xml.window.document.getElementsByTagNameNS(
      presentation,
      "txBody",
    );
    expect(boxes).toHaveLength(1);
    expect(boxes[0].parentElement!.querySelector('spPr solidFill srgbClr')?.getAttribute("val")).toBe("FEDCBA");
    const body = boxes[0].getElementsByTagNameNS(drawing, "bodyPr")[0];
    for (const side of ["lIns", "tIns", "rIns", "bIns"])
      expect(body.getAttribute(side)).toBe("91440");
    const paragraphs = Array.from(boxes[0].getElementsByTagNameNS(drawing, "p"));
    const runsByParagraph = paragraphs.map((paragraph) => {
      const paragraphProperties = paragraph.getElementsByTagNameNS(
        drawing,
        "pPr",
      );
      expect(paragraphProperties).toHaveLength(1);
      expect(paragraph.firstElementChild).toBe(paragraphProperties[0]);
      expect(paragraphProperties[0].getAttribute("algn")).toBe("ctr");
      expect(paragraphProperties[0].querySelector("lnSpc spcPct")?.getAttribute("val")).toBe("115000");
      return Array.from(paragraph.getElementsByTagNameNS(drawing, "r"), (run) => {
        const format = run.getElementsByTagNameNS(drawing, "rPr")[0];
        const emphasized =
          run.textContent === "Цвет" || run.textContent === "Акцент";
        const face = format.getElementsByTagNameNS(drawing, "latin")[0];
        expect(face.getAttribute("typeface")).toBe(
          emphasized ? "Caveat" : "Georgia",
        );
        expect(format.getAttribute("i") === "1").toBe(!emphasized);
        expect(format.getAttribute("u") === "sng").toBe(!emphasized);
        expect(format.getAttribute("strike") === "sngStrike").toBe(emphasized);
        return {
          text: run.textContent,
          color: format
            .getElementsByTagNameNS(drawing, "srgbClr")[0]
            .getAttribute("val"),
          size: format.getAttribute("sz"),
          bold: format.getAttribute("b") === "1",
        };
      });
    });
    expect(runsByParagraph).toEqual([
      [
        { text: "До ", color: "223344", size: "2400", bold: true },
        { text: "Цвет", color: "123ABC", size: "1800", bold: false },
      ],
      [
        { text: "Акцент", color: "123ABC", size: "1800", bold: false },
        { text: "!", color: "223344", size: "2400", bold: true },
      ],
      [],
      [{ text: "Финал", color: "223344", size: "2400", bold: true }],
      [],
    ]);
  } finally {
    xml.window.close();
  }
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
      paid: { dates, values: ["5", "", "8"] },
      pending: { dates, values: ["", "13", ""] },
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
    "parallelogram",
    "rightArrow",
    "line",
  ]) {
    expect(xml).toContain('prst="' + name + '"');
  }
  expect(xml).toContain('type="triangle"');
});

it("exports independent fill and stroke alpha for every shape, including cylinder caps and lines", async () => {
  const nodes = SHAPE_OPTIONS.map(({ type }) => node(type, {
    kind: "shape", title: type,
    shape: {
      type, fillOpacity: 0.25, strokeOpacity: 0.6, lineStart: "arrow", lineEnd: "arrow",
      ...(type === "rectangle" && {
        cornerRadius: { topLeft: 10, topRight: 20, bottomLeft: 0, bottomRight: 0 },
      }),
    },
  }));
  const deck = await buildPresentationPowerPoint({ ...board, document: { ...board.document, nodes } });
  const zip = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  try {
    const shapes = Array.from(dom.window.document.getElementsByTagNameNS("*", "sp"));
    expect(shapes).toHaveLength(nodes.length + 2);
    for (const shape of shapes) {
      const name = shape.getElementsByTagNameNS("*", "cNvPr")[0].getAttribute("name")!;
      const [props] = shape.getElementsByTagNameNS("*", "spPr");
      const [stroke] = props.getElementsByTagNameNS("*", "ln");
      expect(stroke.getElementsByTagNameNS("*", "alpha")[0].getAttribute("val")).toBe("60000");
      const fill = Array.from(props.children).find(child => child.localName === "solidFill");
      if (name === "line") {
        expect(fill).toBeUndefined();
        for (const end of ["headEnd", "tailEnd"])
          expect(stroke.getElementsByTagNameNS("*", end)[0].getAttribute("type")).toBe("triangle");
      } else {
        expect(fill?.getElementsByTagNameNS("*", "alpha")[0].getAttribute("val"))
          .toBe(name.endsWith(" · торец") ? "3500" : "25000");
      }
    }
  } finally {
    dom.window.close();
  }
});

it("keeps labels opaque, respects legacy opacity and leaves disabled paints invisible", async () => {
  const nodes = [
    node("legacy", { kind: "shape", title: "", shape: { type: "ellipse", opacity: 0.4 } }),
    node("stroke", {
      kind: "shape", title: "",
      shape: { type: "triangle", opacity: 0.65, strokeOpacity: 0.9 },
    }),
    node("label", {
      kind: "shape", title: "", text: "Подпись",
      textRuns: [{ start: 0, end: 3, textColor: "#112233" }],
      shape: { type: "diamond", opacity: 0.4, fillOpacity: 0, strokeOpacity: 0, textColor: "#334455" },
    }),
    node("frame", {
      kind: "shape", title: "",
      shape: { type: "rectangle", opacity: 0.3, fillOpacity: 0.8, strokeWidth: 0 },
    }),
    node("outline", {
      kind: "shape", title: "",
      shape: { type: "document", fill: "transparent", stroke: "transparent", strokeOpacity: 0.8 },
    }),
  ];
  const deck = await buildPresentationPowerPoint({ ...board, document: { ...board.document, nodes } });
  const zip = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  try {
    const doc = dom.window.document;
    const runs = Array.from(doc.getElementsByTagNameNS("*", "r"));
    expect(runs.map(run => run.textContent).join("")).toBe("Подпись");
    expect(runs.map(run => run.getElementsByTagNameNS("*", "srgbClr")[0].getAttribute("val")))
      .toEqual(["112233", "334455"]);
    for (const run of runs) expect(run.getElementsByTagNameNS("*", "alpha")).toHaveLength(0);
    const shapes = Array.from(doc.getElementsByTagNameNS("*", "sp"));
    function paints(name: string) {
      const shape = shapes.find(item =>
        item.getElementsByTagNameNS("*", "cNvPr")[0].getAttribute("name") === name,
      )!;
      const [props] = shape.getElementsByTagNameNS("*", "spPr");
      return Array.from(props.getElementsByTagNameNS("*", "alpha"), alpha => alpha.getAttribute("val"));
    }
    expect(paints("legacy")).toEqual(["40000", "40000"]);
    expect(paints("stroke")).toEqual(["65000", "90000"]);
    expect(paints("label")).toEqual(["0", "0"]);
    expect(paints("frame")).toEqual(["80000", "0"]);
    expect(paints("outline")).toEqual(["0"]);
  } finally {
    dom.window.close();
  }
});

it.each(["cloud", "document", "person", "cylinder", "horizontal-cylinder"] as const)(
  "keeps %s editable with its curves, rotation and caption",
  async (type) => {
    const shape = node(type, {
      kind: "shape", title: type, text: "Схема",
      shape: { type, fill: "#AACCEE", rotation: 30, strokeWidth: 0 },
    });
    const deck = await buildPresentationPowerPoint({
      ...board,
      document: { ...board.document, nodes: [shape] },
    });
    const zip = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
    const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
    const dom = new JSDOM(xml, { contentType: "text/xml" });
    try {
      const doc = dom.window.document;
      const shapes = Array.from(doc.getElementsByTagNameNS("*", "spPr"))
        .filter(properties => properties.getElementsByTagNameNS("*", "custGeom").length);
      const cylinder = type === "cylinder" || type === "horizontal-cylinder";
      expect(shapes.length).toBe(cylinder ? 2 : 1);
      for (const properties of shapes) {
        const [path] = properties.getElementsByTagNameNS("*", "path");
        expect(path.getElementsByTagNameNS("*", "cubicBezTo").length).toBeGreaterThan(0);
        expect(path.getElementsByTagNameNS("*", "moveTo").length).toBe(type === "person" ? 2 : 1);
        expect(path.lastElementChild?.localName).toBe("close");
        const [transform] = properties.getElementsByTagNameNS("*", "xfrm");
        expect(transform.getAttribute("rot")).toBe("1800000");
      }
      if (cylinder) expect(xml).toContain('<a:alpha val="14000"');
      expect(xml).toContain('<a:t>Схема</a:t>');
      expect(xml).not.toContain("<p:pic>");
      expect(xml).not.toContain("NaN");
    } finally {
      dom.window.close();
    }
  },
);

it("exports independent rectangle corners as editable arcs and keeps the text editable", async () => {
  const shape = node("shape", {
    kind: "shape",
    title: "Карточка",
    text: "Отчёт",
    shape: {
      type: "rectangle",
      rotation: 30,
      cornerRadius: { topLeft: 25, topRight: 0, bottomRight: 50, bottomLeft: 10 },
    },
  });
  const deck = await buildPresentationPowerPoint({
    ...board,
    document: { ...board.document, nodes: [shape] },
  });
  const zip = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
  const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  try {
    const doc = dom.window.document;
    const [path] = doc.getElementsByTagNameNS("*", "path");
    const radii = Array.from(path.getElementsByTagNameNS("*", "arcTo"), arc =>
      ["stAng", "swAng", "wR", "hR"].map(key => Number(arc.getAttribute(key))),
    );
    // The top-right corner is square. The remaining arcs follow clockwise.
    const emu = 914400 / 120;
    expect(radii).toEqual([
      [0, 90 * 60000, 90 * emu, 90 * emu],
      [90 * 60000, 90 * 60000, 18 * emu, 18 * emu],
      [180 * 60000, 90 * 60000, 45 * emu, 45 * emu],
    ]);
    expect(path.lastElementChild?.localName).toBe("close");
    expect(doc.getElementsByTagNameNS("*", "t")[0].textContent).toBe("Отчёт");
    expect(xml).toContain('rot="1800000"');
  } finally {
    dom.window.close();
  }
});

it.each([
  {
    type: "rectangle",
    width: 360,
    height: 180,
    radius: { topLeft: 20, topRight: 20, bottomRight: 20, bottomLeft: 20 },
    preset: "roundRect",
    adjustment: "val 20000",
  },
  {
    type: "rectangle",
    width: 360,
    height: 180,
    radius: 25.25,
    preset: "roundRect",
    adjustment: "val 25250",
  },
  {
    type: "pill",
    width: 360,
    height: 180,
    radius: undefined,
    preset: "roundRect",
    adjustment: "val 50000",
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
