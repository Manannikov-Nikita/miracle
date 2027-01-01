import pptxgen from "pptxgenjs";
import JSZip from "jszip";
import {
  CYLINDER_FACE_OPACITY,
  getNodeLineEndpoints,
  getNodeRotation,
  SHAPE_CURVES,
  type ShapeCurveCommand,
} from "../../shared/board-geometry";
import { frameChildSurfaces } from "../../shared/board-frames";
import { paddingSides, type BoardPadding } from "../../shared/board-padding";
import { boardImageUrl } from "../../shared/board-images";
import { presentationImageCanvas } from "./presentation-image";
import {
  CHART_POINT_LIMIT,
  chartMetricName,
  chartSeriesColor,
} from "../../shared/chart-appearance";
import { formatChartDate } from "../../shared/chart-date";
import { hasChartAggregation } from "../../shared/chart-aggregates";
import { presentationSize } from "../../shared/presentation";
import {
  isRectangularShape,
  rectangleCornerRadii,
  resolveShape,
  type ResolvedShape,
  type ShapeCornerRadii,
} from "../../shared/shapes";
import { textSegments } from "../../shared/text-runs";
import { isLocalFont, resolveTextStyle, type TextFont, type TextStyleRun } from "../../shared/text-style";
import { fontLabel } from "./text-fonts";
import type {
  Board,
  BoardNode,
  BoardEdge,
  ChartSpec,
  PresentationSlide,
  ResultSet,
} from "../../shared/types";
import { resolveTableColor, type TableViewColumn } from "../../shared/tableTypes";
import { visualTableCaption } from "../../shared/visual-table";
import {
  createTableFormatLookup,
  type TableFormatStyle,
} from "../../shared/visual-table-format";
import { tableCellDisplay } from "./table-cell-display";
import { api } from "../api";
import { readFonts } from "../font-preferences";
import { mixTableColors, presentationTableStyle } from "./presentation-table-style";
import { tableCellTint } from "./tableModel";
import {
  evaluatedVisualTableLayout,
  savedBoardSqlTable,
  selectedTableLayout,
  visualTableResultColumns,
} from "./board-sql-table";
import {
  chartBindingError,
  chartTableData,
  normalizeChartSpec,
  tableChartSeries,
} from "./chartTableModel";
import { isPercentStack } from "./chart-kit/cartesian-stacks";
import { histogramRange } from "./chart-kit/histogram-display";
import {
  hasAxisFormat,
  inheritedAxisStyle,
  resolvedChartFormat,
} from "./chart-number";
import { chartSurfaceColors, chartSurfacePadding, resolveChartSurface } from "./chart-surface";
import { edgeAppearance, edgeGeometry } from "./edge-appearance";
import { documentEdgeGeometry } from "./edge-geometry";
import { presentationColors } from "./presentation-colors";
import { tableInk, tableTextHeight } from "./table-appearance";
import { formattedListText } from "./text-list";
import {
  acquireTableSnapshot,
  acquireVisualTableSnapshot,
} from "./tableSnapshot";

const hex = (color: string) => color.replace(/^#/, "");
function officePadding(node: BoardNode, padding?: BoardPadding) {
  const { top, right, bottom, left } = paddingSides(padding);
  // Keep the content rectangle positive even for tiny boxes.
  const x = Math.max(0, Math.min(1, ((node.width ?? 480) - 1) / Math.max(1, left + right)));
  const y = Math.max(0, Math.min(1, ((node.height ?? 300) - 1) / Math.max(1, top + bottom)));
  return { top: top * y, right: right * x, bottom: bottom * y, left: left * x };
}
function officeMargins(units: number, padding?: BoardPadding): pptxgen.Margin {
  const { top, right, bottom, left } = paddingSides(padding);
  // PptxGenJS 4 serializes text box margins as lIns, rIns, bIns, tIns.
  return [left * 72 / units, right * 72 / units, bottom * 72 / units, top * 72 / units];
}
const box = (node: BoardNode, units: number) => ({
  x: node.position.x / units,
  y: node.position.y / units,
  w: (node.width ?? 480) / units,
  h: (node.height ?? 300) / units,
  objectName: node.data.title || node.id,
});

function officeRectangle(
  w: number,
  h: number,
  radius: number | ShapeCornerRadii,
): Pick<pptxgen.ShapeProps, "rectRadius" | "points"> {
  const { topLeft: tl, topRight: tr, bottomRight: br, bottomLeft: bl } =
    rectangleCornerRadii(w, h, radius);
  if (tl === tr && tl === br && tl === bl) return { rectRadius: tl };

  // DrawingML arcs start at the current point and sweep clockwise.
  const points: NonNullable<pptxgen.ShapeProps["points"]> = [{ x: tl, y: 0 }];
  function arc(x: number, y: number, r: number, stAng: number) {
    if (r > 0) points.push({
      x, y, curve: { type: "arc", hR: r, wR: r, stAng, swAng: 90 },
    });
  }
  points.push({ x: w - tr, y: 0 });
  arc(w, tr, tr, 270);
  points.push({ x: w, y: h - br });
  arc(w - br, h, br, 0);
  points.push({ x: bl, y: h });
  arc(0, h - bl, bl, 90);
  points.push({ x: 0, y: tl });
  arc(tl, 0, tl, 180);
  points.push({ close: true });
  return { points };
}

// PptxGenJS 4.0.1 supports custGeom but omits it from SHAPE_NAME.
const customGeometry = "custGeom" as pptxgen.SHAPE_NAME;

function officeCurve(
  commands: readonly ShapeCurveCommand[],
  w: number,
  h: number,
): NonNullable<pptxgen.ShapeProps["points"]> {
  // DrawingML points use the local shape dimensions, including later subpaths.
  return commands.map(command => {
    if (command[0] === "Z") return { close: true };
    if (command[0] === "C") {
      const [, x1, y1, x2, y2, x, y] = command;
      return {
        x: w * x / 100, y: h * y / 100,
        curve: {
          type: "cubic",
          x1: w * x1 / 100, y1: h * y1 / 100,
          x2: w * x2 / 100, y2: h * y2 / 100,
        },
      };
    }
    return { moveTo: command[0] === "M", x: w * command[1] / 100, y: h * command[2] / 100 };
  });
}

function addOfficeShape(
  slide: pptxgen.Slide,
  shape: ResolvedShape,
  bounds: ReturnType<typeof box>,
  line: pptxgen.ShapeLineProps,
) {
  const { type, fill, fillOpacity, rotation: rotate } = shape;
  const { w, h } = bounds;
  const props = {
    ...bounds, rotate, line,
    fill: fill === "transparent"
      ? undefined
      : { color: hex(fill), transparency: (1 - fillOpacity) * 100 },
  };
  if (isRectangularShape(type) || type === "pill") {
    const rectangle = officeRectangle(w, h, shape.cornerRadius);
    const geometry = rectangle.points ? customGeometry : rectangle.rectRadius ? "roundRect" : "rect";
    slide.addShape(geometry, { ...props, ...rectangle });
    return;
  }
  const curve = SHAPE_CURVES[type];
  if (curve) {
    slide.addShape(customGeometry, { ...props, points: officeCurve(curve.outline, w, h) });
    if (curve.face) {
      // Share the rotation centre with the body even for a vertical end cap.
      slide.addShape(customGeometry, {
        ...props,
        objectName: bounds.objectName + " · торец",
        points: officeCurve(curve.face, w, h),
        fill: fill === "transparent"
          ? undefined
          : { color: "000000", transparency: (1 - fillOpacity * CYLINDER_FACE_OPACITY) * 100 },
      });
    }
    return;
  }
  const preset = type === "arrow" ? "rightArrow" : type;
  slide.addShape(preset as pptxgen.SHAPE_NAME, props);
}

// A PowerPoint text run names one installed face; CSS fallback lists and web fonts
// do not travel with the file. Use common Office faces for the five base roles.
const officeFonts = {
  sans: "Arial",
  serif: "Georgia",
  display: "Arial Narrow",
  humanist: "Trebuchet MS",
  mono: "Courier New",
  caveat: "Caveat",
  marck: "Marck Script",
  pressStart: "Press Start 2P",
  rubikPixels: "Rubik Pixels",
  onest: "Onest",
  arial: "Arial",
  arialBlack: "Arial Black",
  helveticaNeue: "Helvetica Neue",
} as const;

function officeFont(units: number, family?: TextFont, size?: number) {
  // A local cell rule can override just one of the inherited font properties.
  return {
    ...(family && { fontFace: isLocalFont(family) ? fontLabel(family) : officeFonts[family] }),
    ...(size !== undefined && { fontSize: (size * 72) / units }),
  };
}

function officeCellFormat(
  units: number,
  style?: TableFormatStyle,
): pptxgen.TableCellProps | undefined {
  if (!style) return;
  const color =
    style.textColor ?? (style.background && presentationColors(style.background).text);
  return {
    ...(style.background && { fill: { color: hex(style.background) } }),
    ...(color && { color: hex(color) }),
    ...(style.textAlign && { align: style.textAlign }),
    ...(style.verticalAlign && { valign: style.verticalAlign }),
    // PptxGenJS 4 uses the same paragraph writer for cells and text boxes.
    ...(style.lineHeight && { lineSpacingMultiple: style.lineHeight }),
    ...officeFont(units, style.fontFamily, style.fontSize),
    ...(style.bold !== undefined && { bold: style.bold }),
    ...(style.italic && { italic: true }),
    ...(style.underline && { underline: { style: "sng" as const } }),
  };
}

function officeRowHeight(fontSize?: number, styles?: TableFormatStyle[]) {
  let height = tableTextHeight(fontSize, 28);
  for (const style of styles ?? []) {
    if (style.fontSize || style.lineHeight)
      height = tableTextHeight(style.fontSize ?? fontSize, height, style.lineHeight);
  }
  return height;
}

function textOptions(
  units: number,
  style: ReturnType<typeof resolveTextStyle>,
): pptxgen.TextPropsOptions {
  return {
    ...officeFont(units, style.fontFamily, style.fontSize),
    color: hex(style.textColor),
    align: style.textAlign,
    valign: style.verticalAlign,
    lineSpacingMultiple: style.lineHeight,
    bold: style.bold,
    italic: style.italic,
    underline: style.underline ? { style: "sng" } : undefined,
    margin: 0,
    breakLine: false,
  };
}

function powerPointTextRuns(
  units: number,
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
          ...officeFont(
            units,
            segment.fontFamily ?? style.fontFamily,
            segment.fontSize ?? style.fontSize,
          ),
          color: hex(segment.textColor ?? style.textColor),
          lineSpacingMultiple: segment.lineHeight === "auto" ? undefined : segment.lineHeight ?? style.lineHeight,
          bold: segment.bold ?? style.bold,
          italic: segment.italic ?? style.italic,
          underline:
            (segment.underline ?? style.underline)
              ? { style: "sng" }
              : undefined,
          strike: segment.strikethrough,
          breakLine,
        },
      });
    }
  }
  if (result.at(-1)?.options?.breakLine)
    result.push({ text: "", options: { lineSpacingMultiple: style.lineHeight } });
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

function drawEdge(
  context: CanvasRenderingContext2D,
  edge: BoardEdge,
  nodes: BoardNode[],
) {
  const geometry = documentEdgeGeometry(edge, nodes);
  if (!geometry) return;
  const style = edgeAppearance(edge.appearance);
  const [path] = edgeGeometry(geometry, edge.appearance, edge.bend);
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
    context.fillText(edge.label, center.x + (edge.labelOffset?.x ?? 0), center.y + (edge.labelOffset?.y ?? 0) - 4);
  }
  context.restore();
}

function background(
  slide: pptxgen.Slide,
  source: PresentationSlide,
  units: number,
  nodes: BoardNode[],
  edges: BoardEdge[],
) {
  slide.background = { color: hex(source.background) };
  if (!source.backgroundGradient && !edges.length) return;
  const { width, height } = presentationSize(source);
  const ctx = layerCanvas(width, height);
  if (source.backgroundGradient) {
    const radians = ((source.backgroundGradient.angle ?? 135) * Math.PI) / 180;
    const dx = Math.sin(radians),
      dy = -Math.cos(radians);
    const extent = (Math.abs(width * dx) + Math.abs(height * dy)) / 2;
    const gradient = ctx.createLinearGradient(
      width / 2 - dx * extent,
      height / 2 - dy * extent,
      width / 2 + dx * extent,
      height / 2 + dy * extent,
    );
    gradient.addColorStop(0, source.background);
    gradient.addColorStop(1, source.backgroundGradient.endColor);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
  }
  for (const edge of edges) drawEdge(ctx, edge, nodes);
  slide.addImage({
    data: ctx.canvas.toDataURL(),
    x: 0,
    y: 0,
    w: width / units,
    h: height / units,
    objectName: "Фон и связи",
  });
}

async function addImage(
  slide: pptxgen.Slide,
  node: BoardNode,
  sourceSlide: PresentationSlide,
  bounds: ReturnType<typeof box>,
) {
  const image = node.data.image;
  if (!image) throw new Error("Отсутствует изображение.");
  const source = new Image();
  source.src = boardImageUrl(image.id);
  await source.decode();
  const canvas = presentationImageCanvas(node, source, presentationSize(sourceSlide));
  slide.addImage({
    ...bounds,
    rotate: getNodeRotation(node),
    data: canvas.toDataURL(),
    altText: image.alt ?? image.name,
  });
  canvas.width = canvas.height = 0;
}

async function addRenderedNode(
  slide: pptxgen.Slide,
  board: Board,
  source: PresentationSlide,
  node: BoardNode,
  bounds: ReturnType<typeof box>,
) {
  const { captureSlide } = await import("./presentation-export");
  const w = node.width ?? 480,
    h = node.height ?? 300;
  const context = layerCanvas(Math.ceil(w), Math.ceil(h));
  // Keep the frame chain in slide coordinates. Removing the parent changes
  // both the rendered background and the ink selected by PresentationScene.
  const nodes = [node];
  const parents = new Map<string, BoardNode>();
  for (const candidate of board.document.nodes) {
    if (candidate.data.kind === "frame" && candidate.slideId === source.id)
      for (const id of candidate.data.frame.childIds)
        parents.set(id, candidate);
  }
  let child = node;
  while (parents.has(child.id)) {
    const parent = parents.get(child.id)!;
    if (parent.data.kind !== "frame") break;
    nodes.unshift({
      ...parent,
      data: {
        ...parent.data,
        frame: { ...parent.data.frame, childIds: [child.id] },
      },
    });
    parents.delete(child.id);
    child = parent;
  }
  const canvas = await captureSlide(
    { ...board, document: { ...board.document, nodes, edges: [] } },
    source,
    node.data.kind === "function-plot" || node.data.kind === "drawing" ? "transparent-plot" : "slide",
  );
  context.drawImage(canvas, -node.position.x, -node.position.y);
  slide.addImage({
    ...bounds,
    data: context.canvas.toDataURL(),
    altText: node.data.title,
  });
}

// Keep the values in their source units in both the workbook and cache.
// Excel multiplies by 100 only for an unquoted percent sign.
function chartFormatCode(spec: ChartSpec, columns: TableViewColumn[]) {
  const axis = spec.kind === "histogram" ? "frequency" : "left";
  const settings = spec.axisSettings?.[axis];
  const inherited = inheritedAxisStyle(spec, axis, columns)?.options;
  // Office applies a single data label format to all series on this axis.
  // Preserve custom text and heterogeneous formats in a rendered snapshot.
  if (axis === "left" && !spec.countRows) {
    for (const { id, options } of columns) {
      if (!spec.y.includes(id)) continue;
      if (options.mappings?.length) return;
      if (hasAxisFormat(spec, axis)) continue;
      if (options.format === "duration") return;
      const styled =
        (options.format && options.format !== "auto") ||
        options.prefix ||
        options.suffix;
      if (styled && !inherited) return;
    }
  }
  const format = resolvedChartFormat(spec, axis, columns);
  const percent = format === "percent" || format === "percent100";
  const scale = percent ? "none" : (settings?.scale ?? "none");
  const [commas, label] = {
    none: ["", ""],
    thousand: [",", "тыс."],
    million: [",,", "млн"],
    billion: [",,,", "млрд"],
  }[scale];
  const currency =
    inherited?.format === "currency"
      ? { RUB: "₽", USD: "$", EUR: "€" }[inherited.currency ?? "RUB"]
      : "";
  const decimals =
    settings?.decimals ?? inherited?.decimals ?? (currency ? 2 : undefined);
  const literal = (text: string) =>
    text ? '"' + text.replaceAll('"', '"\\""') + '"' : "";
  const prefix = literal((inherited?.prefix ?? "") + currency);
  const unit = [label, settings?.unit?.trim()].filter(Boolean).join(" ");
  const suffix = literal(
    (format === "percent100" ? "%" : "") +
      (unit ? " " + unit : "") +
      (inherited?.suffix ?? ""),
  );
  if (
    !percent &&
    (format === "auto" || format === "compact") &&
    decimals === undefined &&
    !commas
  )
    return prefix + "General" + suffix;
  const precision =
    decimals !== undefined
      ? "0".repeat(decimals)
      : format === "integer"
        ? ""
        : format === "decimal" || percent
          ? "##"
          : "######";
  return (
    prefix +
    (percent ? "0" : "#,##0") +
    (precision ? "." + precision : "") +
    commas +
    (format === "percent" ? "%" : "") +
    suffix
  );
}

type ChartGrouping = "standard" | "stacked" | "clustered";

// PptxGenJS 4 serializes worksheet numbers with `value || ""`, discarding
// numeric zero. A literal "0" still becomes <v>0</v> in a numeric cell.
const workbookValue = (value: number | null) => (value === 0 ? "0" : value);

async function addDataset(
  deck: pptxgen,
  slide: pptxgen.Slide,
  board: Board,
  source: PresentationSlide,
  node: BoardNode,
  units: number,
  frameSurface: string | undefined,
  tableFont: TextFont,
  groupings: ChartGrouping[],
) {
  const { data } = node,
    bounds = box(node, units);
  // The editable Office series use the raw table, before the chart's own
  // filters, grouping and virtual metrics. Capture the projected chart instead.
  const spec = data.view === "chart" && data.chart;
  if (spec && (spec.kind === "gantt" || hasChartAggregation(spec) || spec.analysis?.month || spec.analysis?.filter))
    return addRenderedNode(slide, board, source, node, bounds);
  const surface = frameSurface ?? source.background;
  const result = data.resultSetId
    ? await api<ResultSet>(
        "/api/result-sets/" + encodeURIComponent(data.resultSetId),
      )
    : undefined;
  const grid = savedBoardSqlTable(data, result, data.kind === "result");
  if (!grid && !result) throw new Error("Нет данных таблицы.");
  // A transformed table owns its output styles independently of its source sheet.
  const sheet =
    data.view === "chart" || data.table?.pivot || data.table?.reshape || data.table?.nesting
      ? undefined
      : grid;
  const formatting = data.view === "chart" ? undefined
    : sheet ? sheet.formatting : data.table?.formatting;
  const formatCell = formatting && createTableFormatLookup(formatting);
  const needsRowIds = formatting?.some(({ target }) => "rowId" in target);
  const read = grid
    ? acquireVisualTableSnapshot(grid, {
        // Pivot identities come from the group keys, not individual input rows.
        includeRowIds: needsRowIds && !data.table?.pivot && data.table?.reshape?.kind !== "pivot",
      })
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
    true,
    false,
    needsRowIds && !sheet ? { rowIds: snapshot.rowIds } : undefined,
  );
  if (data.view === "chart") {
    const problem = chartBindingError(table.columns, data.chart);
    if (problem) throw new Error(problem);
    const spec = data.chart ?? normalizeChartSpec(table.columns);
    const format = chartFormatCode(spec, table.columns);
    const stacked = Boolean(
      spec.stacked && spec.series && spec.kind !== "sparkline",
    );
    const xAxis = spec.axisSettings?.x;
    const horizontal = spec.kind === "bar" && spec.orientation === "horizontal";
    if (
      !["bar", "line", "area", "histogram", "sparkline"].includes(spec.kind) ||
      !format ||
      format.length > 255 ||
      /[\x00-\x1f]/.test(format) ||
      (spec.kind === "sparkline" && spec.kpi?.enabled) ||
      // PptxGenJS showValue would replace the chosen captions with Y values.
      (spec.showLabels && spec.labelColumn !== undefined) ||
      // Office can skip category labels, but not individual value labels.
      (horizontal &&
        spec.showXAxis !== false &&
        spec.xLabelStep !== undefined) ||
      // Office renders the bins as categories, without a numeric X range.
      (spec.kind === "histogram" &&
        (xAxis?.min !== undefined ||
          xAxis?.max !== undefined ||
          xAxis?.step !== undefined)) ||
      isPercentStack(spec) ||
      // Office stacks every series together, Miracle groups by metric too.
      (stacked && spec.y.length > 1) ||
      spec.markRules?.some(({ style }) => Object.keys(style).length > 0)
    )
      return addRenderedNode(slide, board, source, node, bounds);
    const series = tableChartSeries(table, spec);
    if (!series.length) throw new Error("Нет рядов для графика.");
    // Office supports plain series colors. More detailed paint needs the
    // rendered chart, but inactive saved colors do not affect the export.
    if (
      series.some(({ seriesStyle }) =>
        Object.keys(seriesStyle ?? {}).some((key) => key !== "color"),
      )
    )
      return addRenderedNode(slide, board, source, node, bounds);
    // PptxGenJS takes the spreadsheet's row labels from series zero but writes
    // each chart cache independently. Align every series before either is made.
    const categories = series[0].xCategories;
    if (categories && categories.length * series.length > CHART_POINT_LIMIT)
      return addRenderedNode(slide, board, source, node, bounds);
    const labels = categories?.map((x) =>
      formatChartDate(
        series[0].categoryLabels?.[x] ?? x,
        spec.categoryDateFormat,
      ),
    );
    const intervals = series[0].histogramBins?.map((bin, i, bins) =>
      histogramRange(
        bin,
        i === bins.length - 1,
        resolvedChartFormat(spec, "x", table.columns),
        spec,
        table.columns,
      ),
    );
    if (
      categories &&
      series.some(
        (item) =>
          new Set(item.data.map(([x]) => String(x))).size !== item.data.length,
      )
    )
      return addRenderedNode(slide, board, source, node, bounds);
    // Office links the legend caption to a header in the embedded XLSX table.
    // Headers must stay nonempty and unique, including the category Column1.
    const captions = series.map((item) => item.caption ?? item.name);
    const headers = new Map([["column1", 1]]);
    const chart = series.map((item, index) => {
      const base =
        captions[index].trim() || item.name.trim() || `Ряд ${index + 1}`;
      const key = base.toLowerCase();
      let suffix = headers.get(key) ?? 1;
      let name = base;
      while (headers.has(name.toLowerCase())) name = `${base} (${++suffix})`;
      headers.set(key, suffix);
      headers.set(name.toLowerCase(), 1);
      if (categories && labels) {
        const byCategory = new Map(
          item.data.map(([x, value]) => [String(x), value]),
        );
        return {
          name,
          labels,
          values: categories.map((x) =>
            workbookValue(byCategory.get(x) ?? null),
          ),
        };
      }
      return {
        name,
        labels:
          intervals ??
          item.data.map(
            ([x], i) => item.displayData?.[i]?.x ?? String(x ?? ""),
          ),
        values: item.data.map(([, value]) => workbookValue(value)),
      };
    });
    const kind =
      spec.kind === "area"
        ? deck.ChartType.area
        : ["line", "sparkline"].includes(spec.kind)
          ? deck.ChartType.line
          : deck.ChartType.bar;
    const palette = series.map((item, i) => chartSeriesColor(spec, item, i));
    const { fill, visible } = resolveChartSurface(
      spec,
      palette,
      surface,
      frameSurface ? undefined : source.backgroundGradient?.endColor,
    );
    const colors = chartSurfaceColors(visible);
    const histogram = spec.kind === "histogram";
    const axis = spec.axisSettings?.[histogram ? "frequency" : "left"];
    const xLabel = histogram
      ? table.columns.find((c) => c.id === spec.x)?.name
      : spec.xLabel;
    // With no metric prefix in the legend, keep the measure on its axis.
    const singleMetric = spec.countRows
      ? "Количество строк"
      : spec.y.length === 1 && spec.kind !== "sparkline"
        ? chartMetricName(spec, spec.y[0]) ?? table.columns.find((c) => c.id === spec.y[0])?.name
        : undefined;
    const yLabel = histogram ? "Частота" : (spec.yLabel ?? singleMetric);
    const grouping = stacked
      ? "stacked"
      : kind === deck.ChartType.bar
        ? "clustered"
        : "standard";
    groupings.push(grouping);
    const padding = officePadding(node, chartSurfacePadding(spec.surface, fill));
    const radius = (fill ? (spec.surface?.radius ?? 8) : 0) / units;
    if (fill) {
      slide.addShape(radius ? deck.ShapeType.roundRect : deck.ShapeType.rect, {
        ...bounds,
        objectName: "Фон графика",
        rectRadius: radius,
        fill: { color: hex(fill) },
        line: { transparency: 100 },
      });
    }
    slide.addChart(kind, chart, {
      ...bounds,
      x: bounds.x + padding.left / units,
      y: bounds.y + padding.top / units,
      w: bounds.w - (padding.left + padding.right) / units,
      h: bounds.h - (padding.top + padding.bottom) / units,
      displayBlanksAs: "gap",
      valAxisMinVal: axis?.min,
      valAxisMaxVal: axis?.max,
      valAxisMajorUnit: axis?.step,
      valAxisLabelFormatCode: format,
      dataLabelFormatCode: format,
      // PptxGenJS escapes format attributes but inserts the cache as raw XML.
      valLabelFormatCode: format
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;"),
      dataLabelPosition:
        spec.kind === "bar" && spec.labelPosition === "inside"
          ? "ctr"
          : undefined,
      showLegend: spec.legend && captions.some((caption) => caption.trim()),
      showTitle: false,
      catAxisLabelColor: hex(colors.muted),
      valAxisLabelColor: hex(colors.muted),
      dataLabelColor: hex(colors.text),
      legendColor: hex(colors.text),
      catAxisLabelFontFace: officeFonts.sans,
      valAxisLabelFontFace: officeFonts.sans,
      catAxisLabelFontSize: 12,
      valAxisLabelFontSize: 12,
      catAxisLabelRotate:
        !horizontal && spec.xLabelAngle ? -spec.xLabelAngle : undefined,
      valAxisLabelRotate:
        horizontal && spec.xLabelAngle ? -spec.xLabelAngle : undefined,
      catAxisLabelFrequency: horizontal ? undefined : spec.xLabelStep?.toString(),
      dataLabelFontSize: 12,
      legendFontSize: 12,
      valGridLine: {
        style: spec.showGrid === false ? "none" : "solid",
        color: hex(colors.grid),
        size: 0.5,
      },
      catAxisTitle: xLabel,
      valAxisTitle: yLabel,
      showCatAxisTitle: Boolean(xLabel) && spec.showXAxis !== false,
      showValAxisTitle: Boolean(yLabel) && spec.showYAxis !== false,
      catAxisTitleColor: hex(colors.text),
      valAxisTitleColor: hex(colors.text),
      legendPos: spec.legendPosition
        ? ({ top: "t", bottom: "b", left: "l", right: "r" } as const)[
            spec.legendPosition
          ]
        : "b",

      showValue: spec.showLabels,
      barDir: spec.orientation === "horizontal" ? "bar" : "col",
      barGrouping: grouping,
      chartColors: palette.map(hex),
      catAxisHidden: spec.showXAxis === false,
      valAxisHidden: spec.showYAxis === false,
    });
    return;
  }
  const backing = data.slideTable?.surface;
  const style = presentationTableStyle(
    data.table?.appearance,
    backing,
    surface,
    frameSurface ? undefined : source.backgroundGradient?.endColor,
  );
  const padding = officePadding(node, style.padding);
  const padded = Object.values(padding).some(value => value > 0);
  const tableWidth = bounds.w - (padding.left + padding.right) / units;
  if (padded && style.fill) {
    slide.addShape(deck.ShapeType.rect, {
      ...bounds,
      objectName: "Фон таблицы",
      fill: { color: hex(style.fill) },
      line: { transparency: 100 },
    });
  }
  const tableSurface = style.fill ?? surface;
  const appearance = padded
    ? style.appearance
    : data.table?.appearance ?? (backing?.mode === "solid" ? {} : undefined);
  const colors = appearance ? presentationColors(tableSurface) : undefined;
  const ink = tableInk(appearance);
  const rowColor = ink.row ?? colors?.text ?? style.appearance.rowColor;
  const rowBackground = appearance?.rowBackground ?? tableSurface;
  const stripe = appearance?.striped
    ? (appearance.alternateBackground ??
      mixTableColors(rowBackground, rowColor, 0.08))
    : undefined;
  const rowFont = officeFont(
    units,
    appearance?.rowFontFamily ?? tableFont,
    appearance?.rowFontSize,
  );
  const rowOptions = (
    column: TableViewColumn,
    alternate = false,
    tint?: ReturnType<typeof tableCellTint>,
  ) => {
    const fill = alternate && stripe ? stripe : rowBackground;
    const color = tint ? mixTableColors(fill, tint.color, tint.amount) : fill;
    return {
      ...rowFont,
      ...(alternate && ink.alternate && { color: hex(ink.alternate) }),
      align: column.options.align ?? appearance?.rowAlign,
      fill: style.fill || appearance || tint ? { color: hex(color) } : undefined,
    };
  };
  const headerRow = sheet?.headerRow !== false;
  const headerBackground = appearance
    ? (appearance.headerBackground ?? tableSurface)
    : "#DBEAFE";
  const headerOptions = headerRow ? {
    ...officeFont(units, appearance?.headerFontFamily ?? tableFont, appearance?.headerFontSize),
    align: appearance?.headerAlign,
    bold: true,
    fill: { color: hex(headerBackground) },
    color: hex(ink.header ?? colors?.muted ?? "#182033"),
  } : undefined;
  const headerFormats = formatCell && table.columns.map(({ id }) =>
    formatCell({ kind: "headerCell", columnId: id }),
  );
  const emptyCaptions = new Set(
    sheet?.columns.filter(column => !visualTableCaption(sheet, column)).map(column => column.id),
  );
  const header: pptxgen.TableRow = table.columns.map((col, index) => ({
    text: emptyCaptions.has(col.id) ? "" : col.name,
    options: {
      ...(headerOptions ?? rowOptions(col)),
      ...officeCellFormat(units, headerFormats?.[index]),
    },
  }));
  // A board table scrolls within its card. Export the rows visible at the initial scroll position.
  const cardHeight = (node.height ?? 300) - padding.top - padding.bottom;
  const headerHeight = Math.min(
    cardHeight,
    officeRowHeight(headerRow ? appearance?.headerFontSize : appearance?.rowFontSize, headerFormats),
  );
  // Keep the full filtered ranges for the scale even when exporting a slide slice.
  const offset = data.slideTable?.offset ?? 0;
  const end = Math.min(
    table.rows.length,
    offset + (data.slideTable?.limit ?? table.rows.length),
  );
  const rows: pptxgen.TableRow[] = [];
  const heights: number[] = [];
  const rowIds = sheet ? snapshot.rowIds : table.rowIds;
  const columnFormats = formatCell && !rowIds
    ? table.columns.map(({ id }) => formatCell({ kind: "column", columnId: id }))
    : undefined;
  let contentHeight = headerHeight;
  for (let index = offset; index < end; index++) {
    const rowId = rowIds?.[index];
    const formats = formatCell && rowId !== undefined
      ? table.columns.map(({ id }) => formatCell({ kind: "cell", columnId: id, rowId }))
      : columnFormats;
    const height = officeRowHeight(appearance?.rowFontSize, formats);
    if (contentHeight + height > cardHeight) break;
    contentHeight += height;
    heights.push(height);
    const alternate = (index - offset) % 2 === (headerRow ? 1 : 0);
    rows.push(
      table.rows[index].map((cell, i) => {
        const column = table.columns[i];
        const display = tableCellDisplay(cell, column);
        const color = resolveTableColor(display.color);
        const tint = tableCellTint(cell, column.options, table.ranges[column.id], color);
        return {
          text: display.text,
          options: {
            ...rowOptions(column, alternate, tint),
            ...(column.options.display === "color-text" && color && { color: hex(color) }),
            ...officeCellFormat(units, formats?.[i]),
          },
        };
      }),
    );
  }
  // The caption is an ordinary first row when headings are turned off.
  const stretchCount = rows.length + Number(!headerRow);
  const extraHeight =
    data.tableFillHeight && stretchCount
      ? (cardHeight - contentHeight) / stretchCount
      : 0;
  const widths = table.columns.map((c) => c.options.width ?? 120);
  const total = widths.reduce((a, b) => a + b, 0);
  const line = { color: hex(colors?.grid ?? "#CFD8E3"), pt: 0.5 };
  const hidden: pptxgen.BorderProps = { type: "none" };
  const horizontal = appearance?.horizontalLines === false ? hidden : line;
  const vertical = appearance?.verticalLines === false ? hidden : line;
  slide.addTable([header, ...rows], {
    ...bounds,
    x: bounds.x + padding.left / units,
    y: bounds.y + padding.top / units,
    w: tableWidth,
    h: (contentHeight + stretchCount * extraHeight) / units,
    colW: widths.map((w) => (tableWidth * w) / total),
    autoPage: false,
    rowH: [
      (headerHeight + (headerRow ? 0 : extraHeight)) / units,
      ...heights.map((height) => (height + extraHeight) / units),
    ],
    margin: 0.02,
    fontSize: 8,
    color: hex(rowColor),
    border: [horizontal, vertical, horizontal, vertical],
  });
}

async function buildPowerPointDeck(board: Board) {
  const fonts = readFonts();
  const deck = new pptxgen();
  deck.theme = {
    headFontFace: officeFonts.sans,
    bodyFontFace: officeFonts.sans,
  };
  deck.title = board.name;
  deck.author = "Miracle";
  const slides = board.document.slides?.filter((s) => !s.skipped) ?? [];
  if (!slides.length) throw new Error("Нет слайдов для экспорта.");
  // PowerPoint has a single page size for the whole deck.
  const size = presentationSize(slides[0]);
  if (slides.some((slide) => {
    const { width, height } = presentationSize(slide);
    return width !== size.width || height !== size.height;
  })) throw new Error("В PowerPoint все слайды должны быть одного размера. Для разных размеров выберите HTML или PDF.");
  // Both the original 1600 × 900 canvas and the new 1280 × 720 canvas
  // correspond to PowerPoint Widescreen (13⅓ × 7½ inches).
  const legacy = presentationSize();
  const units = size.width === legacy.width && size.height === legacy.height ? 120 : 96;
  if (Math.max(size.width, size.height) / units > 56)
    throw new Error("Слайды слишком велики для PowerPoint. Выберите HTML или PDF.");
  deck.defineLayout({ name: "MIRACLE", width: size.width / units, height: size.height / units });
  deck.layout = "MIRACLE";
  const richSlides = new Set<number>();
  const groupings: ChartGrouping[] = [];
  for (const [slideIndex, source] of slides.entries()) {
    const slide = deck.addSlide();
    const nodes = board.document.nodes.filter((n) => n.slideId === source.id);
    const surfaces = frameChildSurfaces(nodes);
    background(
      slide,
      source,
      units,
      nodes,
      board.document.edges.filter((e) => e.slideId === source.id),
    );
    if (source.speakerNotes) slide.addNotes(source.speakerNotes);
    for (const node of [...nodes].sort(
      (a, b) =>
        Number(b.data.kind === "frame") - Number(a.data.kind === "frame"),
    )) {
      const { data } = node,
        bounds = box(node, units);
      const surface = surfaces.get(node.id) ?? source.background;
      function addText(style: ReturnType<typeof resolveTextStyle>, options: pptxgen.TextPropsOptions) {
        const { text, textRuns } = formattedListText(data.text ?? "", data.textRuns);
        const formatted = textRuns?.length
          ? powerPointTextRuns(units, text, textRuns, style)
          : undefined;
        const runs = formatted?.length ? formatted : undefined;
        if (runs) richSlides.add(slideIndex + 1);
        slide.addText(runs ?? text, {
          ...bounds,
          ...textOptions(units, style),
          // PptxGenJS inherits box flags even when a run explicitly clears
          // them. Rich text already resolves the defaults for each run.
          ...(runs && { bold: undefined, italic: undefined, underline: undefined, lineSpacingMultiple: undefined }),
          ...options,
        });
      }
      try {
        if (data.kind === "image") await addImage(slide, node, source, bounds);
        else if (data.kind === "drawing" || data.kind === "function-plot" || data.view === "custom")
          await addRenderedNode(slide, board, source, node, bounds);
        else if (data.kind === "table" || data.kind === "result")
          await addDataset(
            deck,
            slide,
            board,
            source,
            node,
            units,
            surfaces.get(node.id),
            fonts.table,
            groupings,
          );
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
          const shape = resolveShape(data.shape, presentationColors(surface).text);
          shape.fontFamily = data.shape?.fontFamily ?? fonts.shape;
          const line: pptxgen.ShapeLineProps = {
            color: shape.stroke === "transparent" ? undefined : hex(shape.stroke),
            width: (shape.strokeWidth * 72) / units,
            transparency: shape.strokeWidth && shape.stroke !== "transparent" ? (1 - shape.strokeOpacity) * 100 : 100,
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
            addOfficeShape(slide, shape, bounds, line);
            if (data.text) addText(shape, { rotate: shape.rotation });
          }
        } else {
          const style = resolveTextStyle({
            textColor: presentationColors(surface).text,
            ...data.textStyle,
            fontFamily:
              data.textStyle?.fontFamily ??
              (data.kind === "text" ? fonts.text : undefined),
          });
          addText(style, {
            ...(data.kind === "note" && {
              fill: { color: hex(data.color ?? "#fff2ad") },
            }),
            ...(data.kind === "text" && {
              rotate: data.rotation,
              margin: officeMargins(units, data.textStyle?.padding),
            }),
            ...(data.kind === "text" && data.textStyle?.background &&
              data.textStyle.background !== "transparent" && {
                fill: { color: hex(data.textStyle.background) },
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
  return { deck, richSlides, groupings };
}

export async function buildPresentationPowerPoint(board: Board) {
  const { deck, richSlides, groupings } = await buildPowerPointDeck(board);
  return {
    async write({
      outputType = "blob",
      compression = false,
    }: {
      outputType?: pptxgen.JSZIP_OUTPUT_TYPE;
      compression?: boolean;
    } = {}) {
      if (!richSlides.size && groupings.every((group) => group === "clustered"))
        return deck.write({ outputType, compression });
      const bytes = (await deck.write({
        outputType: "uint8array",
      })) as Uint8Array;
      const zip = await JSZip.loadAsync(bytes);
      for (const number of richSlides) {
        const path = `ppt/slides/slide${number}.xml`;
        const xml = await zip.file(path)!.async("string");
        zip.file(path, fixTextRunParagraphs(xml));
      }
      // PptxGenJS 4 assigns increasing chart IDs across decks. It omits
      // grouping on line charts even when 'stacked' was explicitly set.
      const charts = zip
        .file(/^ppt\/charts\/chart\d+\.xml$/)
        .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
      if (charts.length !== groupings.length)
        throw new Error("Не удалось сопоставить диаграммы PowerPoint.");
      for (const [index, file] of charts.entries()) {
        if (groupings[index] === "clustered") continue;
        const xml = await file.async("string");
        const fixed = xml.replace(
          /(<c:(?:line|area)Chart>)(?:\s*<c:grouping\b[^>]*\/>)?/,
          `$1<c:grouping val="${groupings[index]}"/>`,
        );
        if (fixed !== xml) zip.file(file.name, fixed);
      }
      return zip.generateAsync({
        type: outputType,
        compression: compression ? "DEFLATE" : "STORE",
        mimeType:
          "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      });
    },
  };
}

export async function exportPresentationPowerPoint(board: Board) {
  const deck = await buildPresentationPowerPoint(board);
  const fileName =
    (board.name.replace(/[\\/:*?"<>|]/g, "_").trim() || "Презентация") +
    ".pptx";
  const blob = (await deck.write({
    outputType: "blob",
    compression: true,
  })) as Blob;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
