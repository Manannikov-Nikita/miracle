import type { StoredNotebookOutput } from "./notebook-output.js";
import type { BoardFrame } from "./board-frames.js";
import type { Drawing } from "./drawing.js";
import type { FunctionPlotSpec } from "./function-plot.js";
import type { BoardPadding } from "./board-padding.js";
import type { BoardImage } from "./board-images.js";
import type { ChartMarkStyle, ChartMarkRule } from "./chart-mark-style.js";
import type { ChartDateFormat } from "./chart-date.js";
import type { CHART_LABEL_ANGLES, CHART_LABEL_STEPS } from "./chart-appearance.js";
import type { DateRangeOptions, DateBatchProgress } from "./date-batch.js";
export type {
  DateRangeOptions,
  DateGranularity,
  DateBatchItem,
  DateBatchProgress,
} from "./date-batch.js";
import type { SlideTableSpec, TableAggregate, TableSpec } from "./tableTypes.js";
import type { CustomChartSpec } from "./custom-charts.js";
import type { ShapeSpec } from "./shapes.js";
import type { TextStyleRun, TextStyleSpec } from "./text-style.js";
import type { LinkedGridLayout, VisualTableSpec } from "./visual-table.js";
export type { ShapeKind, ShapeSpec } from "./shapes.js";
export type { TextStyleRun, TextStyleSpec } from "./text-style.js";
export type { SlideTableSpec, TableSpec, TableAppearance, TableColumnOptions } from "./tableTypes.js";
export type Engine = "clickhouse" | "trino" | "duckdb" | "jdbc";
export interface JdbcOptions {
  jars: { name: string; sha256: string }[];
  driverClass?: string;
}
export interface ClickHouseOptions {
  requestTimeoutMs?: number;
  compression?: boolean;
  settings?: Record<string, string>;
  tls?: {
    certificateAuth?: boolean;
    caCert?: string | null;
    clientCert?: string | null;
    clientKey?: string | null;
  } | null;
}
export interface ClickHousePublicOptions {
  requestTimeoutMs?: number;
  compression?: boolean;
  settings?: Record<string, string>;
  tls?: {
    certificateAuth?: boolean;
    hasCaCert: boolean;
    hasClientCert: boolean;
    hasClientKey: boolean;
  };
}
export interface TrinoOptions {
  externalAuthentication?: boolean;
  tls?: { caCert?: string | null } | null;
}
export interface TrinoPublicOptions {
  externalAuthentication?: boolean;
  tls?: { hasCaCert: boolean };
}
export interface Connection {
  id: string;
  name: string;
  engine: Engine;
  url: string;
  username: string;
  database?: string;
  catalog?: string;
  schema?: string;
  hasPassword: boolean;
  exportFolder?: string;
  clickhouse?: ClickHousePublicOptions;
  trino?: TrinoPublicOptions;
  jdbc?: JdbcOptions;
  createdAt?: string;
}
export interface ConnectionInput {
  name: string;
  engine: Exclude<Engine, "duckdb">;
  url: string;
  username: string;
  password?: string;
  database?: string;
  catalog?: string;
  schema?: string;
  clickhouse?: ClickHouseOptions | null;
  trino?: TrinoOptions | null;
  jdbc?: JdbcOptions;
}
export interface SchemaTable {
  catalog?: string;
  schema: string;
  name: string;
  columns?: { name: string; type: string }[];
}
export interface SqlFunction {
  name: string;
  isAggregate: boolean;
  isWindow?: boolean;
  description?: string;
  syntax?: string;
}
export interface SqlFunctionCatalog {
  functions: SqlFunction[];
  aggregateCombinators: string[];
}
export interface QuerySource {
  dateRange?: DateRangeOptions;
  connectionId: string;
  sql: string;
  database?: string;
  catalog?: string;
  schema?: string;
}
export interface QueryDocument extends QuerySource {
  id: string;
  name: string;
  revision: number;
  updatedAt: string;
}
export interface Column {
  id: string;
  name: string;
  type: string;
}
export type Cell =
  string | number | boolean | null | Cell[] | { [key: string]: Cell };
export interface ResultSet {
  id: string;
  columns: Column[];
  rowCount: number;
  byteCount: number;
  createdAt: string;
  source: QuerySource;
}
export interface ResultPage {
  result: ResultSet;
  rows: Cell[][];
  offset: number;
  total: number;
}
export type RunStatus =
  | "running"
  | "paused"
  | "cancelling"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";
export interface QueryRun {
  batch?: DateBatchProgress;
  id: string;
  status: RunStatus;
  source: QuerySource;
  resultSetId?: string;
  error?: string;
  startedAt: string;
  finishedAt?: string;
  rowCount?: number;
  elapsedMs?: number;
  progress?: string;
}
export type ChartAxisSide = "left" | "right";
export type ChartNumberFormat =
  "auto" | "integer" | "decimal" | "percent" | "percent100" | "compact";
/** left/right refer to metric axes, even when bars are horizontal. */
export type ChartNumericAxis = ChartAxisSide | "x" | "frequency";
export interface ChartAxisSettings {
  /** Bounds and steps are in original data units, before display formatting. */
  min?: number;
  max?: number;
  step?: number;
  numberFormat?: ChartNumberFormat;
  scale?: "none" | "thousand" | "million" | "billion";
  decimals?: number;
  unit?: string;
}
export type ChartMetricStyle = "bar" | "line" | "area";
export type ChartKind =
  | ChartMetricStyle
  | "scatter"
  | "composed"
  | "sparkline"
  | "gantt"
  | "heatmap"
  | "histogram";
export type {
  ChartMarkStyle,
  ChartMarkRule,
  ChartMarkCondition,
} from "./chart-mark-style.js";
export interface CustomChartPalette {
  id: string;
  name: string;
  colors: string[];
}
export type ChartAggregate = TableAggregate | "median";
export interface ChartFormula {
  name: string;
  expression: string;
}
export interface ChartSpec {
  analysis?: {
    aggregate?: "avg" | "sum" | "min" | "max" | "median";
    /** Per-Y overrides. Unspecified metrics use aggregate or sum when grouping. */
    metricAggregates?: Record<string, ChartAggregate>;
    /** Independent Y slots for additional aggregations of the same input column. */
    metricSources?: Record<string, string>;
    /** Virtual Y columns keyed by calc:<id>, evaluated per X and series group. */
    formulas?: Record<string, ChartFormula>;
    month?: boolean;
    filter?: { column: string; value: string };
  };
  /** Omitted on older documents, which inherit the canvas or slide. */
  surface?: {
    mode: "transparent" | "auto" | "solid";
    color?: string;
    padding?: BoardPadding;
    radius?: number;
  };
  kpi?: {
    enabled: boolean;
    comparison?: "previous" | "first" | "none";
    delta?: "relative" | "absolute" | "both";
    direction?: "up" | "down" | "neutral";
  };
  kind: ChartKind;
  /** Calendar layouts place one daily value on the UTC calendar. */
  heatmapLayout?: "matrix" | "week" | "month" | "year";
  /** Show the day of the month independently of metric labels. Defaults to true. */
  showDayNumbers?: boolean;
  /** Months per row in the monthly heatmap. Defaults to one. */
  calendarMonths?: 1 | 2 | 3;
  axisSettings?: Partial<Record<ChartNumericAxis, ChartAxisSettings>>;
  /** Count rows for each category and optional breakdown instead of binding a numeric metric. */
  countRows?: boolean;
  /** Number of equal-width histogram intervals; omit for automatic binning. */
  binCount?: number;
  /** Chart-only display names keyed by Y metric ID, independent of source column names. */
  metricNames?: Record<string, string>;
  /** A composed chart uses the same mark for all breakdowns of a metric. */
  metricStyles?: Record<string, ChartMetricStyle>;
  metricAxes?: Record<string, ChartAxisSide>;
  composedAxes?: Partial<
    Record<
      ChartAxisSide,
      {
        visible?: boolean;
        numberFormat?: ChartNumberFormat;
      }
    >
  >;
  orientation?: "vertical" | "horizontal";
  x: string;
  y: string[];
  series?: string;
  stacked?: boolean;
  /** Normalize each visible stack by sign. Older documents use absolute values. */
  stackMode?: "absolute" | "percent";
  legend: boolean;
  legendPosition?: "top" | "bottom" | "left" | "right";
  legendAlign?: "start" | "center" | "end";
  legendPriority?: boolean;
  showXAxis?: boolean;
  showYAxis?: boolean;
  /** Reveal long category names before lengthening horizontal bars. */
  categoryLabelPriority?: boolean;
  /** Format only category ticks. Categories move to Y for horizontal bars. */
  categoryDateFormat?: ChartDateFormat;
  /** Counterclockwise rotation of the physical X tick labels in degrees. */
  xLabelAngle?: (typeof CHART_LABEL_ANGLES)[number];
  /** Display every Nth X tick. Omitted means fit to available space. */
  xLabelStep?: (typeof CHART_LABEL_STEPS)[number];
  showGrid?: boolean;
  showLabels?: boolean;
  /** Optional source column for point captions. Does not change the plotted metric. */
  labelColumn?: string;
  /** Gantt uses x for the task, y for [start, end] and optional progress in percent. */
  ganttProgress?: string;
  /** Entry animation. Defaults to off on slides and on elsewhere. */
  animate?: boolean;
  showTotals?: boolean;
  labelPosition?: "auto" | "outside" | "inside";
  palette?: "default" | "cool" | "warm" | "vivid";
  /** A snapshot of the palette at the time it was applied. */
  customPalette?: CustomChartPalette;
  /** Active palette swatches by metric / breakdown identity, independent of row order. */
  seriesColors?: Record<string, string>;
  seriesStyles?: Record<string, ChartMarkStyle>;
  /** Matching rules override individual properties in array order. */
  markRules?: ChartMarkRule[];
  xLabel?: string;
  yLabel?: string;
  numberFormat?: ChartNumberFormat;
  sort?: "none" | "asc" | "desc";
}
type ArtifactKind =
  "result" | "note" | "markdown" | "shape" | "text" | "image" | "table";
export type BoardNodeData = BoardArtifactFields &
  (
    | { kind: "frame"; frame: BoardFrame }
    | { kind: "drawing"; drawing: Drawing }
    | { kind: "function-plot"; functionPlot: FunctionPlotSpec }
    | { kind: "notebook-output"; outputs: StoredNotebookOutput[] }
    | { kind: ArtifactKind }
  );
interface BoardArtifactFields {
  /** One canonical table per family. Links never embed rows or SQL. */
  linkedTableId?: string;
  linkedView?: { table: TableSpec; grid?: LinkedGridLayout };
  sourceOnly?: boolean;
  title: string;
  subtitle?: string;
  titleFontSize?: number;
  subtitleFontSize?: number;
  titleColor?: string;
  subtitleColor?: string;
  visualTable?: VisualTableSpec;
  visualTableEnabled?: boolean;
  /** A vertical resize distributes spare canvas height across data rows. */
  tableFillHeight?: boolean;
  tablePadding?: BoardPadding;
  slideTable?: SlideTableSpec;
  image?: BoardImage;
  text?: string;
  /** Clockwise degrees about the center of a free text or image block. Shapes use shape.rotation. */
  rotation?: number;
  textStyle?: TextStyleSpec;
  textRuns?: TextStyleRun[];
  shape?: ShapeSpec;
  color?: string;
  resultSetId?: string;
  source?: QuerySource;
  view?: "table" | "chart" | "custom";
  chart?: ChartSpec;
  customChart?: CustomChartSpec;
  visibleColumns?: string[];
  table?: TableSpec;
  [key: string]: unknown;
}
export type BoardArtifactEdit = Partial<BoardArtifactFields> & {
  kind?: never;
  frame?: never;
};
export interface BoardNode {
  id: string;
  slideId?: string;
  groupId?: string;
  type: "artifact";
  position: { x: number; y: number };
  data: BoardNodeData;
  width?: number;
  height?: number;
}
export type BoardHandleSide = "top" | "right" | "bottom" | "left";
export interface BoardEdgeAppearance {
  path?: "smoothstep" | "straight" | "bezier";
  line?: "solid" | "dashed" | "dotted";
  color?: string;
  width?: 1 | 2 | 3;
  startArrow?: boolean;
  endArrow?: boolean;
}
export interface BoardEdgePoint {
  x: number;
  y: number;
}
export interface BoardEdge {
  id: string;
  slideId?: string;
  /** Loose endpoints need explicit membership. Attached edges inherit it from their nodes. */
  groupId?: string;
  source?: string;
  target?: string;
  sourcePoint?: BoardEdgePoint;
  targetPoint?: BoardEdgePoint;
  /** Manual bend offset from the endpoint midpoint; absent uses automatic routing. */
  bend?: BoardEdgePoint;
  sourceHandle?: BoardHandleSide;
  targetHandle?: BoardHandleSide;
  label?: string;
  labelPosition?: number;
  /** Board-space offset from the point at labelPosition on the edge path. */
  labelOffset?: BoardEdgePoint;
  appearance?: BoardEdgeAppearance;
}
export type BoardKind = "board" | "presentation";
export interface PresentationGrid {
  columns: number;
  marginX: number;
  marginY: number;
  gutter: number;
  rowStep: number;
  visible: boolean;
  /** Kept for older readers. The editor uses visible for both display and snapping. */
  snap: boolean;
}
export interface PresentationSlide {
  id: string;
  title: string;
  /** Document pixels. Slides saved before per-slide sizing have a 1600 × 900 canvas. */
  width?: number;
  height?: number;
  lockAspectRatio?: boolean;
  background: string;
  backgroundGradient?: { endColor: string; angle?: number } | null;
  grid?: PresentationGrid;
  speakerNotes?: string;
  skipped?: boolean;
}
export interface BoardDocument {
  schemaVersion: 1;
  kind?: BoardKind;
  isTemplate?: true;
  slides?: PresentationSlide[];
  nodes: BoardNode[];
  edges: BoardEdge[];
  viewport?: { x: number; y: number; zoom: number };
}
export interface Board {
  id: string;
  name: string;
  revision: number;
  document: BoardDocument;
  updatedAt: string;
}
export interface BoardSummary {
  id: string;
  kind?: BoardKind;
  isTemplate?: true;
  name: string;
  revision: number;
  updatedAt: string;
}
export interface ApiError {
  error: string;
  code?: string;
  details?: string;
}
