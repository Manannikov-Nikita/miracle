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
        chart: { kind: "bar", x: "month", y: ["sales"], legend: true },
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
