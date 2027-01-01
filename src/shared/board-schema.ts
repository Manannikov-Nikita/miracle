import { notebookOutputSchema } from "./notebook-output.js";
import { boardFrameSchema, frameMembershipError } from "./board-frames.js";
import { supportsDataRotation } from "./board-geometry.js";
import { BOARD_EDGE_LIMIT, BOARD_NODE_LIMIT } from "./board-limits.js";
import { surfacePaddingSchema } from "./board-padding.js";
import { boardImageSchema } from "./board-images.js";
import { drawingSchema } from "./drawing.js";
import { functionPlotSchema } from "./function-plot.js";
import { roleColorSchema } from "./color-roles.js";
import {
  chartMarkRulesSchema,
  chartSeriesStylesSchema,
} from "./chart-mark-style.js";
import { z } from "zod";
import { tableSpecSchema } from "./table-schema.js";
import { linkedGridLayoutSchema, visualTableSpecSchema } from "./visual-table.js";
import { DATE_ALIAS_PATTERN, dateRangeDates } from "./date-batch.js";
import { customChartSchema } from "./custom-chart-schema.js";
import { CHART_DATE_FORMATS } from "./chart-date.js";
import { CHART_EXPRESSION_LIMIT } from "./chart-expression.js";
import {
  boardKind,
  PRESENTATION_GRID_LIMITS,
  PRESENTATION_MAX_SIZE,
  PRESENTATION_MAX_SLIDES,
  PRESENTATION_MIN_SIZE,
  PRESENTATION_WIDTH,
} from "./presentation.js";
import { shapeSpecSchema } from "./shapes.js";
import {
  BOARD_TEXT_LIMIT,
  textStyleRunSchema,
  textStyleSchema,
} from "./text-style.js";
import { isTextRunBoundary, supportsTextRuns } from "./text-runs.js";
import { BOARD_CARD_HEADING_SIZES, BOARD_CARD_SUBTITLE_LIMIT } from "./board-card-heading.js";
import {
  CHART_LABEL_ANGLES,
  CHART_LABEL_STEPS,
  CHART_METRIC_LIMIT,
  HISTOGRAM_BIN_LIMIT,
  CHART_SERIES_COLOR_KEY_LIMIT,
  CHART_SERIES_COLOR_LIMIT,
  MAX_PALETTE_COLORS,
  MAX_PALETTE_NAME_LENGTH,
} from "./chart-appearance.js";
export const dateRangeSchema = z
  .object({
    alias: z.string().regex(DATE_ALIAS_PATTERN).optional(),
    startDate: z.string(),
    endDate: z.string(),
    granularity: z.enum(["day", "week", "month"]),
    weekStartsOn: z.enum(["monday", "sunday"]).optional(),
    retries: z.number().int().min(0).max(10),
  })
  .strict()
  .superRefine((range, context) => {
    try {
      dateRangeDates(range);
    } catch (error) {
      context.addIssue({ code: "custom", message: (error as Error).message });
    }
  });
export const sourceSchema = z.object({
  dateRange: dateRangeSchema.optional(),
  connectionId: z.uuid(),
  sql: z.string().min(1).max(1000000),
  database: z.string().max(200).optional(),
  catalog: z.string().max(200).optional(),
  schema: z.string().max(200).optional(),
});
const identifier = z.string().min(1).max(200);
const dimension = z.number().positive().max(10000);
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const cardHeadingFontSizeSchema = z.number()
  .min(BOARD_CARD_HEADING_SIZES.min).max(BOARD_CARD_HEADING_SIZES.max);
const finite = z.number().finite().min(-1000000).max(1000000);
const chartNumberFormat = z.enum([
  "auto",
  "integer",
  "decimal",
  "percent",
  "percent100",
  "compact",
]);
const chartAxisSettings = z.strictObject({
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  step: z.number().finite().positive().optional(),
  numberFormat: chartNumberFormat.optional(),
  scale: z.enum(["none", "thousand", "million", "billion"]).optional(),
  decimals: z.number().int().min(0).max(8).optional(),
  unit: z.string().max(20).optional(),
}).refine(
  ({ min, max }) => min === undefined || max === undefined || min < max,
  "Минимум должен быть меньше максимума",
);
const composedAxis = z.strictObject({
  visible: z.boolean().optional(),
  numberFormat: chartNumberFormat.optional(),
});
function metricSettings<T extends z.ZodType>(key: z.ZodString, value: T) {
  // Inspect input keys before z.record silently drops an own __proto__.
  return z.preprocess((input, ctx) => {
    if (input && typeof input === "object") {
      const keys = Object.keys(input);
      if (keys.length > CHART_METRIC_LIMIT)
        ctx.addIssue({ code: "custom", message: "Не более 20 метрик" });
      if (keys.some(key => key === "prototype" || Object.hasOwn(Object.prototype, key)))
        ctx.addIssue({ code: "custom", message: "Недопустимый идентификатор метрики" });
    }
    return input;
  }, z.record(key, value).meta({ maxProperties: CHART_METRIC_LIMIT })).optional();
}
export const chartSpecSchema = z.object({
  analysis: z.strictObject({
    aggregate: z.enum(["avg", "sum", "min", "max", "median"]).optional(),
    metricAggregates: metricSettings(identifier, z.enum(["avg", "sum", "min", "max", "median", "count"])),
    metricSources: metricSettings(identifier.regex(/^metric:\S+$/), identifier),
    formulas: metricSettings(identifier.regex(/^calc:\S+$/), z.strictObject({
      name: identifier.regex(/\S/),
      expression: z.string().max(CHART_EXPRESSION_LIMIT).regex(/\S/),
    })),
    month: z.boolean().optional(),
    filter: z.strictObject({ column: identifier, value: z.string().max(4096) }).optional(),
  }).refine(
    ({ metricSources, formulas }) => !metricSources || Object.values(metricSources).every(id =>
      !Object.hasOwn(metricSources, id) && !(formulas && Object.hasOwn(formulas, id))),
    "Укажите исходный столбец для повторной метрики",
  ).refine(
    ({ formulas, metricAggregates }) =>
      !formulas || !metricAggregates || !Object.keys(formulas).some(id => Object.hasOwn(metricAggregates, id)),
    "Для вычисляемой метрики агрегация задаётся в формуле",
  ).optional(),
  surface: z.strictObject({
    mode: z.enum(["transparent", "auto", "solid"]),
    color: roleColorSchema.optional(),
    padding: surfacePaddingSchema.optional(),
    radius: z.number().int().min(0).max(64).optional(),
  }).optional(),
  kpi: z.strictObject({
    enabled: z.boolean(),
    comparison: z.enum(["previous", "first", "none"]).optional(),
    delta: z.enum(["relative", "absolute", "both"]).optional(),
    direction: z.enum(["up", "down", "neutral"]).optional(),
  }).optional(),
  // Keep the shared axis schema compact in the agent's JSON guide.
  axisSettings: z
    .partialRecord(
      z.enum(["left", "right", "x", "frequency"]),
      chartAxisSettings.optional(),
    )
    .optional(),
  kind: z.enum([
    "bar",
    "line",
    "area",
    "scatter",
    "composed",
    "sparkline",
    "gantt",
    "heatmap",
    "histogram",
  ]),
  binCount: z.number().int().min(1).max(HISTOGRAM_BIN_LIMIT).optional(),
  heatmapLayout: z.enum(["matrix", "week", "month", "year"]).optional(),
  showDayNumbers: z.boolean().optional(),
  calendarMonths: z.literal([1, 2, 3]).optional(),
  countRows: z.boolean().optional(),
  metricNames: metricSettings(identifier, z.string().trim().min(1).max(200)),
  metricAxes: z
    .record(identifier, z.enum(["left", "right"]))
    .refine(
      (axes) => Object.keys(axes).length <= CHART_METRIC_LIMIT,
      "Не более 20 метрик",
    )
    .optional(),
  composedAxes: z
    .strictObject({
      left: composedAxis.optional(),
      right: composedAxis.optional(),
    })
    .optional(),
  metricStyles: z
    .record(identifier, z.enum(["bar", "line", "area"]))
    .refine(
      (styles) => Object.keys(styles).length <= CHART_METRIC_LIMIT,
      "Не более 20 стилей метрик",
    )
    .optional(),
  orientation: z.enum(["vertical", "horizontal"]).optional(),
  x: z.string().max(200),
  y: z.array(z.string().max(200)).max(CHART_METRIC_LIMIT),
  series: z.string().max(200).optional(),
  stacked: z.boolean().optional(),
  stackMode: z.enum(["absolute", "percent"]).optional(),
  legend: z.boolean(),
  legendPosition: z.enum(["top", "bottom", "left", "right"]).optional(),
  legendAlign: z.enum(["start", "center", "end"]).optional(),
  legendPriority: z.boolean().optional(),
  showXAxis: z.boolean().optional(),
  showYAxis: z.boolean().optional(),
  categoryLabelPriority: z.boolean().optional(),
  categoryDateFormat: z.enum(CHART_DATE_FORMATS).optional(),
  xLabelAngle: z.literal(CHART_LABEL_ANGLES).optional(),
  xLabelStep: z.literal(CHART_LABEL_STEPS).optional(),
  showGrid: z.boolean().optional(),
  showLabels: z.boolean().optional(),
  labelColumn: identifier.optional(),
  ganttProgress: identifier.optional(),
  animate: z.boolean().optional(),
  showTotals: z.boolean().optional(),
  labelPosition: z.enum(["auto", "outside", "inside"]).optional(),
  palette: z.enum(["default", "cool", "warm", "vivid"]).optional(),
  customPalette: z
    .object({
      id: identifier,
      name: z.string().min(1).max(MAX_PALETTE_NAME_LENGTH).regex(/\S/),
      colors: z
        .array(hexColor)
        .min(1)
        .max(MAX_PALETTE_COLORS),
    })
    .optional(),
  seriesStyles: chartSeriesStylesSchema.optional(),
  markRules: chartMarkRulesSchema.optional(),
  seriesColors: z
    .record(
      z.string().min(1).max(CHART_SERIES_COLOR_KEY_LIMIT),
      hexColor,
    )
    .refine(
      (colors) => Object.keys(colors).length <= CHART_SERIES_COLOR_LIMIT,
      "Не более 5 000 цветов серий",
    )
    .optional(),
  xLabel: z.string().max(200).optional(),
  yLabel: z.string().max(200).optional(),
  numberFormat: chartNumberFormat.optional(),
  sort: z.enum(["none", "asc", "desc"]).optional(),
});
const edgeHandle = z.enum(["top", "right", "bottom", "left"]);
export const boardEdgeAppearanceSchema = z
  .object({
    path: z.enum(["smoothstep", "straight", "bezier"]).optional(),
    line: z.enum(["solid", "dashed", "dotted"]).optional(),
    color: roleColorSchema.optional(),
    width: z.literal([1, 2, 3]).optional(),
    startArrow: z.boolean().optional(),
    endArrow: z.boolean().optional(),
  })
  .strict();
export const boardEdgePointSchema = z.object({ x: finite, y: finite }).strict();
export const boardKindSchema = z.enum(["board", "presentation"]);
const gridLimits = PRESENTATION_GRID_LIMITS;
export const presentationGridSchema = z
  .object({
    columns: z
      .number()
      .int()
      .min(gridLimits.columns.min)
      .max(gridLimits.columns.max),
    marginX: z
      .number()
      .int()
      .min(gridLimits.marginX.min)
      .max(gridLimits.marginX.max),
    marginY: z
      .number()
      .int()
      .min(gridLimits.marginY.min)
      .max(gridLimits.marginY.max),
    gutter: z
      .number()
      .int()
      .min(gridLimits.gutter.min)
      .max(gridLimits.gutter.max),
    rowStep: z
      .number()
      .int()
      .min(gridLimits.rowStep.min)
      .max(gridLimits.rowStep.max),
    visible: z.boolean(),
    snap: z.boolean(),
  })
  .strict()
  .refine((grid) =>
    2 * grid.marginX + (grid.columns - 1) * grid.gutter +
    grid.columns * gridLimits.columnWidth <= PRESENTATION_WIDTH, {
    message: "Уменьшите число колонок, поля или межколонник.",
  });
const slideDimension = z.number().min(PRESENTATION_MIN_SIZE).max(PRESENTATION_MAX_SIZE);
export const presentationSlideSchema = z
  .object({
    id: identifier,
    title: z.string().trim().min(1).max(200),
    width: slideDimension.optional(),
    height: slideDimension.optional(),
    lockAspectRatio: z.boolean().optional(),
    background: hexColor,
    backgroundGradient: z
      .object({
        endColor: hexColor,
        angle: z.number().int().min(0).max(359).optional(),
      })
      .strict()
      .nullish(),
    grid: presentationGridSchema.optional(),
    speakerNotes: z.string().max(12000).optional(),
    skipped: z.boolean().optional(),
  })
  .strict();
export const slideTableSchema = z.strictObject({
  surface: chartSpecSchema.shape.surface.unwrap().pick({
    mode: true,
    color: true,
    padding: true,
  }).optional(),
  offset: z.number().int().min(0).max(1_000_000).optional(),
  limit: z.number().int().min(1).max(1_000_000).optional(),
});
const artifactDataFields = z
  .object({
    linkedTableId: identifier.optional(),
    linkedView: z.strictObject({
      table: tableSpecSchema,
      grid: linkedGridLayoutSchema.optional(),
    }).optional(),
    sourceOnly: z.boolean().optional(),
    title: z.string().max(500),
    subtitle: z.string().max(BOARD_CARD_SUBTITLE_LIMIT).optional(),
    titleFontSize: cardHeadingFontSizeSchema.optional(),
    subtitleFontSize: cardHeadingFontSizeSchema.optional(),
    titleColor: roleColorSchema.optional(),
    subtitleColor: roleColorSchema.optional(),
    image: boardImageSchema.optional(),
    text: z.string().max(BOARD_TEXT_LIMIT).optional(),
    rotation: shapeSpecSchema.shape.rotation,
    textStyle: textStyleSchema.optional(),
    textRuns: z
      .array(textStyleRunSchema)
      .max(BOARD_TEXT_LIMIT)
      .optional()
      .describe(
        "Sorted, non-overlapping style ranges for text blocks, sticky notes and non-line shapes. An empty array clears them.",
      ),
    shape: shapeSpecSchema.optional(),
    // Older notes can have a named CSS color. Only role references are reserved.
    color: z.string().max(100).refine(
      (value) => !value.startsWith("role:") || roleColorSchema.safeParse(value).success,
    ).optional(),
    resultSetId: z.uuid().optional(),
    source: sourceSchema.optional(),
    view: z.enum(["table", "chart", "custom"]).optional(),
    chart: chartSpecSchema.optional(),
    customChart: customChartSchema.optional(),
    visibleColumns: z.array(z.string().max(200)).max(2000).optional(),
    table: tableSpecSchema.optional(),
    tableFillHeight: z.boolean().optional(),
    tablePadding: surfacePaddingSchema.optional(),
    slideTable: slideTableSchema.optional(),
    visualTable: visualTableSpecSchema.optional(),
    visualTableEnabled: z.boolean().optional(),
  })
  .passthrough();
// Versions before 0.17 allowed arbitrary passthrough metadata named "frame".
const artifactDataSchema = z.discriminatedUnion("kind", [
  artifactDataFields.extend({
    kind: z.enum([
      "result",
      "note",
      "markdown",
      "shape",
      "text",
      "image",
      "table",
    ]),
  }),
  artifactDataFields.extend({
    kind: z.literal("frame"),
    frame: boardFrameSchema,
  }),
  artifactDataFields.extend({
    kind: z.literal("notebook-output"),
    outputs: z.array(notebookOutputSchema).min(1),
  }),
  artifactDataFields.extend({
    kind: z.literal("drawing"),
    drawing: drawingSchema,
  }),
  artifactDataFields.extend({
    kind: z.literal("function-plot"),
    functionPlot: functionPlotSchema,
  }),
]);
// These validation rules contain static domain guidance safe for agent activity.
const publicBoardRule = {
  code: "custom",
  params: { publicBoardRule: true },
} as const;

export const boardDocumentSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: boardKindSchema.optional(),
    isTemplate: z.literal(true).optional(),
    slides: z
      .array(presentationSlideSchema)
      .min(1)
      .max(PRESENTATION_MAX_SLIDES)
      .optional(),
    nodes: z
      .array(
        z.object({
          id: identifier,
          slideId: identifier.optional(),
          groupId: identifier.optional(),
          type: z.literal("artifact"),
          position: z.object({ x: finite, y: finite }),
          width: dimension.optional(),
          height: dimension.optional(),
          data: artifactDataSchema.superRefine((data, context) => {
            if (data.rotation !== undefined && !supportsDataRotation(data.kind))
              context.addIssue({
                ...publicBoardRule,
                path: ["rotation"],
                message: "Поле data.rotation доступно только текстовым блокам и изображениям. Для фигур используйте data.shape.rotation.",
              });
            if (data.textRuns?.length) {
              if (!supportsTextRuns(data))
                context.addIssue({
                  ...publicBoardRule,
                  path: ["textRuns"],
                  message:
                    "Форматировать фрагменты можно в текстовых блоках, стикерах и фигурах, кроме линий",
                });
              const text = data.text ?? "";
              let previousEnd = 0;
              for (const [index, run] of data.textRuns.entries()) {
                if (
                  run.start < previousEnd ||
                  run.start >= run.end ||
                  run.end > text.length ||
                  !isTextRunBoundary(text, run.start) ||
                  !isTextRunBoundary(text, run.end)
                )
                  context.addIssue({
                    ...publicBoardRule,
                    path: ["textRuns", index],
                    message:
                      "Укажите непустой диапазон внутри текста без пересечения с соседними диапазонами",
                  });
                previousEnd = run.end;
              }
            }
            if (
              data.kind === "table" &&
              !data.linkedTableId &&
              (!data.visualTable || data.visualTable.sourceResultSetId)
            )
              context.addIssue({
                ...publicBoardRule,
                path: ["visualTable"],
                message: "Для таблицы нужны собственные строки и настройки",
              });
            if (data.visualTable && !["table", "result"].includes(data.kind))
              context.addIssue({
                ...publicBoardRule,
                path: ["visualTable"],
                message: "Вычисления доступны только таблицам",
              });
            if (data.slideTable && !["table", "result"].includes(data.kind))
              context.addIssue({
                ...publicBoardRule,
                path: ["slideTable"],
                message: "Настройки показа строк доступны только таблицам",
              });
            if (
              data.kind === "result" &&
              data.visualTable &&
              !data.visualTable.sourceResultSetId
            )
              context.addIssue({
                ...publicBoardRule,
                path: ["visualTable"],
                message: "Для таблицы результата нужен снимок SQL",
              });
            if (data.kind === "image" && !data.image)
              context.addIssue({
                ...publicBoardRule,
                path: ["image"],
                message: "Для блока нужно изображение",
              });
            if (data.kind === "shape" && !data.shape)
              context.addIssue({
                ...publicBoardRule,
                path: ["shape"],
                message: "Для фигуры нужен тип и настройки оформления",
              });
          }),
        }),
      )
      .max(BOARD_NODE_LIMIT),
    edges: z
      .array(
        z
          .object({
            id: identifier,
            slideId: identifier.optional(),
            groupId: identifier.optional(),
            source: identifier.optional(),
            target: identifier.optional(),
            sourcePoint: boardEdgePointSchema.optional(),
            targetPoint: boardEdgePointSchema.optional(),
            bend: boardEdgePointSchema.optional(),
            sourceHandle: edgeHandle.optional(),
            targetHandle: edgeHandle.optional(),
            label: z.string().max(500).optional(),
            labelPosition: z.number().finite().min(0).max(1).optional(),
            labelOffset: boardEdgePointSchema.optional(),
            appearance: boardEdgeAppearanceSchema.optional(),
          })
          .superRefine((edge, context) => {
            for (const end of ["source", "target"] as const) {
              const point = end === "source" ? "sourcePoint" : "targetPoint";
              if ((edge[end] !== undefined) === (edge[point] !== undefined))
                context.addIssue({
                  ...publicBoardRule,
                  path: [end],
                  message:
                    "Для каждого конца стрелки нужен либо блок, либо координаты",
                });
            }
          }),
      )
      .max(BOARD_EDGE_LIMIT),
    viewport: z
      .object({ x: finite, y: finite, zoom: z.number().min(0.05).max(10) })
      .optional(),
  })
  .superRefine((d, ctx) => {
    const frameError = frameMembershipError(d.nodes);
    if (frameError)
      ctx.addIssue({
        ...publicBoardRule,
        path: ["nodes"],
        message: frameError,
      });
    function indexItems<T extends { id: string }>(
      items: T[],
      group: "nodes" | "edges" | "slides",
      message: string,
    ) {
      const byId = new Map<string, T>();
      for (const [index, item] of items.entries()) {
        if (byId.has(item.id))
          ctx.addIssue({
            ...publicBoardRule,
            path: [group, index, "id"],
            message,
          });
        byId.set(item.id, item);
      }
      return byId;
    }
    const nodes = indexItems(d.nodes, "nodes", "Повторяющийся id блока");
    indexItems(d.edges, "edges", "Повторяющийся id связи");
    for (const [index, edge] of d.edges.entries())
      for (const end of ["source", "target"] as const) {
        const id = edge[end];
        if (id !== undefined && !nodes.has(id))
          ctx.addIssue({
            ...publicBoardRule,
            path: ["edges", index, end],
            message: "Связь ссылается на отсутствующий блок",
          });
      }
    if (boardKind(d) === "presentation") {
      const slides = indexItems(
        d.slides ?? [],
        "slides",
        "Повторяющийся id слайда",
      );
      if (!slides.size)
        ctx.addIssue({
          ...publicBoardRule,
          path: ["slides"],
          message: "Презентации нужны слайды с уникальными id",
        });
      for (const group of ["nodes", "edges"] as const)
        d[group].forEach((item, index) => {
          if (!item.slideId || !slides.has(item.slideId))
            ctx.addIssue({
              ...publicBoardRule,
              path: [group, index, "slideId"],
              message: "Элемент должен принадлежать слайду этой презентации",
            });
        });
      d.edges.forEach((edge, index) => {
        for (const end of ["source", "target"] as const) {
          const id = edge[end];
          if (id && nodes.has(id) && nodes.get(id)?.slideId !== edge.slideId)
            ctx.addIssue({
              ...publicBoardRule,
              path: ["edges", index, end],
              message: "Связь и её блоки должны быть на одном слайде",
            });
        }
      });
    } else {
      if (d.isTemplate)
        ctx.addIssue({
          ...publicBoardRule,
          path: ["isTemplate"],
          message: "Сохранить как шаблон можно только презентацию",
        });
      if (
        d.slides !== undefined ||
        d.nodes.some((node) => node.slideId !== undefined) ||
        d.edges.some((edge) => edge.slideId !== undefined)
      )
        ctx.addIssue({
          ...publicBoardRule,
          message: "Слайды и slideId доступны только в презентациях",
        });
    }
    const referenced = new Set(d.nodes.map(n => n.data.linkedTableId));
    for (const [index, n] of d.nodes.entries()) {
      const { linkedTableId, sourceOnly } = n.data;
      if (linkedTableId) {
        const owner = nodes.get(linkedTableId)?.data;
        if (d.kind === "presentation" || !owner || owner.linkedTableId ||
            !["result", "table"].includes(owner.kind) ||
            n.data.kind !== "table" || !["chart", "table"].includes(n.data.view ?? "") ||
            n.data.source || n.data.resultSetId || n.data.visualTable ||
            n.data.table || n.data.visibleColumns || n.data.slideTable)
          ctx.addIssue({
            ...publicBoardRule,
            path: ["nodes", index, "data", "linkedTableId"],
            message: "Связанному блоку нужна одна исходная таблица на этой доске без вложенных ссылок и копий данных.",
          });
      }
      if (!linkedTableId && n.data.linkedView)
        ctx.addIssue({
          ...publicBoardRule,
          path: ["nodes", index, "data", "linkedView"],
          message: "Укажите таблицу для связанного представления.",
        });
      if (sourceOnly && (!referenced.has(n.id) || linkedTableId || n.groupId))
        ctx.addIssue({
          ...publicBoardRule,
          path: ["nodes", index, "data", "sourceOnly"],
          message: "Скрытый источник должен использоваться хотя бы одним графиком вне группы.",
        });
      if (
        (n.data.view === "custom" || n.data.customChart !== undefined) &&
        n.data.kind !== "result"
      )
        ctx.addIssue({
          ...publicBoardRule,
          path: ["nodes", index, "data", "kind"],
          message: "Кастомному графику нужен блок результата SQL",
        });
      if (n.data.view === "custom" && !n.data.customChart)
        ctx.addIssue({
          ...publicBoardRule,
          path: ["nodes", index, "data", "customChart"],
          message: "Для кастомного графика нужны исходники версии 1",
        });
      if (n.data.kind === "result" && (!n.data.resultSetId || !n.data.source))
        ctx.addIssue({
          ...publicBoardRule,
          path: [
            "nodes",
            index,
            "data",
            !n.data.resultSetId ? "resultSetId" : "source",
          ],
          message: "Результату нужны snapshot и SQL",
        });
    }
  });
