import pptxgen from "pptxgenjs";
import JSZip from "jszip";
import { Position } from "@xyflow/react";
import { getNodeLineEndpoints, rotatePoint } from "../../shared/board-geometry";
import { frameChildSurfaces } from "../../shared/board-frames";
import { boardImageUrl } from "../../shared/board-images";
import {
  CHART_POINT_LIMIT,
  chartSeriesColor,
} from "../../shared/chart-appearance";
import {
  PRESENTATION_WIDTH as WIDTH,
  PRESENTATION_HEIGHT as HEIGHT,
} from "../../shared/presentation";
import {
  isRectangularShape,
  rectangleCornerRadius,
  resolveShape,
} from "../../shared/shapes";
import { textSegments } from "../../shared/text-runs";
import { resolveTextStyle, type TextStyleRun } from "../../shared/text-style";
import type {
  Board,
  BoardNode,
  BoardEdge,
  BoardHandleSide,
  PresentationSlide,
  ResultSet,
} from "../../shared/types";
import { formatTableCell } from "../../shared/tableModel";
import { api } from "../api";
import { hexToRgb, rgbToHex } from "../colors/color-values";
import {
  evaluatedVisualTableLayout,
  savedBoardSqlTable,
  selectedTableLayout,
  visualTableResultColumns,
} from "./board-sql-table";
import {
  chartTableData,
  normalizeChartSpec,
  tableChartSeries,
} from "./chartTableModel";
import { edgeAppearance, edgeGeometry } from "./edge-appearance";
import { directionToward } from "./edge-geometry";
import { presentationColors } from "./presentation-colors";
import { tableInk, tableTextHeight } from "./table-appearance";
import {
  acquireTableSnapshot,
  acquireVisualTableSnapshot,
} from "./tableSnapshot";

const units = 120; // A 1600px slide maps to PowerPoint's standard 13⅓-inch wide slide.
const hex = (color: string) => color.replace(/^#/, "");
const box = (node: BoardNode) => ({
  x: node.position.x / units,
  y: node.position.y / units,
  w: (node.width ?? 480) / units,
  h: (node.height ?? 300) / units,
  objectName: node.data.title || node.id,
});
// A PowerPoint text run names one installed face; CSS fallback lists and web fonts
// do not travel with the file. Use common Office faces for the five editor roles.
const officeFonts = {
  sans: "Arial",
  serif: "Georgia",
  display: "Arial Narrow",
  humanist: "Trebuchet MS",
  mono: "Courier New",
} as const;

function officeFont(family?: keyof typeof officeFonts, size?: number) {
  return {
    fontFace: family ? officeFonts[family] : undefined,
    fontSize: size === undefined ? undefined : (size * 72) / units,
  };
}

function textOptions(
  style: ReturnType<typeof resolveTextStyle>,
): pptxgen.TextPropsOptions {
  return {
    ...officeFont(style.fontFamily, style.fontSize),
    color: hex(style.textColor),
    align: style.textAlign,
    valign: style.verticalAlign,
    bold: style.bold,
    italic: style.italic,
    underline: style.underline ? { style: "sng" } : undefined,
    margin: 0,
    breakLine: false,
  };
}

function powerPointTextRuns(
  text: string,
  runs: readonly TextStyleRun[],
  style: ReturnType<typeof resolveTextStyle>,
): pptxgen.TextProps[] {
  const result: pptxgen.TextProps[] = [];
  for (const segment of textSegments(text, runs)) {
    // A CRLF can straddle two adjacent formatting runs.
    const value =
      segment.text.endsWith("\r") && text[segment.end] === "\n"
        ? segment.text.slice(0, -1)
        : segment.text;
    const lines = value.split(/\r\n|\r|\n/);
    for (const [index, line] of lines.entries()) {
      const breakLine = index < lines.length - 1;
      if (!line && !breakLine) continue;
      result.push({
        text: line,
        options: {
          color: hex(segment.textColor ?? style.textColor),
          fontSize: ((segment.fontSize ?? style.fontSize) * 72) / units,
          bold: segment.bold ?? style.bold,
          breakLine,
        },
      });
    }
  }
  if (result.at(-1)?.options?.breakLine) result.push({ text: "" });
  return result;
}

function fixTextRunParagraphs(xml: string): string {
  // PptxGenJS 4 emits a:pPr before every run. DrawingML allows only one
  // as the first child of the paragraph.
  return xml.replace(/<a:p>[\s\S]*?<\/a:p>/g, (paragraph) => {
    let haveProperties = false;
    return paragraph.replace(
      /<a:pPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:pPr>)/g,
      (properties) => {
        if (haveProperties) return "";
        haveProperties = true;
        return properties;
      },
    );
  });
}

function layerCanvas(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context)
    throw new Error(
      "Браузер не поддерживает подготовку изображения для PowerPoint.",
    );
  return context;
}

function endpoint(node: BoardNode | undefined, side: BoardHandleSide) {
  if (!node) return undefined;
  const { x, y } = node.position,
    w = node.width ?? 480,
    h = node.height ?? 300;
  const shape = node.data.shape;
  const relativeX =
    side === "left"
      ? shape?.type === "triangle"
        ? 0.25
        : 0
      : side === "right"
        ? shape?.type === "triangle"
          ? 0.75
          : 1
        : shape?.type === "arrow"
          ? 0.62
          : 0.5;
  return rotatePoint(
    {
      x: x + w * relativeX,
      y: y + h * (side === "top" ? 0 : side === "bottom" ? 1 : 0.5),
    },
    { x: x + w / 2, y: y + h / 2 },
    shape?.rotation ?? 0,
  );
}

function drawEdge(
  context: CanvasRenderingContext2D,
  edge: BoardEdge,
  nodes: BoardNode[],
) {
  const source =
    edge.sourcePoint ??
    endpoint(
      nodes.find((node) => node.id === edge.source),
      edge.sourceHandle ?? "right",
    );
  const target =
    edge.targetPoint ??
    endpoint(
      nodes.find((node) => node.id === edge.target),
      edge.targetHandle ?? "left",
    );
  if (!source || !target) return;
  const style = edgeAppearance(edge.appearance);
  const [path] = edgeGeometry(
    {
      sourceX: source.x,
      sourceY: source.y,
      targetX: target.x,
      targetY: target.y,
      sourcePosition:
        (edge.sourceHandle as Position) ??
        (edge.sourcePoint ? directionToward(source, target) : Position.Right),
      targetPosition:
        (edge.targetHandle as Position) ??
        (edge.targetPoint ? directionToward(target, source) : Position.Left),
    },
    edge.appearance,
    edge.bend,
  );
  context.save();
  context.strokeStyle = context.fillStyle = edge.appearance?.color ?? "#708090";
  context.lineWidth = style.width;
  context.setLineDash(style.dash?.split(" ").map(Number) ?? []);
  context.stroke(new Path2D(path));
  const measure = document.createElementNS(
    "http://www.w3.org/2000/svg",
    "path",
  );
  measure.setAttribute("d", path);
  const length = measure.getTotalLength();
  for (const [at, behind, enabled] of [
    [length, Math.max(0, length - 3), style.endArrow],
    [0, Math.min(3, length), style.startArrow],
  ] as const) {
    if (!enabled || !length) continue;
    const tip = measure.getPointAtLength(at),
      tail = measure.getPointAtLength(behind);
    const angle = Math.atan2(tip.y - tail.y, tip.x - tail.x);
    context.save();
    context.translate(tip.x, tip.y);
    context.rotate(angle);
    context.beginPath();
    context.moveTo(0, 0);
    context.lineTo(-8, -4);
    context.lineTo(-8, 4);
    context.closePath();
    context.fill();
    context.restore();
  }
  if (edge.label) {
    const center = measure.getPointAtLength(
      length * (edge.labelPosition ?? 0.5),
    );
    context.font = "14px sans-serif";
    context.textAlign = "center";
    context.fillText(edge.label, center.x, center.y - 4);
  }
  context.restore();
}

function background(
  slide: pptxgen.Slide,
  source: PresentationSlide,
  nodes: BoardNode[],
  edges: BoardEdge[],
) {
  slide.background = { color: hex(source.background) };
  if (!source.backgroundGradient && !edges.length) return;
  const ctx = layerCanvas(WIDTH, HEIGHT);
  if (source.backgroundGradient) {
    const radians = ((source.backgroundGradient.angle ?? 135) * Math.PI) / 180;
    const dx = Math.sin(radians),
      dy = -Math.cos(radians);
    const extent = (Math.abs(WIDTH * dx) + Math.abs(HEIGHT * dy)) / 2;
    const gradient = ctx.createLinearGradient(
      WIDTH / 2 - dx * extent,
      HEIGHT / 2 - dy * extent,
      WIDTH / 2 + dx * extent,
      HEIGHT / 2 + dy * extent,
    );
    gradient.addColorStop(0, source.background);
    gradient.addColorStop(1, source.backgroundGradient.endColor);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
  }
  for (const edge of edges) drawEdge(ctx, edge, nodes);
  slide.addImage({
    data: ctx.canvas.toDataURL(),
    x: 0,
    y: 0,
    w: WIDTH / units,
    h: HEIGHT / units,
    objectName: "Фон и связи",
  });
}

async function addImage(slide: pptxgen.Slide, node: BoardNode) {
  const image = node.data.image;
  if (!image) throw new Error("Отсутствует изображение.");
  const source = new Image();
  source.src = boardImageUrl(image.id);
  await source.decode();
  const bounds = box(node),
    w = node.width ?? 480,
    h = node.height ?? 300;
  const scale = (image.fit === "cover" ? Math.max : Math.min)(
    w / source.naturalWidth,
    h / source.naturalHeight,
  );
  const resolution = Math.min(1, WIDTH / w, HEIGHT / h);
  const ctx = layerCanvas(Math.ceil(w * resolution), Math.ceil(h * resolution));
  ctx.scale(resolution, resolution);
  const dw = source.naturalWidth * scale,
    dh = source.naturalHeight * scale;
  ctx.drawImage(source, (w - dw) / 2, (h - dh) / 2, dw, dh);
  slide.addImage({
    ...bounds,
    data: ctx.canvas.toDataURL(),
    altText: image.alt ?? image.name,
  });
}

async function addRenderedNode(
  slide: pptxgen.Slide,
  board: Board,
  source: PresentationSlide,
  node: BoardNode,
) {
  const { captureSlide } = await import("./presentation-export");
  const bounds = box(node),
    w = node.width ?? 480,
    h = node.height ?? 300;
  const context = layerCanvas(Math.ceil(w), Math.ceil(h));
  const canvas = await captureSlide(
    { ...board, document: { ...board.document, nodes: [node], edges: [] } },
    source,
  );
  context.drawImage(canvas, -node.position.x, -node.position.y);
  slide.addImage({
    ...bounds,
    data: context.canvas.toDataURL(),
    altText: node.data.title,
  });
}

function defaultStripeBackground(background: string, foreground: string) {
  const base = hexToRgb(background)!;
  const ink = hexToRgb(foreground)!;
  return rgbToHex({
    r: base.r * 0.92 + ink.r * 0.08,
    g: base.g * 0.92 + ink.g * 0.08,
    b: base.b * 0.92 + ink.b * 0.08,
  });
}

async function addDataset(
  deck: pptxgen,
  slide: pptxgen.Slide,
  board: Board,
  source: PresentationSlide,
  node: BoardNode,
  surface: string,
) {
  const { data } = node,
    bounds = box(node);
  const result = data.resultSetId
    ? await api<ResultSet>(
        "/api/result-sets/" + encodeURIComponent(data.resultSetId),
      )
    : undefined;
  const grid = savedBoardSqlTable(data, result, data.kind === "result");
  if (!grid && !result) throw new Error("Нет данных таблицы.");
  const read = grid
    ? acquireVisualTableSnapshot(grid)
    : acquireTableSnapshot(result!.id);
  const snapshot = await read.promise.finally(() => read.release());
  const table = chartTableData(
    grid ? visualTableResultColumns(grid, result?.columns) : result!.columns,
    snapshot.rows,
    grid
      ? evaluatedVisualTableLayout(
          grid,
          data.table,
          result?.columns,
          data.visibleColumns,
        )
      : (data.view ?? "table") === "table" && data.visibleColumns
        ? selectedTableLayout(result!.columns, data.table, data.visibleColumns)
        : data.table,
    data.visibleColumns,
  );
  if (data.view === "chart") {
    const spec = normalizeChartSpec(table.columns, data.chart);
    if (
      !["bar", "line", "area", "histogram", "sparkline"].includes(spec.kind) ||
      spec.markRules?.length ||
      Object.keys(spec.seriesStyles ?? {}).length
    )
      return addRenderedNode(slide, board, source, node);
    const series = tableChartSeries(table, spec);
    if (!series.length) throw new Error("Нет рядов для графика.");
    const categories =
      spec.kind === "bar" && spec.stacked && spec.series
        ? series[0].xCategories
        : undefined;
    // Native charts use one workbook cell for every series and category pair.
    if (categories && categories.length * series.length > CHART_POINT_LIMIT)
      return addRenderedNode(slide, board, source, node);
    const labels = categories?.map((x) => series[0].categoryLabels?.[x] ?? x);
    const chart = series.map((item) => {
      if (categories && labels) {
        const byCategory = new Map(
          item.data.map(([x, value]) => [String(x), value]),
        );
        return {
          name: item.name,
          labels,
          values: categories.map((x) => byCategory.get(x) ?? null),
        };
      }
      return {
        name: item.name,
        labels: item.data.map(
          ([x], i) => item.displayData?.[i]?.x ?? String(x ?? ""),
        ),
        values: item.data.map(([, value]) => value),
      };
    });
    const kind =
      spec.kind === "area"
        ? deck.ChartType.area
        : ["line", "sparkline"].includes(spec.kind)
          ? deck.ChartType.line
          : deck.ChartType.bar;
    const colors = presentationColors(surface);
    slide.addChart(kind, chart, {
      ...bounds,
      showLegend: spec.legend,
      showTitle: false,
      catAxisLabelColor: hex(colors.muted),
      valAxisLabelColor: hex(colors.muted),
      dataLabelColor: hex(colors.text),
      legendColor: hex(colors.text),
      catAxisLabelFontFace: officeFonts.sans,
      valAxisLabelFontFace: officeFonts.sans,
      catAxisLabelFontSize: 12,
      valAxisLabelFontSize: 12,
      dataLabelFontSize: 12,
      legendFontSize: 12,
      valGridLine: {
        style: spec.showGrid === false ? "none" : "solid",
        color: hex(colors.grid),
        size: 0.5,
      },
      catAxisTitle: spec.xLabel,
      valAxisTitle: spec.yLabel,
      legendPos: spec.legendPosition
        ? ({ top: "t", bottom: "b", left: "l", right: "r" } as const)[
            spec.legendPosition
          ]
        : "b",

      showValue: spec.showLabels,
      barDir: spec.orientation === "horizontal" ? "bar" : "col",
      barGrouping: spec.stacked ? "stacked" : "clustered",
      chartColors: series.map((item, i) =>
        hex(chartSeriesColor(spec, item, i)),
      ),
      catAxisHidden: spec.showXAxis === false,
      valAxisHidden: spec.showYAxis === false,
    });
    return;
  }
  const appearance = data.table?.appearance;
  const colors = appearance ? presentationColors(surface) : undefined;
  const ink = tableInk(appearance);
  const rowColor = ink.row ?? colors?.text ?? "#182033";
  const rowBackground = appearance?.rowBackground ?? surface;
  const headerBackground = appearance
    ? (appearance.headerBackground ?? surface)
    : "#DBEAFE";
  const headerFont = officeFont(
    appearance?.headerFontFamily,
    appearance?.headerFontSize,
  );
  const rowFont = officeFont(appearance?.rowFontFamily, appearance?.rowFontSize);
  const header: pptxgen.TableRow = table.columns.map((col) => ({
    text: col.name,
    options: {
      ...headerFont,
      align: appearance?.headerAlign,
      bold: true,
      fill: { color: hex(headerBackground) },
      color: hex(ink.header ?? colors?.muted ?? "#182033"),
    },
  }));
  // A board table scrolls within its card. Export the rows visible at the initial scroll position.
  const cardHeight = node.height ?? 300;
  const headerHeight = Math.min(
    cardHeight,
    tableTextHeight(appearance?.headerFontSize, 28),
  );
  const rowHeight = tableTextHeight(appearance?.rowFontSize, 28);
  const rowCount = Math.floor((cardHeight - headerHeight) / rowHeight);
  const stripe = appearance?.striped
    ? (appearance.alternateBackground ??
      defaultStripeBackground(rowBackground, rowColor))
    : undefined;
  const rows = table.rows.slice(0, rowCount).map((row, index) => {
    const fill = index % 2 === 1 && stripe ? stripe : rowBackground;
    return row.map((cell, i) => ({
      text: formatTableCell(cell, table.columns[i], table.columns[i].options)
        .text,
      options: {
        ...rowFont,
        ...(index % 2 === 1 && ink.alternate && { color: hex(ink.alternate) }),
        align: table.columns[i].options.align ?? appearance?.rowAlign,
        fill: appearance ? { color: hex(fill) } : undefined,
      },
    }));
  });
  const renderedRowHeight =
    data.tableFillHeight && rows.length
      ? (cardHeight - headerHeight) / rows.length
      : rowHeight;
  const widths = table.columns.map((c) => c.options.width ?? 120);
  const total = widths.reduce((a, b) => a + b, 0);
  const line = { color: hex(colors?.grid ?? "#CFD8E3"), pt: 0.5 };
  const hidden: pptxgen.BorderProps = { type: "none" };
  const horizontal = appearance?.horizontalLines === false ? hidden : line;
  const vertical = appearance?.verticalLines === false ? hidden : line;
  slide.addTable([header, ...rows], {
    ...bounds,
    h: (headerHeight + rows.length * renderedRowHeight) / units,
    colW: widths.map((w) => (bounds.w * w) / total),
    autoPage: false,
    rowH: [headerHeight / units, ...rows.map(() => renderedRowHeight / units)],
    margin: 0.02,
    fontSize: 8,
    color: hex(rowColor),
    border: [horizontal, vertical, horizontal, vertical],
  });
}

async function buildPowerPointDeck(board: Board) {
  const deck = new pptxgen();
  deck.layout = "LAYOUT_WIDE";
  deck.theme = {
    headFontFace: officeFonts.sans,
    bodyFontFace: officeFonts.sans,
  };
  deck.title = board.name;
  deck.author = "Miracle";
  const slides = board.document.slides?.filter((s) => !s.skipped) ?? [];
  if (!slides.length) throw new Error("Нет слайдов для экспорта.");
  const richSlides = new Set<number>();
  for (const [slideIndex, source] of slides.entries()) {
    const slide = deck.addSlide();
    const nodes = board.document.nodes.filter((n) => n.slideId === source.id);
    const surfaces = frameChildSurfaces(nodes);
    background(
      slide,
      source,
      nodes,
      board.document.edges.filter((e) => e.slideId === source.id),
    );
    if (source.speakerNotes) slide.addNotes(source.speakerNotes);
    for (const node of [...nodes].sort(
      (a, b) =>
        Number(b.data.kind === "frame") - Number(a.data.kind === "frame"),
    )) {
      const { data } = node,
        bounds = box(node);
      const surface = surfaces.get(node.id) ?? source.background;
      try {
        if (data.kind === "image") await addImage(slide, node);
        else if (data.view === "custom")
          await addRenderedNode(slide, board, source, node);
        else if (data.kind === "table" || data.kind === "result")
          await addDataset(deck, slide, board, source, node, surface);
        else if (data.kind === "frame")
          slide.addShape(
            data.frame.cornerRadius
              ? deck.ShapeType.roundRect
              : deck.ShapeType.rect,
            {
              ...bounds,
              rectRadius: (data.frame.cornerRadius ?? 0) / units,
              fill: { color: hex(data.frame.background) },
              line: { transparency: 100 },
            },
          );
        else if (data.kind === "shape") {
          const shape = resolveShape(data.shape);
          const line: pptxgen.ShapeLineProps = {
            color: hex(shape.stroke),
            width: (shape.strokeWidth * 72) / units,
            transparency: shape.strokeWidth ? (1 - shape.opacity) * 100 : 100,
            dashType:
              shape.strokeStyle === "dashed"
                ? "dash"
                : shape.strokeStyle === "dotted"
                  ? "sysDot"
                  : "solid",
          };
          const endpoints = getNodeLineEndpoints(node);
          if (endpoints) {
            const { start, end } = endpoints;
            slide.addShape(deck.ShapeType.line, {
              x: Math.min(start.x, end.x) / units,
              y: Math.min(start.y, end.y) / units,
              w: Math.abs(end.x - start.x) / units,
              h: Math.abs(end.y - start.y) / units,
              flipH: start.x > end.x,
              flipV: start.y > end.y,
              objectName: bounds.objectName,
              line: {
                ...line,
                beginArrowType: endpoints.startArrow ? "triangle" : "none",
                endArrowType: endpoints.endArrow ? "triangle" : "none",
              },
            });
          } else {
            const types = {
              rectangle: "rect",
              "rounded-rectangle": "rect",
              ellipse: "ellipse",
              triangle: "triangle",
              diamond: "diamond",
              hexagon: "hexagon",
              arrow: "rightArrow",
              line: "line",
            } as const;
            const type = types[shape.type];
            const rectRadius = isRectangularShape(shape.type)
              ? rectangleCornerRadius(bounds.w, bounds.h, shape.cornerRadius)
              : undefined;
            slide.addShape(deck.ShapeType[rectRadius ? "roundRect" : type], {
              rectRadius,
              ...bounds,
              rotate: shape.rotation,
              line,
              fill:
                shape.fill === "transparent"
                  ? { transparency: 100 }
                  : {
                      color: hex(shape.fill),
                      transparency: (1 - shape.opacity) * 100,
                    },
            });
            if (data.text)
              slide.addText(data.text, {
                ...bounds,
                ...textOptions(shape),
                rotate: shape.rotation,
              });
          }
        } else {
          const style = resolveTextStyle({
            textColor: presentationColors(surface).text,
            ...data.textStyle,
          });
          const text = data.text ?? "";
          const formatted =
            data.kind === "text" && data.textRuns?.length
              ? powerPointTextRuns(text, data.textRuns, style)
              : undefined;
          const runs = formatted?.length ? formatted : undefined;
          if (runs) richSlides.add(slideIndex + 1);
          slide.addText(runs ?? text, {
            ...bounds,
            ...textOptions(style),
            // PptxGenJS inherits the box's bold when a run sets bold: false.
            ...(runs && { bold: undefined }),
            ...(data.kind === "note" && {
              fill: { color: hex(data.color ?? "#fff2ad") },
            }),
          });
        }
      } catch (error) {
        throw new Error(
          `Слайд «${source.title}», блок «${data.title || node.id}»: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
  return { deck, richSlides };
}

export async function buildPresentationPowerPoint(board: Board) {
  return (await buildPowerPointDeck(board)).deck;
}

export async function exportPresentationPowerPoint(board: Board) {
  const { deck, richSlides } = await buildPowerPointDeck(board);
  const fileName =
    (board.name.replace(/[\\/:*?"<>|]/g, "_").trim() || "Презентация") + ".pptx";
  if (!richSlides.size) {
    await deck.writeFile({ fileName, compression: true });
    return;
  }
  const bytes = (await deck.write({ outputType: "uint8array" })) as Uint8Array;
  const zip = await JSZip.loadAsync(bytes);
  await Promise.all(
    Array.from(richSlides, async (number) => {
      const path = `ppt/slides/slide${number}.xml`;
      const xml = await zip.file(path)!.async("string");
      zip.file(path, fixTextRunParagraphs(xml));
    }),
  );
  const blob = await zip.generateAsync({
    type: "blob",
    compression: "DEFLATE",
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
