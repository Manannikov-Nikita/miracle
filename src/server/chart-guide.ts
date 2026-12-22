import { toolInputSchema } from "./agents/tool-schema.js";
import { chartSpecSchema } from "../shared/board-schema.js";
import { DEFAULT_CHART_SIZE } from "../shared/chart-size.js";
import { BOARD_CARD_HEADING_SIZES } from "../shared/board-card-heading.js";
import {
  CHART_PALETTES,
  CHART_POINT_LIMIT,
  CHART_METRIC_LIMIT,
  CHART_MARK_RULE_LIMIT,
  CHART_SERIES_COLOR_KEY_LIMIT,
  CHART_SERIES_COLOR_LIMIT,
  chartPalette,
  chartSeriesColorKey,
  unfinishedPeriodRule,
} from "../shared/chart-appearance.js";
import type { ChartSpec } from "../shared/types.js";

// Use the persistence schema for discovery too; avoid a second list of fields.
const { $schema: _dialect, ...generatedChartSchema } = toolInputSchema(
  chartSpecSchema,
  { target: "draft-7", compactEnums: true },
);
const propertySchema = (key: string) => {
  const property = generatedChartSchema.properties?.[key];
  return typeof property === "object" && property !== null ? property : {};
};
export const chartInputSchema = {
  ...generatedChartSchema,
  description:
    "Replace data.chart in full. Read current settings first. Bind column IDs.",
  properties: {
    ...generatedChartSchema.properties,
    axisSettings: {
      ...propertySchema("axisSettings"),
      description: "Source units, min < max.",
    },
    surface: {
      ...propertySchema("surface"),
      description: "Default: inherit canvas.",
    },
    binCount: {
      ...propertySchema("binCount"),
      description: "Omit for auto.",
    },
    showTotals: {
      ...propertySchema("showTotals"),
      description: "Absolute stacks only.",
    },
    metricStyles: {
      ...propertySchema("metricStyles"),
      maxProperties: CHART_METRIC_LIMIT,
      description:
        "Composed marks by metric ID.",
    },
    metricAxes: {
      ...propertySchema("metricAxes"),
      maxProperties: CHART_METRIC_LIMIT,
      description:
        "Composed axes by metric ID.",
    },
    seriesColors: {
      ...propertySchema("seriesColors"),
      maxProperties: CHART_SERIES_COLOR_LIMIT,
      description:
        "Active palette HEX by JSON.stringify([metricColumnId, breakdownColumnId ?? null, rawGroupValue ?? null]). Preserve raw types. See chart_guide seriesColors for histograms and countRows.",
    },
    seriesStyles: {
      ...propertySchema("seriesStyles"),
      maxProperties: CHART_SERIES_COLOR_LIMIT,
      description:
        "Keys as seriesColors. Palette colors only. Borders accept any HEX.",
    },
    markRules: {
      ...propertySchema("markRules"),
      description:
        "Ordered rules. See chart_guide markAppearance.",
    },
    xLabel: {
      ...propertySchema("xLabel"),
      deprecated: true,
      description:
        "Legacy. Axis names come from selected columns.",
    },
    yLabel: {
      ...propertySchema("yLabel"),
      deprecated: true,
      description:
        "Legacy. Axis names come from selected columns.",
    },
  },
};

const example: ChartSpec = {
  kind: "bar",
  x: "month-id",
  y: ["revenue-id"],
  series: "channel-id",
  legend: true,
  showXAxis: true,
  showYAxis: false,
  showGrid: false,
  showLabels: true,
  labelPosition: "outside",
  palette: "warm",
  numberFormat: "compact",
  seriesColors: {
    [chartSeriesColorKey("revenue-id", "channel-id", "Online")]: "#e5c76b",
    [chartSeriesColorKey("revenue-id", "channel-id", "Stores")]: "#b9c87f",
  },
};

export const chartGuide = {
  version: 1,
  contract:
    "Use type:'artifact', data.view:'chart' and data.chart. On boards, share an existing table or result via data.kind:'table', linkedTableId:ownerNodeId and chart.analysis:{} without copying source, resultSetId, visualTable or table. Never chain links. Apply optional analysis.filter by exact value before analysis.aggregate grouped by x and series. For standalone SQL keep data.kind:'result', a completed resultSetId and the exact source. For manual or notebook tables keep data.kind:'table' and visualTable. Use preview_board_table({id,nodeId}) to verify projected column IDs and values after filters, formulas or pivot. Preserve the sheet and data.table. Do not rerun SQL for styling or resizing. For programmable view:'custom', edit customChart source using custom_chart_guide.",
  research: {
    selection:
      "One question per panel. Use a sorted bar for comparisons, line for change, histogram for distributions, scatter for relationships. Compare rates with their denominators. Give periods, units and exclusions in the subtitle or a nearby methodology note. Treat partial snapshots as provisional. Preserve source evidence when reusing the panel.",
    breakdown:
      "For grouped composition, supply one row per X and category, set series to the category ID, y to the metric ID array and stacked:true. Prefer a single shared scale when the units match.",
    composed: {
      kind: "composed",
      x: "day",
      y: ["revenue", "conversion"],
      legend: true,
      metricStyles: { revenue: "bar", conversion: "line" },
      metricAxes: { revenue: "left", conversion: "right" },
      axisSettings: {
        left: { min: 0, scale: "thousand", unit: "₽", decimals: 1 },
        right: { min: 0, max: 1, step: 0.2, numberFormat: "percent" },
      },
      surface: { mode: "auto", padding: 8, radius: 8 },
      showLabels: false,
      markRules: [
        {
          seriesKey: chartSeriesColorKey("conversion", undefined, undefined),
          when: { field: "position", op: "last" },
          style: { showLabel: true, color: "#168372" },
        },
      ],
    },
    shares: {
      kind: "bar",
      x: "day",
      y: ["revenue"],
      series: "channel",
      stacked: true,
      stackMode: "percent",
      axisSettings: { left: { decimals: 1 } },
      legend: true,
      showLabels: true,
    },
    sparkline: {
      kind: "sparkline",
      x: "day",
      y: ["conversion"],
      sort: "asc",
      legend: false,
      kpi: { enabled: true, comparison: "previous", delta: "both", direction: "up" },
      axisSettings: { left: { numberFormat: "percent", decimals: 1 } },
    },
    check:
      "Composed and sparkline examples assume one row per day and conversion as a fraction. For 12 meaning 12% use percent100 and bounds in 0–100 units. Shares use one row per day and channel. Replace illustrative IDs and units, check bindingWarnings and verify metric values against the saved rows. A successful patch alone cannot verify a rendered chart.",
  },
  schema: chartInputSchema,
  cardHeading: {
    fields:
      "Board cards for tables, standard charts and custom charts show data.title and an optional data.subtitle. For new tables use an empty string for data.title unless a title was requested. Set either field to an empty string to clear it. A table with both fields empty starts at its column headings. Set data.titleFontSize and data.subtitleFontSize independently in board pixels. Use titleColor and subtitleColor (#RRGGBB) for explicit colors. Send heading fields directly in update_node.patch.data.",
    fontSizes: BOARD_CARD_HEADING_SIZES,
  },
  workflow:
    "Read the target with read_board_items using the selected nodeIds and dataFields:['chart'] for a style edit. Include resultSetId when you need to verify bindings. Pin the revision and follow nextOffset to reconstruct the selected content. Read saved columns or rows only when the change depends on their IDs or values. board_patch update_node.patch merges node fields and data only one level deep: data.chart is REPLACED, not recursively merged. Spread all current chart fields, then apply requested changes; send a complete chart with kind,x,y,legend. Preserve unrelated settings/source/snapshot. Use current baseRevision and a fresh UUID mutationId for each intended mutation. Reuse mutationId only for an identical retry; reread after REVISION_CONFLICT. The compact receipt confirms the resulting revision. Read the item back when verifying specific saved fields. Successful persistence is not browser visual verification.",
  controls: {
    kind: "bar, line, area, scatter, composed, sparkline, heatmap or histogram. orientation vertical/horizontal applies only to bar. Sparkline displays compact trends without axes. Heatmap places categories on X and each metric/breakdown on Y; cell intensity follows its numeric value. Supply one row per category and breakdown.",
    binCount:
      "For a histogram, bind x to the numeric observation column and send y: []. Frequencies count non-null observations after table transformations. A series breakdown uses common bin edges for all groups. Groups overlap by default; set stacked:true to accumulate counts. Omit binCount for automatic binning or set an integer from 1 to 100. sort does not affect interval order.",
    metricStyles:
      "For composed charts, use metric column IDs as keys with bar, line or area values. The first metric defaults to bar and others to line.",
    metricAxes:
      "Assign each composed metric to left or right Y by column ID. All breakdowns of the metric use that scale.",
    composedAxes:
      "Use left/right.visible to override showYAxis per side. The older left/right.numberFormat is a fallback. Only sides with visible metrics are drawn.",
    x: "Category column ID; scatter and histogram require a numeric X column. On horizontal bars this category is placed on physical Y.",
    y: "Array of numeric metric column IDs, up to 20. Use [] for histograms or countRows:true. Other charts need at least one metric.",
    bindings:
      "Use distinct numeric fields for X and Y in a scatter plot. Preserve saved bindings when a column disappears. Restore the field or confirm a replacement before changing the metric.",
    countRows:
      "Set true and y:[] to count rows per X and optional series category, including repeated observations. Not for scatter or histogram.",
    series:
      "Optional breakdown column ID. Omit to remove breakdown; do not send null.",
    stacked:
      "Stack breakdown groups within each metric. Set series to the breakdown column. Stacked bars sum repeated values per category and group, ignoring nulls. Stacked lines and areas require one row per category and group. Stacked histograms add group counts per bin. Unstacked categorical charts keep repeated observations, which can overlap.",
    stackMode:
      "With stacked:true and series, use absolute (default) or percent for bar, line, area and histogram. Percent computes shares per metric and category or bin across visible groups. Positive and negative values have separate totals. An all-zero stack has no defined share. Only decimals applies to the share axis. Tooltips include source values. Rules compare values before normalization.",
    showXAxis:
      "Boolean, default true. Hide/show physical X axis name, ticks and labels independently of grid, including on horizontal bars.",
    showYAxis:
      "Boolean, default true. Hide/show physical Y axis name, ticks and labels independently of grid.",
    categoryLabelPriority:
      "Horizontal bars reveal clipped Y category names before lengthening bars. Set false for a compact axis.",
    categoryDateFormat:
      "Format category dates on X (Y for horizontal bars). Accepts calendar dates, timestamps in UTC and YYYY-MM. Preserves grouping, order and tooltip values.",
    xLabelAngle:
      "Rotate X tick labels counterclockwise in degrees. Try 45 or 90 for dense dates.",
    xLabelStep:
      "Show every Nth X label. Omit for automatic spacing or use 1 to keep all labels. Does not change the data or grid.",
    showGrid:
      "Boolean, default true. Controls auxiliary grid lines on numeric axes; false hides them while leaving visible axes intact.",
    showLabels:
      "Boolean, default false. Values on bars, points or heatmap cells. Sparkline labels its latest value. Uses numberFormat, hides overlaps and omits nulls. Stacked labels show each segment's value, not cumulative totals.",
    showTotals:
      "Boolean, default true for absolute stacked bars with a series breakdown. Controls totals independently of showLabels. Other views, including percent stacks, retain this preference without drawing totals.",
    labelPosition:
      "auto (default), outside or inside for bars. Auto places stacked bar values inside and other bars outside. Line/area/scatter labels sit above points. Long labels may truncate in narrow blocks; tooltip retains full value.",
    legend:
      "Required boolean. legendPosition is top (default), bottom, left or right and legendAlign is start, center (default) or end. One metric without a breakdown has no legend. With a breakdown, captions show the group, adding metric names for multiple metrics on the same axis. One metric on each side uses left/right qualifiers. Hiding a series recomputes percent shares and preserves captions.",
    legendPriority:
      "Default true. Resizing reveals clipped side captions or wrapped legend rows above/below before growing the plot. Use false for a compact, scrollable legend.",
    numberFormat:
      "compact (default), auto, integer, decimal (up to 2 decimals), percent (0.12 → 12%) or percent100 (12 → 12%). Formatting preserves stored values. Use axisSettings[side].numberFormat to override inherited table formatting explicitly. A shared axis cannot reconcile fractions and percentage points. Normalize the source or use separate composed axes.",
    axisSettings:
      "Use left for metrics even on horizontal bars, right for a second composed scale, x for scatter coordinates or histogram observations and frequency for histogram counts. Set numberFormat, decimals (0–8), unit (suffix) and scale (none, thousand, million, billion). Percent formats ignore scale. For numeric axes min, max and positive step use source units. Set min below max. Bounds clip the view. A step producing over 100 intervals falls back to automatic. Use nonnegative integer frequency bounds, a positive maximum and integer steps. Sparkline and heatmap use left formatting only. See research for examples.",
    surface:
      "Board cards already use a contrasting theme-aware surface. Preserve existing explicit fills. Avoid hardcoded dark or light backplates unless requested. Omission or mode:'transparent' inherits the background. Send {mode:'auto',padding:8,radius:8} to match the editor's new-chart defaults. Auto can apply a light or dark fill on gradients or low contrast without changing series colors. Use mode:'solid' with color:'#RRGGBB' for a fixed fill. padding and radius are 0–64 pixels. For independent insets use padding:{top:8,right:12,bottom:8,left:16}. Check contrast after conditional styling.",
    kpi: "For sparkline set enabled:true to show the latest value and optional change. comparison is previous (default), first or none. delta is relative (default), absolute or both. Absolute changes of percentages use percentage points. direction is up (default), down or neutral for favorable movement. Supply one value per category and group. Missing or duplicate observations cannot be used for comparison. A zero baseline has no relative change.",
    sort: "none(default: SQL row order), asc or desc by category/X.",
    palette:
      "Built-ins are default, cool, warm and vivid. Base series colors come only from the active palette and repeat in order. When switching palettes, clear seriesColors and remove only color from each seriesStyles entry. Keep other styles, markRules and surface.",
    customPalette:
      "For user colors, explicitly select a custom palette by saving its id, name and ordered HEX colors in customPalette. This snapshot replaces the built-in colors. Omit customPalette to select a built-in palette.",
    seriesColors:
      "Optional map from stable series keys to active palette colors. Remove a key to reset its assignment or send {} to clear the map. Preserve existing assignments on unrelated edits.",
    seriesStyles:
      "Optional partial styles keyed like seriesColors. The color field takes priority over seriesColors. A color outside the active palette falls back to palette order. Border colors, point rules and backgrounds can use any #RRGGBB.",
    markRules:
      "Ordered array of conditional mark styles. Each rule targets all series or one seriesKey. Reorder for priority; omit or send [] to clear all.",
  },
  markAppearance: {
    style:
      "color and borderColor use #RRGGBB. opacity is 0..1 (0 is transparent); borderWidth is 0..8 plot pixels; borderStyle is solid, dashed or dotted. pattern is none, diagonal, crosshatch or dots. A zero-width border removes the outline. Line color and outline are independent. Heatmap fill opacity scales its value-based intensity; missing cells retain their empty appearance.",
    precedence:
      "Paint starts with the active palette or an in-palette seriesColors assignment and any table cell color. Apply seriesStyles (color must match the palette), then matching markRules (any #RRGGBB). The last matching explicit value for a property wins. Hide/show of a series keeps its identity.",
    position:
      "first/last on categorical charts selects the first/last displayed X category across breakdowns after sorting. Sparkline uses the first/last slot of each row; scatter selects all points tied at its series' minimum/maximum numeric X. Histogram uses the first/last bin. Missing marks are never created. Rules are reevaluated on refresh.",
    conditions:
      "field:'value' compares the plotted metric (before stacking) or histogram frequency. For a stacked bar segment with multiple source rows, value compares their sum and a column rule matches only if the contributing rows agree on that column. field:'x' compares raw X or a histogram bin's lower edge. field:'column' requires the columnId of a field in the transformed chart input, for example a status flag from SQL. A histogram bin aggregates observations and therefore supports position, x and value. Unknown columns and non-scalar cells do not match. Compare numeric columns as decimals, dates as dates, text and booleans with their native types. Use eq/ne and null for missing fields in an existing observation.",
    lines:
      "On lines, sparklines and area charts a conditional point style also paints the incoming segment, up to the matching point. A series style covers the entire line. Gaps stay open.",
    labels:
      "style.showLabel overrides the series and chart label visibility for matching observations. With showLabels:false, set showLabel:true on first/last positions or selected dates to show only those values.",
    date: "Use {field:'date', op:'eq', value:'YYYY-MM-DD'} to match a full UTC calendar day on the X axis, including timestamps. On a line the matching point colors its incoming segment.",
    dateHighlight: {
      when: { field: "date", op: "eq", value: "2026-03-01" },
      style: { color: "#de823f", showLabel: true },
    },
    unfinishedPeriod: unfinishedPeriodRule,
    statusFlag: {
      when: {
        field: "column",
        columnId: "period_complete",
        op: "eq",
        value: false,
      },
      style: { pattern: "diagonal", borderStyle: "dashed" },
    },
    seriesExample: {
      [chartSeriesColorKey("plan", undefined, undefined)]: {
        color: "#82AAFF",
        opacity: 0.8,
        borderColor: "#365E8C",
        borderWidth: 1,
        borderStyle: "dotted",
      },
    },
    maxRules: CHART_MARK_RULE_LIMIT,
  },
  histogram: {
    defaultColors: {
      single: chartPalette({ kind: "histogram" }).colors,
      overlay: chartPalette({ kind: "histogram", series: "channel" }).colors,
      stacked: chartPalette({
        kind: "histogram",
        series: "channel",
        stacked: true,
      }).colors,
    },
    automaticBins:
      "Automatic binning uses Sturges' rule as a target and rounds the interval step to readable decimal boundaries. Set binCount to choose the number explicitly.",
    example: {
      kind: "histogram",
      x: "duration_ms",
      y: [],
      series: "channel",
      legend: false,
      binCount: 20,
      axisSettings: {
        x: { unit: "ms", step: 100 },
        frequency: { min: 0, step: 10, numberFormat: "integer" },
      },
    },
    formatting:
      "numberFormat applies to interval boundaries. axisSettings.x bounds clip intervals without changing counts. step controls ticks, binCount controls binning. The vertical axis and labels show counts by default. With stacked:true, series and stackMode:'percent', they show group shares within each interval.",
    limits:
      "Reads the full table snapshot, up to 50,000 input rows, 1,000,000 cells and 20 MiB. Up to 5,000 resulting bin/group counts.",
  },
  palettes: CHART_PALETTES,
  seriesColors: {
    keyFormula:
      "JSON.stringify([metricColumnId, breakdownColumnId ?? null, rawGroupValue ?? null])",
    withoutBreakdown: "JSON.stringify([metricColumnId, null, null])",
    metric:
      "Use x as metricColumnId for histograms. With countRows:true use 'chart:count', appending ':' until the ID is distinct from all projected columns.",
    rawValues:
      "Use exact saved cell types from read_result: 1, '1', false, '' and null are distinct groups. Missing group is normalized to null. Keys survive row sorting and display-name changes; different metric/breakdown IDs are different series.",
    maxEntries: CHART_SERIES_COLOR_LIMIT,
    maxKeyLength: CHART_SERIES_COLOR_KEY_LIMIT,
    colorFormat:
      "Use #RRGGBB from the active palette, matched case-insensitively. For default histograms use histogram.defaultColors. Resolve seriesStyles[key].color first, otherwise seriesColors[key]. A missing or unmatched color uses palette order.",
  },
  resize: {
    defaultNewChartSize: DEFAULT_CHART_SIZE,
    contract:
      "Width and height are top-level node fields in board coordinates, not data.chart and not screen pixels. Read actual node.width/height, fallback480/300 only if omitted. To preserve aspect ratio, multiply BOTH by the same positive scale s in one update_node patch. Chart UI minimum is280x180, saved maximum10000 each: clamp s jointly to [max(280/w,180/h), min(10000/w,10000/h)] before applying. If the interval is empty, keep existing dimensions and explain. Clamp floating-point overshoots at bounds. There is no persistent Shift/aspect-lock setting: Shift is a browser gesture; MCP achieves the same geometry by setting both dimensions.",
    anchor:
      "For bottom-right keep position unchanged. For a left corner use x'=x+w-w'; for a top corner y'=y+h-h'. Leave the other coordinate unchanged. Coordinates must remain within ±1000000. Keep data/chart/source untouched when resizing.",
    example: {
      before: { position: { x: 100, y: 200 }, width: 600, height: 400 },
      scale: 1.5,
      bottomRightPatch: { width: 900, height: 600 },
      topLeftPatch: { position: { x: -200, y: 0 }, width: 900, height: 600 },
    },
  },
  limits: {
    maxPoints: CHART_POINT_LIMIT,
    maxMetrics: CHART_METRIC_LIMIT,
    maxBoardNodes: 200,
    maxOperations: 200,
  },
  example: {
    columns: [
      { id: "month-id", name: "Month", type: "String" },
      { id: "revenue-id", name: "Revenue", type: "Float64" },
      { id: "channel-id", name: "Channel", type: "String" },
    ],
    rows: [
      ["October", 320, "Online"],
      ["October", 180, "Stores"],
    ],
    chart: example,
    operation: {
      type: "update_node",
      id: "<target-node-id>",
      patch: { data: { view: "chart", chart: example } },
    },
    note: "Illustrative IDs and rows only. Use verified IDs/current full chart in a real mutation; do not embed rows in board data.",
  },
};
