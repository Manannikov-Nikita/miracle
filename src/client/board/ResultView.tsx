import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Info } from "@phosphor-icons/react";
import InspectorSection from "./InspectorSection";
import * as Tooltip from "@radix-ui/react-tooltip";
import { TOOLTIP_DELAY } from "../shortcuts";
import type { VisualTableSpec } from "../../shared/visual-table";
import type {
  Cell,
  ChartAxisSide,
  ChartSpec,
  ResultSet,
  TableSpec,
} from "../../shared/types";
import {
  chartMetricName,
  isCalendarHeatmap,
  metricAxis,
  supportsChartStacking,
} from "../../shared/chart-appearance";
import { getResultRows } from "../api";
import { AnalysisSettings } from "./LinkedChartSettings";
import { Select } from "../components/Select";
import { ErrorBox } from "../components/UI";
import { chartDuplicateWarning, isNumericColumn } from "./model";
import { chartPercentWarning } from "./chart-number";
import ChartAxisControls, { ChartTickControls } from "./ChartAxisControls";
import { CalendarFields, KpiFields, MetricRows } from "./ChartInspectorFields";
import "./chart-inspector.css";
import BoardChartPlot from "./BoardChartPlot";
import ChartDataWarning from "./ChartDataWarning";
import ChartLoadFrame from "./ChartLoadFrame";
import TableView from "./TableView";
import {
  resolveBoardSqlTable,
  savedBoardSqlTable,
  visualTableLayout,
  visualTableResultColumns,
} from "./board-sql-table";
import ChartTypePicker, { chartTypeName } from "./ChartTypePicker";
import { ChartYColumnPicker } from "./ChartYColumnPicker";
import { AddChartFormula, MetricSourceField } from "./ChartMetricControls";
import { chartAggregateLabels, chartFormula, metricAggregate, metricSource } from "../../shared/chart-aggregates";
import { chartInputColumns, quickAggregate, selectMetricColumn, withMetricSelection } from "./chart-metrics";
import HistogramBinCount from "./HistogramBinCount";
import type { CustomChartSpec } from "../../shared/custom-charts";
import CustomChart from "./CustomChart";
import ChartColors from "./ChartColors";
import LegendPositionPicker from "./LegendPositionPicker";
import {
  chartBindingError,
  missingChartFields,
  normalizeChartSpec,
  snapshotChartSeries,
} from "./chartTableModel";
import { useChartTableData } from "./useChartTableData";
import { createTableSpec, snapshotTableSpec } from "./tableModel";
import BoardVisualTable from "./BoardVisualTable";
import { useSlideTable } from "./slide-table-context";
export { BoardVisualTable };

const plural = new Intl.PluralRules("ru-RU");
function rowCount(count: number) {
  const form = plural.select(count);
  return (
    count.toLocaleString("ru-RU") +
    " " +
    (form === "one" ? "строка" : form === "few" ? "строки" : "строк")
  );
}

export function Chart({
  result,
  spec: savedSpec,
  table,
  visibleColumns,
  presentation,
  presentationBackground,
  gradientEnd,
  waitingForMetadata,
  visualTable,
}: {
  result: ResultSet | null;
  spec?: ChartSpec;
  table?: TableSpec;
  visibleColumns?: string[];
  presentation?: boolean;
  presentationBackground?: string;
  gradientEnd?: string;
  waitingForMetadata: boolean;
  visualTable?: VisualTableSpec;
}) {
  const { data, error, preparationError, retry, message } = useChartTableData(
    result,
    table,
    visibleColumns,
    savedSpec?.kind === "histogram" || savedSpec?.kind === "gantt" ||
      savedSpec?.countRows ||
      (result && !result.columns.some(isNumericColumn))
      ? "table"
      : "chart",
    visualTable,
    savedSpec,
  );
  const prepared = useMemo(() => {
    if (waitingForMetadata || !data?.rows.length || !data.columns.length)
      return null;
    try {
      const binding = chartBindingError(
        data.columns,
        savedSpec,
        visualTable?.columns ?? result?.columns,
      );
      if (binding) return { error: binding, binding };
      const spec = savedSpec ?? normalizeChartSpec(data.columns);
      if (!spec.countRows && spec.kind !== "histogram" && !spec.y.length)
        return { emptyMetrics: true };
      const series = snapshotChartSeries(data, spec);
      if (spec.kind === "gantt" && !series.length) return null;
      const columnName = (id: string) =>
        data.columns.find((c) => c.id === id)?.name ?? id;
      const metrics = spec.countRows
        ? "Количество строк"
        : spec.y.map(id => chartMetricName(spec, id) ?? columnName(id)).join(", ");
      const warning =
        [
          chartPercentWarning(spec, data.columns),
          chartDuplicateWarning(series, spec),
        ]
          .filter(Boolean)
          .join(" ") || undefined;
      return {
        plot: {
          spec,
          columns: data.columns,
          series,
          warning,
          presentationBackground,
          gradientEnd,
          label: [
            chartTypeName(spec),
            columnName(spec.x),
            metrics,
            spec.series && "разбивка по полю " + columnName(spec.series),
            rowCount(data.rows.length),
          ]
            .filter(Boolean)
            .join(" · "),
        },
      };
    } catch (cause) {
      return { error: cause instanceof Error ? cause.message : String(cause) };
    }
  }, [
    data,
    savedSpec,
    result?.columns,
    visualTable?.columns,
    presentationBackground,
    gradientEnd,
    waitingForMetadata,
  ]);

  const waitingForRows = waitingForMetadata || !data;
  const failure =
    !waitingForMetadata && (error || preparationError || message || prepared?.error);
  const lastPlot = useRef<
    | {
        plot: ComponentProps<typeof BoardChartPlot> & { warning?: string };
        savedSpec?: ChartSpec;
      }
    | undefined
  >(undefined);
  // Retain exactly the visible plot while both the metadata and full rows are replaced.
  useLayoutEffect(() => {
    if (!waitingForRows || failure)
      lastPlot.current = prepared?.plot
        ? { plot: prepared.plot, savedSpec }
        : undefined;
  }, [waitingForRows, prepared, failure, savedSpec]);

  if (failure)
    return (
      <ErrorBox
        className="board-error nowheel"
        error={failure}
        title={
          error
            ? "Не удалось загрузить данные графика."
            : "Не удалось построить график."
        }
        hint={
          error
            ? "Повторите загрузку сохранённого снимка."
            : (prepared?.binding ??
              preparationError ??
              "Проверьте выбранные столбцы и тип графика в свойствах блока.")
        }
        actions={
          error ? (
            <button type="button" onClick={retry}>
              Повторить загрузку
            </button>
          ) : undefined
        }
      />
    );
  // A snapshot may change alongside its saved chart settings. Only reuse a
  // layout when it still describes the requested axes, series and appearance.
  const retained = lastPlot.current;
  const sameSettings =
    waitingForRows &&
    retained &&
    (retained.savedSpec === savedSpec ||
      JSON.stringify(retained.savedSpec) === JSON.stringify(savedSpec));
  const plot = waitingForRows
    ? sameSettings
      ? retained.plot
      : undefined
    : prepared?.plot;
  return (
    <ChartLoadFrame
      busy={waitingForRows}
      inlineSkeleton={!!plot}
      spec={savedSpec}
      count={
        result &&
        !visualTable &&
        !waitingForMetadata &&
        (!savedSpec?.series || savedSpec.kind === "histogram") &&
        !table?.reshape &&
        !table?.filters?.length
          ? savedSpec?.kind === "histogram"
            ? result.rowCount
            : Math.min(result.rowCount, 32)
          : undefined
      }
    >
      {plot ? (
        <>
          <ChartDataWarning message={plot.warning} />
          <BoardChartPlot {...plot} presentation={presentation} loading={waitingForRows} />
        </>
      ) : !waitingForRows ? (
        <div className="board-loading">
          {!data?.columns.length
            ? "Для графика нужен хотя бы один видимый столбец."
            : savedSpec?.kind === "gantt"
              ? "Нет задач с датами начала и окончания."
            : prepared?.emptyMetrics
              ? "Добавьте метрику в разделе «Данные»."
              : table?.filters?.length || visualTable?.filters?.length || savedSpec?.analysis?.filter
                ? "Нет строк, подходящих под фильтры."
                : "В результате нет строк."}
        </div>
      ) : null}
    </ChartLoadFrame>
  );
}
type ChartSettingsProps = {
  linked?: boolean;
  presentation?: boolean;
  presentationBackground?: string;
  gradientEnd?: string;
  result?: ResultSet;
  visualTable?: VisualTableSpec;
  spec: ChartSpec;
  inferBindings?: boolean;
  table?: TableSpec;
  visibleColumns?: string[];
  onChange: (value: ChartSpec) => void;
  onTableChange?: (value: TableSpec) => void;
  disabled?: boolean;
};
export function ChartSettings(props: ChartSettingsProps) {
  const { data, error, preparationError, retry, message } = useChartTableData(
    props.result ?? null,
    props.table,
    props.visibleColumns,
    props.spec.kind === "histogram" || props.spec.kind === "gantt" ||
      props.spec.countRows ||
      (props.result && !props.result.columns.some(isNumericColumn))
      ? "table"
      : "metadata",
    props.visualTable,
    props.inferBindings ? undefined : props.spec,
  );
  const transformed =
    !!props.visualTable ||
    props.table !== undefined ||
    props.visibleColumns !== undefined;
  const sourceColumns = useMemo(
    () =>
      props.visualTable
        ? visualTableResultColumns(props.visualTable, props.result?.columns)
        : (props.result?.columns ?? []),
    [props.visualTable, props.result?.columns],
  );
  const spec = useMemo(
    () =>
      props.inferBindings && data
        ? normalizeChartSpec(data.columns)
        : props.spec,
    [data, props.inferBindings, props.spec],
  );
  const available = useMemo(
    () => chartInputColumns(spec, data?.columns ?? sourceColumns),
    [spec, data, sourceColumns],
  );
  const bindingError = chartBindingError(available, spec, sourceColumns);
  const missing = missingChartFields(available, spec);
  const prepareSeries = useCallback(() => {
    if (!data) return spec.kind === "histogram" || spec.kind === "gantt" ? [] : undefined;
    if (!transformed && !spec.analysis && spec.kind !== "histogram" && spec.kind !== "gantt" && !spec.countRows)
      return undefined;
    try {
      return snapshotChartSeries(data, spec);
    } catch {
      return [];
    } // Invalid axes remain editable below.
  }, [data, transformed, spec]);
  if ((error || preparationError) && !spec.analysis)
    return (
      <>
        {props.spec.kind === "histogram" && (
          <ChartTypePicker
            spec={props.spec}
            columns={sourceColumns}
            disabled={Boolean(props.disabled)}
            onChange={props.onChange}
          />
        )}
        <ErrorBox
          title="Не удалось подготовить данные графика."
          error={error ?? preparationError}
          hint={preparationError ?? "Повторите загрузку сохранённого снимка."}
          actions={
            error ? (
              <button type="button" onClick={retry}>
                Повторить загрузку
              </button>
            ) : undefined
          }
        />
      </>
    );
  // Raw column metadata is sufficient to edit histogram bindings while its
  // immutable full snapshot is still being read for grouped colors.
  if (!data && !spec.analysis && (transformed || spec.kind !== "histogram"))
    return <p role="status">Загрузка столбцов таблицы…</p>;
  const layout = props.visualTable
    ? visualTableLayout(
        props.visualTable,
        props.table,
        props.result?.columns,
        props.visibleColumns,
      )
    : (props.table ?? createTableSpec(sourceColumns, props.visibleColumns));
  const canRestore =
    props.onTableChange &&
    missing.length > 0 &&
    missing.every((id) => layout.columns?.[id]?.hidden);
  const suggestion = bindingError
    ? normalizeChartSpec(available, spec)
    : undefined;
  if (suggestion && JSON.stringify(suggestion.y) !== JSON.stringify(spec.y)) {
    // Replacing a hidden metric must not turn a count into money or a percent.
    delete suggestion.composedAxes;
    delete suggestion.axisSettings;
    delete suggestion.numberFormat;
  }
  const describe = (id: string) =>
    available.find((c) => c.id === id)?.name ?? id;
  return (
    <>
      {bindingError && (
        <div role="alert" className="chart-binding-error">
          {bindingError}
          {canRestore && (
            <button
              type="button"
              disabled={props.disabled}
              onClick={() => {
                const columns = { ...layout.columns };
                for (const id of missing)
                  columns[id] = { ...columns[id], hidden: false };
                props.onTableChange?.({ ...layout, columns });
              }}
            >
              Вернуть в таблицу
            </button>
          )}
          {suggestion &&
            (suggestion.countRows ||
              suggestion.kind === "histogram" ||
              suggestion.y.length > 0) &&
            !chartBindingError(available, suggestion) && (
              <button
                type="button"
                disabled={props.disabled}
                onClick={() => props.onChange(suggestion)}
              >
                Выбрать {describe(suggestion.x)}
                {suggestion.kind !== "histogram" && " → "}
                {suggestion.countRows
                  ? "Количество строк"
                  : suggestion.y.map(describe).join(", ")}
                {spec.series && !suggestion.series ? " · без разбивки" : ""}
              </button>
            )}
        </div>
      )}
      {(spec.analysis || props.linked) && <AnalysisSettings linked={props.linked} columns={available} spec={spec}
        disabled={props.disabled} onChange={props.onChange} message={message ?? error?.message ?? preparationError} />}
      <ChartSettingsFields
        {...props}
        onChange={next => {
          const selection = withMetricSelection(spec, next, available);
          props.onChange(props.linked && !selection.analysis
            ? { ...selection, analysis: spec.analysis ?? {} }
            : selection);
        }}
        result={{
          id: props.result?.id,
          columns: available,
        }}
        outputColumns={data?.columns ?? available}
        spec={spec}
        preparingSeries={!data}
        prepareSeries={prepareSeries}
        table={layout}
      />
    </>
  );
}
function ChartAxisSection({
  axis,
  name = `Ось ${axis}`,
  value,
  title = value,
  children,
}: {
  axis: "X" | "Y";
  name?: string;
  value: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <InspectorSection
      name={name}
      value={value}
      title={title}
      label={
        <span
          className="board-chart-axis-name"
          data-axis={axis}
          title={axis === "X" ? "Горизонтальная ось" : "Вертикальная ось"}
        >
          {name}
        </span>
      }
    >
      {children}
    </InspectorSection>
  );
}

function ChartDataHint({ spec }: { spec: ChartSpec }) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip.Provider delayDuration={TOOLTIP_DELAY} skipDelayDuration={0}>
      <Tooltip.Root open={open} onOpenChange={setOpen}>
        <Tooltip.Trigger
          type="button"
          data-tooltip=""
          className="board-chart-data-info"
          aria-label="О данных графика"
          onClick={(event) => {
            event.preventDefault();
            setOpen(true);
          }}
        >
          <Info size={15} aria-hidden="true" />
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            className="menu-surface board-chart-data-hint"
            side="bottom"
            align="start"
            sideOffset={4}
            collisionPadding={8}
            onEscapeKeyDown={(event) => event.stopPropagation()}
          >
            {spec.kind === "gantt"
              ? "Одна строка — одна задача. Дата окончания входит в срок. Если задано время, задача заканчивается в этот момент. Прогресс — от 0 до 100 %."
              : spec.kind === "histogram"
              ? "До 50 000 исходных строк. Высота столбца показывает число значений в интервале."
              : isCalendarHeatmap(spec)
                ? "До 5 000 календарных дней, включая пропуски. Даты со временем учитываются по UTC."
                : "До 5 000 точек. Данные учитывают преобразования таблицы."}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}

function ChartSection({ active, mounted = true, children }: {
  active: boolean;
  mounted?: boolean;
  children: ReactNode;
}) {
  if (!mounted && !active) return null;
  return <div className="chart-section" hidden={!active}>{children}</div>;
}

function GanttFields({ spec, columns, disabled, onChange }: {
  spec: ChartSpec;
  columns: ResultSet["columns"];
  disabled: boolean;
  onChange: (patch: Partial<ChartSpec>) => void;
}) {
  const options = columns.map(({ id, name }) => ({ value: id, label: name }));
  return (
    <>
      {["Задача", "Начало", "Окончание"].map((label, index) => (
        <label key={label} className="board-chart-field">
          {label}
          <Select
            aria-label={label}
            disabled={disabled}
            value={(index === 0 ? spec.x : spec.y[index - 1]) ?? ""}
            placeholder="Выберите столбец"
            options={options}
            onValueChange={value => onChange(index === 0 ? { x: value } : {
              y: [index === 1 ? value : spec.y[0] ?? value, index === 2 ? value : spec.y[1] ?? value],
            })}
          />
        </label>
      ))}
      <label className="board-chart-field">
        Прогресс, %
        <Select
          aria-label="Прогресс, %"
          disabled={disabled}
          value={spec.ganttProgress ?? ""}
          placeholder="Столбец недоступен"
          options={[{ value: "", label: "Нет" }, ...options]}
          onValueChange={value => onChange({ ganttProgress: value || undefined })}
        />
      </label>
      <label className="board-chart-field">
        Порядок
        <Select
          aria-label="Порядок задач"
          disabled={disabled}
          value={spec.sort ?? "none"}
          options={[
            { value: "none", label: "Как в таблице" },
            { value: "asc", label: "Сначала ранние" },
            { value: "desc", label: "Сначала поздние" },
          ]}
          onValueChange={value => onChange({ sort: value as ChartSpec["sort"] })}
        />
      </label>
    </>
  );
}

function ChartSettingsFields({
  linked,
  presentation = false,
  presentationBackground,
  gradientEnd,
  result,
  outputColumns,
  spec,
  onChange,
  table,
  onTableChange,
  disabled = false,
  prepareSeries,
  preparingSeries,
}: Omit<ChartSettingsProps, "result"> & {
  result: { id?: string; columns: ResultSet["columns"] };
  outputColumns: ResultSet["columns"];
  preparingSeries: boolean;
  prepareSeries: () => ReturnType<typeof snapshotChartSeries> | undefined;
}) {
  // Creating a linked chart opens the inspector during the camera move.
  // Mount its hidden controls on first visit, retaining edits on tab switches.
  const [section, setSection] = useState("Данные");
  const [adding, setAdding] = useState<"column" | "formula">();
  const [visited, setVisited] = useState(() => new Set<string>());
  const mountColors = !linked || visited.has("Оформление") || section === "Оформление";
  const preparedSeries = useMemo(
    () => (mountColors ? prepareSeries() : undefined),
    [mountColors, prepareSeries],
  );
  const set = (patch: Partial<ChartSpec>) => onChange({ ...spec, ...patch });
  const horizontal = spec.kind === "bar" && spec.orientation === "horizontal";
  const sparkline = spec.kind === "sparkline";
  const heatmap = spec.kind === "heatmap";
  const calendar = isCalendarHeatmap(spec);
  const histogram = spec.kind === "histogram";
  const scatter = spec.kind === "scatter";
  const gantt = spec.kind === "gantt";
  const hasSeriesLegend =
    !calendar && (Boolean(spec.series) || (!histogram && !gantt &&
      (spec.y.length > 1 || spec.y.some(id => chartMetricName(spec, id)))));
  const categoryAxis = histogram
    ? "Числовой столбец"
    : sparkline
      ? "Категория"
      : horizontal
        ? "Ось Y"
        : "Ось X";
  const columnOptions = result.columns.map(({ id, name }) => ({
    value: id,
    label: name,
  }));
  const columnsById = new Map(
    result.columns.map((column) => [column.id, column]),
  );
  // A rule or an individual series can enable labels independently. Keep a
  // stale binding repairable even when the regular label toggle is hidden.
  const canShowLabels = !(sparkline && spec.kpi?.enabled);
  const showLabelColumn =
    (spec.labelColumn !== undefined && !outputColumns.some(c => c.id === spec.labelColumn)) ||
    (canShowLabels &&
      (spec.showLabels ||
        spec.markRules?.some(({ style }) => style.showLabel) ||
        Object.values(spec.seriesStyles ?? {}).some((style) => style.showLabel)));
  const categoryColumn = columnsById.get(spec.x);
  const bindingColumns =
    histogram || scatter
      ? result.columns.filter(isNumericColumn)
      : result.columns;
  const metricColumns = result.columns.filter(c => c.id !== spec.x && c.id !== spec.series);
  const selectedMetrics = spec.y.flatMap(id => {
    const formula = chartFormula(spec, id);
    if (formula) return [{ id, name: formula.name, type: "Decimal" }];
    const column = columnsById.get(metricSource(spec, id));
    return column && (isNumericColumn(column) || metricAggregate(spec, id) === "count")
      ? [{ ...column, id }] : [];
  });
  const selectedIds = selectedMetrics.map(metric => metric.id);
  const hasCount = spec.countRows && !scatter;
  const categoryValue =
    categoryColumn?.name ??
    (histogram && !bindingColumns.length
      ? "Нет числовых столбцов"
      : "Не выбрано");
  const metricNames = selectedMetrics.map(m => chartMetricName(spec, m.id) ?? m.name);
  const metricValue = hasCount
    ? "Количество строк"
    : selectedMetrics.length > 1
      ? `${selectedMetrics.length} столб${selectedMetrics.length < 5 ? "ца" : "цов"}`
      : (metricNames[0] ?? "Не выбрано");
  const metricTitle = metricNames.join(", ");
  const sortLabel = horizontal ? "Порядок Y" : "Порядок X";
  const typeLabel = horizontal ? "Тип данных Y" : "Тип данных X";

  const setAxis = (side: ChartAxisSide, patch: { visible: boolean }) =>
    set({
      composedAxes: {
        ...spec.composedAxes,
        [side]: { ...spec.composedAxes?.[side], ...patch },
      },
    });
  const scale = (axis: ChartAxisSide | "x" | "frequency") => (
    <ChartAxisControls
      spec={spec}
      axis={axis}
      columns={outputColumns}
      disabled={disabled}
      onChange={set}
    />
  );
  const visibility = (axis: "X" | "Y") => {
    const field = axis === "X" ? "showXAxis" : "showYAxis";
    const label = gantt ? (axis === "X" ? "Шкала времени" : "Названия задач") : "Показывать ось " + axis;
    return (
      <>
        <label>
          <input
            type="checkbox"
            aria-label={label}
            checked={spec[field] ?? true}
            onChange={(e) => set({ [field]: e.target.checked })}
          />
          {label}
        </label>
        <ChartTickControls
          axis={axis}
          spec={spec}
          disabled={disabled}
          onChange={set}
        />
      </>
    );
  };
  const bindingFields = (
    <>
      <label>
        {histogram || scatter ? "Столбец" : "Категория"}
        <Select
          aria-label={categoryAxis}
          disabled={disabled || !bindingColumns.length}
          placeholder={
            histogram && !bindingColumns.length
              ? "Нет числовых столбцов"
              : undefined
          }
          value={spec.x}
          onValueChange={(value) => set({ x: value })}
          options={bindingColumns.map(({ id, name }) => ({
            value: id,
            label: name,
          }))}
        />
      </label>
      {histogram && (
        <>
          <HistogramBinCount
            value={spec.binCount}
            onChange={(binCount) => set({ binCount })}
            disabled={disabled}
          />
        </>
      )}
      {!histogram && !scatter && categoryColumn && table && onTableChange && (
        <label>
          Тип данных
          <Select
            aria-label={typeLabel}
            disabled={disabled}
            value={table.columns?.[spec.x]?.dataType ?? "auto"}
            options={[
              { value: "auto", label: `Авто · ${categoryColumn.type}` },
              { value: "date", label: "Дата" },
            ]}
            onValueChange={(dataType) =>
              onTableChange({
                ...table,
                columns: {
                  ...table.columns,
                  [spec.x]: {
                    ...table.columns?.[spec.x],
                    dataType: dataType as "auto" | "date",
                  },
                },
              })
            }
          />
        </label>
      )}
      {!histogram && (
        <label>
          Порядок
          <Select
            aria-label={sortLabel}
            disabled={disabled}
            value={spec.sort ?? "none"}
            onValueChange={(value) => set({ sort: value as ChartSpec["sort"] })}
            options={[
              { value: "none", label: "Как в таблице" },
              { value: "asc", label: "По возрастанию" },
              { value: "desc", label: "По убыванию" },
            ]}
          />
        </label>
      )}
    </>
  );
  const metricControls = { spec, columns: result.columns, disabled, onChange: set };
  const addFormula = (
    <AddChartFormula {...metricControls} adding={adding === "formula"}
      setAdding={open => setAdding(open ? "formula" : undefined)} />
  );
  const valueFields = (
    <div className="board-y-fields">
      {hasCount && <span>Количество строк</span>}
      {selectedMetrics.length > 0 && (
        <MetricRows
          spec={spec}
          metrics={selectedMetrics}
          columns={metricColumns}
          allColumns={result.columns}
          onChange={set}
          disabled={disabled}
        />
      )}
      <div className="chart-metric-actions">
        {metricColumns.length > 0 && (
          <ChartYColumnPicker
            open={adding === "column"}
            onOpenChange={open => setAdding(current => open ? "column" : current === "column" ? undefined : current)}
            columns={metricColumns.map(column => ({
              ...column,
              aggregateLabel: chartAggregateLabels[quickAggregate(column)],
              repeatable: isNumericColumn(column),
            }))}
            value={selectedIds}
            disabled={disabled}
            onAdd={column =>
              set({
                ...(spec.y.length &&
                  !selectedIds.length && {
                    numberFormat: undefined,
                    axisSettings: undefined,
                    composedAxes: undefined,
                  }),
                ...selectMetricColumn({ ...spec, y: selectedIds }, column),
              })
            }
          />
        )}
        {addFormula}
      </div>
    </div>
  );
  return (
    <fieldset
      className="board-chart-settings"
      aria-label="Настройки графика"
      disabled={disabled}
    >
      {/* Keep the data hint focusable even in a read-only fieldset. */}
      <legend>
        <ChartTypePicker
          spec={spec}
          columns={result.columns}
          hint={<ChartDataHint spec={spec} />}
          disabled={disabled}
          onChange={onChange}
        />
      </legend>
      <div
        className="chart-sections"
        role="group"
        aria-label="Раздел настроек графика"
      >
        {["Данные", "Оси", "Оформление"].map((item) => (
          <button
            type="button"
            aria-label={calendar && item === "Оси" ? "Числа" : item}
            key={item}
            aria-pressed={section === item}
            onClick={() => {
              setSection(item);
              if (linked && !visited.has(item))
                setVisited((previous) => new Set(previous).add(item));
            }}
          >
            {calendar && item === "Оси" ? "Числа" : item}
          </button>
        ))}
      </div>
      <ChartSection active={section === "Данные"}>
        {heatmap && (
          <label className="board-chart-field">
            Раскладка
            <Select
              aria-label="Раскладка тепловой карты"
              disabled={disabled}
              value={spec.heatmapLayout ?? "matrix"}
              options={[
                { value: "matrix", label: "Матрица" },
                { value: "week", label: "По неделям" },
                { value: "month", label: "По месяцам" },
                { value: "year", label: "Весь год" },
              ]}
              onValueChange={(value) =>
                set({ heatmapLayout: value as ChartSpec["heatmapLayout"] })
              }
            />
          </label>
        )}
        {calendar && spec.heatmapLayout === "month" && (
          <label className="board-chart-field">
            Месяцев в ряду
            <Select
              aria-label="Месяцев в ряду"
              disabled={disabled}
              value={String(spec.calendarMonths ?? 1)}
              options={["1", "2", "3"].map((value) => ({
                value,
                label: value,
              }))}
              onValueChange={(value) =>
                set({
                  calendarMonths: Number(value) as ChartSpec["calendarMonths"],
                })
              }
            />
          </label>
        )}
        {calendar ? (
          <>
            <CalendarFields
              {...metricControls}
              metrics={[...metricColumns.filter(isNumericColumn),
                ...selectedMetrics.filter(c => chartFormula(spec, c.id) || !isNumericColumn(c))]}
            />
            {selectedMetrics.length === 1 && !hasCount && (
              <MetricSourceField {...metricControls} key={selectedMetrics[0].id}
                metric={selectedMetrics[0]} label={selectedMetrics[0].name} />
            )}
            {addFormula}
          </>
        ) : (
          <>
            {gantt ? <GanttFields {...metricControls} /> : <div className="board-inspector-sections">
              <ChartAxisSection
                axis="X"
                value={horizontal ? metricValue : categoryValue}
                title={(horizontal && metricTitle) || undefined}
              >
                {horizontal ? valueFields : bindingFields}
              </ChartAxisSection>
              {!histogram && (
                <ChartAxisSection
                  axis="Y"
                  value={horizontal ? categoryValue : metricValue}
                  title={(!horizontal && metricTitle) || undefined}
                >
                  {horizontal ? bindingFields : valueFields}
                </ChartAxisSection>
              )}
            </div>}
            <label className="board-chart-field">
              Разбивка
              <Select
                aria-label="Разбивка"
                disabled={disabled}
                value={spec.series ?? ""}
                onValueChange={(value) =>
                  set({
                    series: value || undefined,
                    ...((histogram || gantt) && value && !spec.series && { legend: true }),
                  })
                }
                options={[{ value: "", label: "Нет" }, ...columnOptions]}
              />
            </label>
          </>
        )}
        {(histogram || supportsChartStacking(spec.kind)) && spec.series && (
          <label>
            <input
              type="checkbox"
              checked={spec.stacked ?? false}
              onChange={(e) => set({ stacked: e.target.checked })}
            />
            С накоплением
          </label>
        )}
        {(histogram || supportsChartStacking(spec.kind)) &&
          spec.series &&
          spec.stacked && (
            <>
              <label className="board-chart-field">
                Накопление
                <Select
                  aria-label="Режим накопления"
                  value={spec.stackMode ?? "absolute"}
                  disabled={disabled}
                  options={[
                    { value: "absolute", label: "Значения" },
                    { value: "percent", label: "До 100%" },
                  ]}
                  onValueChange={(mode) =>
                    set({ stackMode: mode as ChartSpec["stackMode"] })
                  }
                />
              </label>
              {spec.stackMode === "percent" && (
                <p>
                  Доли видимых серий. Положительные и отрицательные значения
                  считаются отдельно.
                </p>
              )}
            </>
          )}
        {sparkline && (
          <KpiFields spec={spec} onChange={set} disabled={disabled} />
        )}
      </ChartSection>
      <ChartSection active={section === "Оси"} mounted={!linked || visited.has("Оси")}>
        <div className="board-inspector-sections">
          {gantt && <>{visibility("X")}{visibility("Y")}</>}
          {!sparkline && !calendar && !gantt && (
            <ChartAxisSection
              axis="X"
              name="Шкала X"
              value={horizontal ? metricValue : categoryValue}
            >
              {visibility("X")}
              {(histogram || scatter) && scale("x")}
              {horizontal && scale("left")}
            </ChartAxisSection>
          )}
          {spec.kind !== "composed" && !sparkline && !calendar && !gantt && (
            <ChartAxisSection
              axis="Y"
              name="Шкала Y"
              value={
                histogram ? "Частота" : horizontal ? categoryValue : metricValue
              }
            >
              {visibility("Y")}
              {!horizontal && scale(histogram ? "frequency" : "left")}
            </ChartAxisSection>
          )}
          {(sparkline || calendar) && scale("left")}
          {spec.kind === "composed" &&
            (["left", "right"] as const).map((side) => {
              const names = selectedMetrics
                .filter((m) => metricAxis(spec, m.id) === side)
                .map((m) => chartMetricName(spec, m.id) ?? m.name)
                .join(", ");
              const name = side === "left" ? "Левая ось Y" : "Правая ось Y";
              return (
                <ChartAxisSection
                  key={side}
                  axis="Y"
                  name={name}
                  value={
                    names ||
                    (hasCount && side === "left"
                      ? "Количество строк"
                      : "Нет метрик")
                  }
                >
                  {scale(side)}
                  <label>
                    <input
                      type="checkbox"
                      aria-label={`Показывать · ${name}`}
                      checked={
                        spec.composedAxes?.[side]?.visible ??
                        spec.showYAxis ??
                        true
                      }
                      onChange={(event) =>
                        setAxis(side, { visible: event.target.checked })
                      }
                    />
                    Показывать ось
                  </label>
                </ChartAxisSection>
              );
            })}
        </div>
      </ChartSection>
      <ChartSection active={section === "Оформление"} mounted={mountColors}>
        <ChartColors
          key={result.id}
          surface={{
            background: presentationBackground,
            gradientEnd,
            active: section === "Оформление",
          }}
          result={{ ...result, columns: outputColumns }}
          spec={spec}
          disabled={disabled}
          onChange={set}
          preparedSeries={preparedSeries}
          preparing={preparingSeries}
        />
        {(heatmap || hasSeriesLegend) && (
          <div className="board-chart-legend">
            <label>
              <input
                type="checkbox"
                checked={spec.legend}
                onChange={(e) => set({ legend: e.target.checked })}
              />
              {hasSeriesLegend ? "Легенда" : "Цветовая шкала"}
            </label>
            {hasSeriesLegend && spec.legend && (
              <>
                <LegendPositionPicker
                  position={spec.legendPosition}
                  align={spec.legendAlign}
                  disabled={disabled}
                  onChange={set}
                />
                <label title="Сверху и снизу легенда прокручивается по горизонтали, сбоку — по вертикали. Используйте колесо мыши или трекпад.">
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={spec.legendPriority === false}
                    onChange={(e) => set({ legendPriority: !e.target.checked })}
                  />
                  Прокручивать легенду
                </label>
              </>
            )}
          </div>
        )}
        <div className="board-chart-appearance">
          <div className="board-chart-appearance-fields">
            {horizontal && spec.showYAxis !== false && (
              <label title="При увеличении ширины карточки сначала показать длинные названия категорий на оси Y">
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={spec.categoryLabelPriority !== false}
                  onChange={(e) =>
                    set({ categoryLabelPriority: e.target.checked })
                  }
                />
                Сначала раскрывать подписи категорий
              </label>
            )}
            <div className="board-chart-visibility">
              {!sparkline && !heatmap && (
                <label>
                  <input
                    type="checkbox"
                    checked={spec.showGrid ?? true}
                    onChange={(event) =>
                      set({ showGrid: event.target.checked })
                    }
                  />
                  Сетка
                </label>
              )}
              {canShowLabels && (
                <label>
                  <input
                    type="checkbox"
                    checked={spec.showLabels ?? false}
                    onChange={(event) =>
                      set({ showLabels: event.target.checked })
                    }
                  />
                  {sparkline ? "Последнее значение" : "Значения"}
                </label>
              )}
              {calendar && (
                <label>
                  <input
                    type="checkbox"
                    checked={spec.showDayNumbers ?? true}
                    onChange={(event) =>
                      set({ showDayNumbers: event.target.checked })
                    }
                  />
                  Номера дней
                </label>
              )}
              {spec.kind === "bar" &&
                spec.stacked &&
                spec.stackMode !== "percent" &&
                spec.series && (
                  <label>
                    <input
                      type="checkbox"
                      checked={spec.showTotals !== false}
                      onChange={(event) =>
                        set({ showTotals: event.target.checked })
                      }
                    />
                    Итоги столбцов
                  </label>
                )}
            </div>
            {showLabelColumn && (
              <label>
                Подписи данных
                <Select
                  aria-label="Столбец для подписей данных"
                  disabled={disabled}
                  value={spec.labelColumn ?? ""}
                  placeholder="Столбец недоступен"
                  onValueChange={(value) =>
                    set({ labelColumn: value || undefined })
                  }
                  options={[
                    { value: "", label: gantt ? "Прогресс или даты" : "Значение метрики" },
                    ...outputColumns.map(({ id, name }) => ({ value: id, label: name })),
                  ]}
                />
              </label>
            )}
            {spec.showLabels && spec.kind === "bar" && (
              <label>
                Положение подписей
                <Select
                  aria-label="Положение подписей"
                  disabled={disabled}
                  value={spec.labelPosition ?? "auto"}
                  onValueChange={(value) =>
                    set({ labelPosition: value as ChartSpec["labelPosition"] })
                  }
                  options={[
                    { value: "auto", label: "Авто" },
                    { value: "outside", label: "Снаружи" },
                    { value: "inside", label: "Внутри" },
                  ]}
                />
              </label>
            )}
            <label>
              <input
                type="checkbox"
                disabled={disabled}
                checked={spec.animate ?? !presentation}
                onChange={(event) => set({ animate: event.target.checked })}
              />
              Анимация появления
            </label>
          </div>
        </div>
      </ChartSection>
    </fieldset>
  );
}
export default function ResultView({
  boardId,
  nodeId,
  formattingActive,
  id,
  view,
  chart,
  customChart,
  visibleColumns,
  table: storedLayout,
  onMetadata,
  onSourceCapability,
  reportChartStatus,
  presentationBackground,
  gradientEnd,
  onTableChange,
  visualTable,
  visualTableEnabled,
  onVisualTableChange,
  onInspectSettings,
}: {
  boardId?: string;
  nodeId?: string;
  formattingActive?: boolean;
  id: string;
  view: "table" | "chart" | "custom";
  chart?: ChartSpec;
  customChart?: CustomChartSpec;
  visibleColumns?: string[];
  table?: TableSpec;
  reportChartStatus?: boolean;
  presentationBackground?: string;
  gradientEnd?: string;
  onMetadata?: (result: ResultSet) => void;
  onSourceCapability?: (id: string, supported: boolean) => void;
  onTableChange?: (table: TableSpec, grid?: VisualTableSpec) => void;
  onInspectSettings?: (section: "columns" | "data", columnId?: string) => void;
  visualTable?: VisualTableSpec;
  visualTableEnabled?: boolean;
  onVisualTableChange?: (table: VisualTableSpec) => void;
}) {
  const [result, setResult] = useState<ResultSet | null>(null);
  const [rows, setRows] = useState<Cell[][]>();
  const [failure, setFailure] = useState<{ id: string; error: Error }>();
  const error = failure?.id === id ? failure.error : undefined;
  const [retry, setRetry] = useState(0);
  const [showCustomTable, setShowCustomTable] = useState(false);
  const [unsupportedSource, setUnsupportedSource] = useState<string>();
  const reportSourceCapability = useCallback(
    (sourceId: string, supported: boolean) => {
      if (!supported) setUnsupportedSource(sourceId);
      onSourceCapability?.(sourceId, supported);
    },
    [onSourceCapability],
  );
  const table = useMemo(
    () =>
      storedLayout && !visualTable && result?.id === id
        ? snapshotTableSpec(result.columns, storedLayout)
        : storedLayout,
    [storedLayout, visualTable, result, id],
  );
  const savedGrid = savedBoardSqlTable(
    { visualTable, visualTableEnabled, table, visibleColumns },
    result ?? undefined,
    Boolean(presentationBackground),
  );
  // Keep the same renderer for SQL snapshots throughout slide editing.
  // Actual write access still comes only from the selected card's callbacks.
  const slideEditor = useSlideTable()?.editor;
  const useGridInPresentation = Boolean(slideEditor || onVisualTableChange);
  const gridSpec = useMemo(() => {
    if (view !== "table" || result?.id !== id) return;
    if (presentationBackground && !useGridInPresentation) return savedGrid;
    if (!savedGrid && unsupportedSource === id) return;
    return resolveBoardSqlTable(result, savedGrid, table, visibleColumns);
  }, [
    view,
    result,
    id,
    presentationBackground,
    savedGrid,
    table,
    visibleColumns,
    unsupportedSource,
    useGridInPresentation,
  ]);
  useEffect(() => setShowCustomTable(false), [id, view, boardId, nodeId]);
  const needsPage = view === "table" || showCustomTable;
  useEffect(() => {
    let live = true;
    setFailure(undefined);
    if (result?.id === id && !needsPage) {
      setRows(undefined);
      return;
    }
    getResultRows(id,0,needsPage ? 200 : 0)
      .then((page) => {
        if (!live) return;
        setRows(needsPage ? page.rows : undefined);
        setResult(page.result);
        onMetadata?.(page.result);
      })
      .catch((e) => {
        if (live)
          setFailure({
            id,
            error: e instanceof Error ? e : new Error(String(e)),
          });
      });
    return () => {
      live = false;
    };
  }, [id, retry, needsPage]);
  if (view === "custom" && !showCustomTable) {
    if (!customChart || !boardId || !nodeId)
      return (
        <ErrorBox
          className="board-error nowheel"
          title="Не удалось открыть кастомный график."
          error="Не найдены исходники или адрес блока."
          hint="Попросите агента восстановить график. Данные доступны в таблице."
          actions={
            <button type="button" onClick={() => setShowCustomTable(true)}>
              Показать таблицу
            </button>
          }
        />
      );
    return (
      <CustomChart
        boardId={boardId}
        nodeId={nodeId}
        resultSetId={id}
        spec={customChart}
        table={storedLayout}
        visibleColumns={visibleColumns}
        reportStatus={reportChartStatus}
        onShowTable={() => setShowCustomTable(true)}
      />
    );
  }
  const content = error ? (
    <ErrorBox
      className="board-error nowheel"
      error={error}
      title="Не удалось загрузить снимок."
      hint="Повторите загрузку данных этого блока."
      actions={
        <button type="button" onClick={() => setRetry((n) => n + 1)}>
          Повторить загрузку
        </button>
      }
    />
  ) : view === "chart" ? (
    <Chart
      waitingForMetadata={result?.id !== id}
      result={result}
      spec={chart}
      visualTable={savedGrid}
      table={table}
      visibleColumns={visibleColumns}
      presentationBackground={presentationBackground}
      gradientEnd={gradientEnd}
    />
  ) : !result || result.id !== id || !rows ? (
    <div className="board-loading" role="status">
      Загрузка снимка…
    </div>
  ) : gridSpec ? (
    <BoardVisualTable
      key={`${boardId}:${nodeId}`}
      formattingActive={formattingActive}
      spec={gridSpec}
      table={table}
      visibleColumns={visibleColumns}
      onTableChange={onTableChange}
      result={result}
      snapshotRows={!savedGrid ? rows : undefined}
      editable={!!onVisualTableChange}
      onInspectSettings={onInspectSettings}
      onChange={onVisualTableChange}
      presentationBackground={presentationBackground}
      allowReaderSort={!presentationBackground}
      onSourceCapability={
        (!presentationBackground || useGridInPresentation) && !savedGrid
          ? reportSourceCapability
          : undefined
      }
    />
  ) : (
    <TableView
      key={id}
      boardGrid={!presentationBackground}
      formattingActive={formattingActive}
      result={result}
      initialRows={rows}
      spec={table}
      visibleColumns={visibleColumns}
      onChange={onTableChange}
    />
  );
  return view === "custom" ? (
    <div className="board-custom-table-preview">
      <button type="button" onClick={() => setShowCustomTable(false)}>
        Вернуться к графику
      </button>
      {content}
    </div>
  ) : (
    content
  );
}
