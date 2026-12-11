import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { CaretRight, Info } from "@phosphor-icons/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import type { VisualTableSpec } from "../../shared/visual-table";
import type {
  Cell,
  ChartMetricStyle,
  ChartAxisSide,
  ChartNumberFormat,
  ChartSpec,
  ResultSet,
  TableSpec,
} from "../../shared/types";
import {
  axisNumberFormat,
  metricAxis,
  composedMetricStyle,
  supportsChartStacking,
} from "../../shared/chart-appearance";
import { getResultRows } from "../api";
import { Select } from "../components/Select";
import { ErrorBox } from "../components/UI";
import { isNumericColumn } from "./model";
import BoardChartPlot from "./BoardChartPlot";
import ChartLoadFrame from "./ChartLoadFrame";
import TableView from "./TableView";
import {
  resolveBoardSqlTable,
  savedBoardSqlTable,
  visualTableLayout,
  visualTableResultColumns,
} from "./board-sql-table";
import ChartTypePicker from "./ChartTypePicker";
import { ChartYColumnPicker } from "./ChartYColumnPicker";
import HistogramBinCount from "./HistogramBinCount";
import type { CustomChartSpec } from "../../shared/custom-charts";
import CustomChart from "./CustomChart";
import ChartColors from "./ChartColors";
import LegendPositionPicker from "./LegendPositionPicker";
import { normalizeChartSpec, tableChartSeries } from "./chartTableModel";
import { useChartTableData } from "./useChartTableData";
import { createTableSpec, snapshotTableSpec } from "./tableModel";
import BoardVisualTable from "./BoardVisualTable";
export { BoardVisualTable };

export function Chart({
  result,
  spec: savedSpec,
  table,
  visibleColumns,
  presentationBackground,
  waitingForMetadata,
  visualTable,
}: {
  result: ResultSet | null;
  spec?: ChartSpec;
  table?: TableSpec;
  visibleColumns?: string[];
  presentationBackground?: string;
  waitingForMetadata: boolean;
  visualTable?: VisualTableSpec;
}) {
  const { data, error, preparationError, retry } = useChartTableData(
    result,
    table,
    visibleColumns,
    savedSpec?.kind === "histogram" ||
      savedSpec?.countRows ||
      (result && !result.columns.some(isNumericColumn))
      ? "table"
      : "chart",
    visualTable,
  );
  const prepared = useMemo(() => {
    if (waitingForMetadata || !data?.rows.length || !data.columns.length)
      return null;
    try {
      const spec = normalizeChartSpec(data.columns, savedSpec);
      return {
        plot: {
          spec,
          columns: data.columns,
          series: tableChartSeries(data, spec),
          presentationBackground,
          label: `График: ${spec.kind}${spec.kind === "bar" && spec.orientation === "horizontal" ? ", горизонтальный" : ""}, ${data.rows.length} строк таблицы`,
        },
      };
    } catch (cause) {
      return { error: cause instanceof Error ? cause.message : String(cause) };
    }
  }, [data, savedSpec, presentationBackground, waitingForMetadata]);

  const waitingForRows = waitingForMetadata || !data;
  const failure =
    !waitingForMetadata && (error || preparationError || prepared?.error);
  const lastPlot = useRef<
    | {
        plot: ComponentProps<typeof BoardChartPlot>;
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
            : (preparationError ??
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
        <BoardChartPlot {...plot} loading={waitingForRows} />
      ) : !waitingForRows ? (
        <div className="board-loading">
          {!data?.columns.length
            ? "Для графика нужен хотя бы один видимый столбец."
            : table?.filters?.length || visualTable?.filters?.length
              ? "Нет строк, подходящих под фильтры."
              : "В результате нет строк."}
        </div>
      ) : null}
    </ChartLoadFrame>
  );
}
type ChartSettingsProps = {
  result?: ResultSet;
  visualTable?: VisualTableSpec;
  spec: ChartSpec;
  table?: TableSpec;
  visibleColumns?: string[];
  onChange: (value: ChartSpec) => void;
  onTableChange?: (value: TableSpec) => void;
  disabled?: boolean;
};
export function ChartSettings(props: ChartSettingsProps) {
  const { data, error, preparationError, retry } = useChartTableData(
    props.result ?? null,
    props.table,
    props.visibleColumns,
    props.spec.kind === "histogram" ||
      props.spec.countRows ||
      (props.result && !props.result.columns.some(isNumericColumn))
      ? "table"
      : "metadata",
    props.visualTable,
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
    () => normalizeChartSpec(data?.columns ?? sourceColumns, props.spec),
    [data?.columns, sourceColumns, props.spec],
  );
  const series = useMemo(() => {
    if (!data) return spec.kind === "histogram" ? [] : undefined;
    if (!transformed && spec.kind !== "histogram" && !spec.countRows)
      return undefined;
    try {
      return tableChartSeries(data, spec);
    } catch {
      return [];
    } // Invalid axes remain editable below.
  }, [data, transformed, spec]);
  if (error || preparationError)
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
  if (!data && (transformed || spec.kind !== "histogram"))
    return <p role="status">Загрузка столбцов таблицы…</p>;
  return (
    <ChartSettingsFields
      {...props}
      result={{
        id: props.result?.id,
        columns: data?.columns ?? sourceColumns,
      }}
      spec={spec}
      preparingSeries={!data}
      preparedSeries={series}
      table={
        props.visualTable
          ? visualTableLayout(
              props.visualTable,
              props.table,
              props.result?.columns,
              props.visibleColumns,
            )
          : (props.table ??
            createTableSpec(sourceColumns, props.visibleColumns))
      }
    />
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
  const valueId = useId();
  return (
    <details className="board-chart-axis">
      <summary aria-label={name} aria-describedby={valueId}>
        <CaretRight size={12} aria-hidden="true" />
        <span
          className="board-chart-axis-name"
          data-axis={axis}
          title={axis === "X" ? "Горизонтальная ось" : "Вертикальная ось"}
        >
          {name}
        </span>
        <span id={valueId} className="board-chart-axis-value" title={title}>
          {value}
        </span>
      </summary>
      <div className="board-chart-axis-fields">{children}</div>
    </details>
  );
}

function ChartDataHint({ histogram }: { histogram: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip.Provider delayDuration={100}>
      <Tooltip.Root open={open} onOpenChange={setOpen}>
        <Tooltip.Trigger
          type="button"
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
            {histogram
              ? "До 50 000 исходных строк. Высота столбца показывает число значений в интервале."
              : "До 5 000 точек. Данные учитывают преобразования таблицы."}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}

function ComposedMetricSettings({
  selectedMetrics,
  spec,
  disabled,
  onChange,
}: {
  selectedMetrics: ResultSet["columns"];
  spec: ChartSpec;
  disabled: boolean;
  onChange: (patch: Partial<ChartSpec>) => void;
}) {
  const [activeMetric, setActiveMetric] = useState<string>();
  const metric =
    selectedMetrics.find((column) => column.id === activeMetric) ??
    selectedMetrics[0];
  if (!metric) return null;
  return (
    <>
      {selectedMetrics.length > 1 && (
        <label>
          Метрика
          <Select
            aria-label="Метрика для оформления"
            disabled={disabled}
            value={metric.id}
            onValueChange={setActiveMetric}
            options={selectedMetrics.map((column) => ({
              value: column.id,
              label: column.name,
            }))}
          />
        </label>
      )}
      <label>
        Ось метрики
        <Select
          aria-label={`Ось метрики · ${metric.name}`}
          disabled={disabled}
          value={metricAxis(spec, metric.id)}
          options={[
            { value: "left", label: "Левая Y" },
            { value: "right", label: "Правая Y" },
          ]}
          onValueChange={(side) =>
            onChange({
              metricAxes: Object.fromEntries(
                spec.y.map((id) => [
                  id,
                  id === metric.id
                    ? (side as ChartAxisSide)
                    : metricAxis(spec, id),
                ]),
              ),
            })
          }
        />
      </label>
      <label>
        Вид метрики
        <Select
          aria-label={`Вид метрики · ${metric.name}`}
          value={composedMetricStyle(spec, metric.id)}
          disabled={disabled}
          options={[
            { value: "bar", label: "Столбцы" },
            { value: "line", label: "Линия" },
            { value: "area", label: "Область" },
          ]}
          onValueChange={(value) => {
            const selectedStyles = Object.entries(
              spec.metricStyles ?? {},
            ).filter(([id]) => spec.y.includes(id));
            onChange({
              metricStyles: {
                ...Object.fromEntries(selectedStyles),
                [metric.id]: value as ChartMetricStyle,
              },
            });
          }}
        />
      </label>
    </>
  );
}

function ChartSettingsFields({
  result,
  spec,
  onChange,
  table,
  onTableChange,
  disabled = false,
  preparedSeries,
  preparingSeries,
}: Omit<ChartSettingsProps, "result"> & {
  result: { id?: string; columns: ResultSet["columns"] };
  preparingSeries: boolean;
  preparedSeries?: ReturnType<typeof tableChartSeries>;
}) {
  const set = (patch: Partial<ChartSpec>) => onChange({ ...spec, ...patch });
  const horizontal = spec.kind === "bar" && spec.orientation === "horizontal";
  const sparkline = spec.kind === "sparkline";
  const heatmap = spec.kind === "heatmap";
  const histogram = spec.kind === "histogram";
  const scatter = spec.kind === "scatter";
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
  const categoryColumn = columnsById.get(spec.x);
  const bindingColumns = histogram
    ? result.columns.filter(isNumericColumn)
    : result.columns;
  const metricColumns = result.columns.filter(
    (column) => isNumericColumn(column) || spec.y.includes(column.id),
  );
  const selectedMetrics = spec.y.flatMap((id) => columnsById.get(id) ?? []);
  const hasCount = spec.countRows && !scatter;
  const categoryValue =
    categoryColumn?.name ??
    (histogram && !bindingColumns.length
      ? "Нет числовых столбцов"
      : "Не выбрано");
  const metricValue = hasCount
    ? "Количество строк"
    : selectedMetrics.length > 1
      ? `${selectedMetrics.length} столб${selectedMetrics.length < 5 ? "ца" : "цов"}`
      : (selectedMetrics[0]?.name ?? "Не выбрано");
  const metricTitle = selectedMetrics.map((column) => column.name).join(", ");
  const numberFormatLabel = histogram ? "Числа на оси X" : "Числа";
  const sortLabel = horizontal ? "Порядок Y" : "Порядок X";
  const typeLabel = horizontal ? "Тип данных Y" : "Тип данных X";

  const setAxis = (
    side: ChartAxisSide,
    patch: { numberFormat?: ChartNumberFormat; visible?: boolean },
  ) =>
    set({
      composedAxes: {
        ...spec.composedAxes,
        [side]: { ...spec.composedAxes?.[side], ...patch },
      },
    });
  const numberFormat = (side?: ChartAxisSide) => (
    <label>
      Числа
      <Select
        aria-label={
          side
            ? `Числа · ${side === "left" ? "левая" : "правая"} ось Y`
            : numberFormatLabel
        }
        disabled={disabled}
        value={axisNumberFormat(spec, side ?? "left")}
        onValueChange={(value) =>
          side
            ? setAxis(side, { numberFormat: value as ChartNumberFormat })
            : set({ numberFormat: value as ChartNumberFormat })
        }
        options={[
          { value: "auto", label: "Авто" },
          { value: "compact", label: "Компактно · 34.1k" },
          { value: "integer", label: "Целые" },
          { value: "decimal", label: "2 знака" },
          { value: "percent", label: "Проценты" },
        ]}
      />
    </label>
  );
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
          {numberFormat()}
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
  const valueFields = (
    <>
      <div className="board-y-fields">
        {hasCount && <span>Количество строк</span>}
        {(!hasCount || metricColumns.length > 0) && (
          <ChartYColumnPicker
            label={
              heatmap || sparkline
                ? "Столбцы метрик"
                : horizontal
                  ? "Столбцы X"
                  : "Столбцы Y"
            }
            columns={metricColumns}
            value={spec.y}
            disabled={disabled}
            onChange={(y) =>
              set({ ...(spec.countRows && { countRows: undefined }), y })
            }
          />
        )}
      </div>
      {spec.kind === "composed" && (
        <ComposedMetricSettings
          key={result.id}
          spec={spec}
          selectedMetrics={selectedMetrics}
          disabled={disabled}
          onChange={set}
        />
      )}
      {spec.kind !== "composed" && numberFormat()}
    </>
  );
  return (
    <fieldset className="board-chart-settings" disabled={disabled}>
      <legend>
        <span className="board-chart-settings-title">
          Настройки графика
          <ChartDataHint histogram={histogram} />
        </span>
      </legend>
      <ChartTypePicker
        spec={spec}
        columns={result.columns}
        disabled={disabled}
        onChange={onChange}
      />
      <div className="board-chart-axes">
        <ChartAxisSection
          axis="X"
          value={horizontal ? metricValue : categoryValue}
          title={(horizontal && metricTitle) || undefined}
        >
          {horizontal ? valueFields : bindingFields}
          {!sparkline && (
            <label>
              <input
                type="checkbox"
                aria-label="Показывать ось X"
                checked={spec.showXAxis ?? true}
                onChange={(event) => set({ showXAxis: event.target.checked })}
              />
              Показывать ось
            </label>
          )}
        </ChartAxisSection>
        <ChartAxisSection
          axis="Y"
          value={
            histogram ? "Частота" : horizontal ? categoryValue : metricValue
          }
          title={(!histogram && !horizontal && metricTitle) || undefined}
        >
          {!histogram && (horizontal ? bindingFields : valueFields)}
          {!sparkline && spec.kind !== "composed" && (
            <label>
              <input
                type="checkbox"
                aria-label="Показывать ось Y"
                checked={spec.showYAxis ?? true}
                onChange={(event) => set({ showYAxis: event.target.checked })}
              />
              Показывать ось
            </label>
          )}
        </ChartAxisSection>
        {spec.kind === "composed" &&
          (["left", "right"] as const).map((side) => {
            const names = selectedMetrics
              .filter((m) => metricAxis(spec, m.id) === side)
              .map((m) => m.name)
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
                {numberFormat(side)}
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
      <label className="board-chart-field">
        Разбивка
        <Select
          aria-label="Разбивка"
          disabled={disabled}
          value={spec.series ?? ""}
          onValueChange={(value) => set({ series: value || undefined })}
          options={[{ value: "", label: "Нет" }, ...columnOptions]}
        />
      </label>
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
      {!histogram && (
        <div className="board-chart-legend">
          <label>
            <input
              type="checkbox"
              checked={spec.legend}
              onChange={(e) => set({ legend: e.target.checked })}
            />
            Легенда
          </label>
          {spec.legend && (
            <LegendPositionPicker
              position={spec.legendPosition}
              align={spec.legendAlign}
              disabled={disabled}
              onChange={set}
            />
          )}
        </div>
      )}
      <details className="board-chart-appearance">
        <summary>Оформление</summary>
        <div className="board-chart-appearance-fields">
          <div className="board-chart-visibility">
            {!sparkline && !heatmap && (
              <label>
                <input
                  type="checkbox"
                  checked={spec.showGrid ?? true}
                  onChange={(event) => set({ showGrid: event.target.checked })}
                />
                Сетка
              </label>
            )}
            <label>
              <input
                type="checkbox"
                checked={spec.showLabels ?? false}
                onChange={(event) => set({ showLabels: event.target.checked })}
              />
              {sparkline ? "Последнее значение" : "Значения"}
            </label>
            {spec.kind === "bar" && spec.stacked && spec.series && (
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
          <ChartColors
            key={result.id}
            result={result}
            spec={spec}
            disabled={disabled}
            onChange={set}
            preparedSeries={preparedSeries}
            preparing={preparingSeries}
          />
        </div>
      </details>
    </fieldset>
  );
}
export default function ResultView({
  boardId,
  nodeId,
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
  onTableChange,
  visualTable,
  visualTableEnabled,
  onVisualTableChange,
  onInspectSettings,
}: {
  boardId?: string;
  nodeId?: string;
  id: string;
  view: "table" | "chart" | "custom";
  chart?: ChartSpec;
  customChart?: CustomChartSpec;
  visibleColumns?: string[];
  table?: TableSpec;
  reportChartStatus?: boolean;
  presentationBackground?: string;
  onMetadata?: (result: ResultSet) => void;
  onSourceCapability?: (id: string, supported: boolean) => void;
  onTableChange?: (table: TableSpec, grid?: VisualTableSpec) => void;
  onInspectSettings?: (section: "columns" | "data", columnId?: string) => void;
  visualTable?: VisualTableSpec;
  visualTableEnabled?: boolean;
  onVisualTableChange?: (table: VisualTableSpec) => void;
}) {
  const [result, setResult] = useState<ResultSet | null>(null);
  const [rows, setRows] = useState<Cell[][]>([]);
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
  const savedGrid = presentationBackground
    ? visualTableEnabled !== false
      ? visualTable
      : undefined
    : savedBoardSqlTable(
        { visualTable, visualTableEnabled, table, visibleColumns },
        result ?? undefined,
      );
  const canEditGrid = Boolean(onVisualTableChange);
  const gridSpec = useMemo(() => {
    if (view !== "table" || result?.id !== id) return;
    if (presentationBackground && !canEditGrid) return savedGrid;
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
    canEditGrid,
  ]);
  useEffect(() => setShowCustomTable(false), [id, view, boardId, nodeId]);
  useEffect(() => {
    let live = true;
    setFailure(undefined);
    getResultRows(id, 0, 200)
      .then((page) => {
        if (!live) return;
        setRows(page.rows);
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
  }, [id, retry]);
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
    />
  ) : !result || result.id !== id ? (
    <div className="board-loading" role="status">
      Загрузка снимка…
    </div>
  ) : gridSpec ? (
    <BoardVisualTable
      key={`${boardId}:${nodeId}`}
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
        (!presentationBackground || onVisualTableChange) && !savedGrid
          ? reportSourceCapability
          : undefined
      }
    />
  ) : (
    <TableView
      key={id}
      boardGrid={!presentationBackground}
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
