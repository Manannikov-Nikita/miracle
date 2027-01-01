import { useState, type ReactNode } from "react";
import { Function as FormulaIcon, Minus, PencilSimple, Plus, Table } from "@phosphor-icons/react";
import { chartFormula, hasChartAggregation, metricAggregate, metricSource } from "../../shared/chart-aggregates";
import { CHART_METRIC_LIMIT, chartMetricName, isCalendarHeatmap } from "../../shared/chart-appearance";
import { chartExpressionColumn } from "../../shared/chart-expression";
import { isNumericColumn } from "../../shared/column-types";
import type { ChartAggregate, ChartSpec, Column } from "../../shared/types";
import { Select } from "../components/Select";
import ChartFormulaEditor from "./ChartFormulaEditor";
import { chartAggregateOptions, quickAggregate, selectMetricColumn, withChartFormula } from "./chart-metrics";

type Props = {
  spec: ChartSpec;
  columns: Column[];
  disabled: boolean;
  onChange: (patch: Partial<ChartSpec>) => void;
};

function rawValues(spec: ChartSpec) {
  return { analysis: { ...spec.analysis, aggregate: undefined, metricAggregates: undefined } };
}

type MetricProps = Props & { metric: Column; label: string };

export function MetricNameField({ spec, metric, label, disabled, onChange }: Omit<MetricProps, "columns">) {
  const [draft, setDraft] = useState<string>();
  const alias = chartMetricName(spec, metric.id);
  const title = alias ?? metric.name;
  return (
    <div className="chart-metric-title">
      <input type="text" aria-label={"Название в легенде · " + label}
        title={title + " · Переименовать в легенде"} placeholder={metric.name}
        maxLength={200} disabled={disabled} autoComplete="off" data-escape-scope
        value={draft ?? title} onFocus={event => event.currentTarget.select()}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || !["Enter", "Escape"].includes(event.key)) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") event.currentTarget.value = title;
          event.currentTarget.blur();
        }}
        onBlur={event => {
          setDraft(undefined);
          const text = event.currentTarget.value.trim();
          if (disabled || draft === undefined || text === title || (!alias && !text)) return;
          const names = { ...spec.metricNames, [metric.id]: text };
          if (!text || text === metric.name) delete names[metric.id];
          onChange({ metricNames: Object.keys(names).length ? names : undefined });
        }} />
      <PencilSimple size={13} aria-hidden="true" />
    </div>
  );
}

function AggregateSelect({ spec, metric, label, disabled, onChange }: Omit<MetricProps, "columns">) {
  const { id } = metric;
  const numeric = isNumericColumn(metric);
  const method = metricAggregate(spec, id);
  const repeated = metricSource(spec, id) !== id;
  return (
    <Select
      className="chart-metric-aggregate"
      aria-label={"Агрегация · " + label}
      disabled={disabled}
      value={method ?? ""}
      options={[
        ...(!method || (spec.y.length === 1 && numeric && !repeated) ? [{ value: "", label: "Без агрегации" }] : []),
        ...chartAggregateOptions.map(option => ({ ...option, disabled: !numeric && option.value !== "count" })),
      ]}
      onValueChange={value => onChange(value ? {
        analysis: {
          ...spec.analysis,
          metricAggregates: { ...spec.analysis?.metricAggregates, [id]: value as ChartAggregate },
        },
      } : rawValues(spec))}
    />
  );
}

// Both modes edit the same slot. A switch is a draft until the user picks a
// column or applies a valid expression, so cancelling never mutates the chart.
export function MetricSourceField({ spec, metric, columns, options, label, disabled, onChange, children }: MetricProps & {
  options?: { value: string; label: string; group?: string }[];
  children?: ReactNode;
}) {
  const [draft, setDraft] = useState<"column" | "formula">();
  const { id, name } = metric;
  const formula = chartFormula(spec, id);
  const source = metricSource(spec, id);
  const columnMode = draft ? draft === "column" : !formula;
  const method = metricAggregate(spec, id) ?? quickAggregate(metric);
  const editing = draft === "formula";
  return (
    <>
      {(options || (formula && !editing)) && (
        <div className="chart-metric-source">
          {options && <div className="chart-metric-switch" role="group" aria-label={"Источник · " + label}>
            <button type="button" title="Столбец" aria-label={"Столбец · " + label}
              aria-pressed={columnMode} disabled={disabled || !options.length}
              onClick={() => setDraft(formula ? "column" : undefined)}>
              <Table size={16} aria-hidden="true" />
            </button>
            <button type="button" title="Формула" aria-label={"Формула · " + label}
              aria-pressed={!columnMode} disabled={disabled}
              onClick={() => setDraft(formula && columnMode ? undefined : "formula")}>
              <FormulaIcon size={16} aria-hidden="true" />
            </button>
          </div>}
          {columnMode && options && (
            <Select className="chart-metric-column" aria-label={"Столбец метрики · " + label}
              value={formula ? "" : source} placeholder={formula ? "Выберите столбец" : name}
              options={options} disabled={disabled}
              onValueChange={column => onChange(selectMetricColumn(spec, column, id))} />
          )}
          {editing && <span>Формула</span>}
          {!columnMode && !editing && formula && (
            <button className="chart-metric-expression" type="button" disabled={disabled}
              aria-label={"Изменить формулу · " + label} title={formula.expression} onClick={() => setDraft("formula")}>
              {!options && <FormulaIcon size={15} aria-hidden="true" />}
              <code>{formula.expression}</code>
              <PencilSimple size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {editing && (
        <ChartFormulaEditor columns={columns} disabled={disabled} expressionOnly={!!options}
          initial={formula ?? {
            name: name.trim().slice(0, 200) || "Метрика",
            expression: method === "count" ? "count(*)"
              : `${method}(${chartExpressionColumn({ ...metric, id: source }, columns)})`,
          }}
          onCancel={() => setDraft(undefined)}
          onSave={value => {
            onChange(withChartFormula(spec, value, id));
            setDraft(undefined);
          }} />
      )}
      <div className="chart-metric-fields">
        {columnMode && !formula && (
          <AggregateSelect spec={spec} metric={metric} label={label} disabled={disabled} onChange={onChange} />
        )}
        {children}
      </div>
    </>
  );
}

export function AddChartFormula({ spec, columns, disabled, onChange, adding, setAdding }: Props & {
  adding: boolean; setAdding: (adding: boolean) => void;
}) {
  const Icon = adding ? Minus : Plus;
  const single = isCalendarHeatmap(spec);
  const allowRaw = spec.y.length > 1 && hasChartAggregation(spec) && spec.y.every(id =>
    columns.some(c => c.id === id && isNumericColumn(c)),
  );
  return (
    <>
      {(single || spec.y.length < CHART_METRIC_LIMIT) && (
        <button type="button" className="chart-metric-formula-add" disabled={disabled}
          aria-label="Добавить формулу" aria-expanded={adding}
          // Keep the column list mounted through mouseup. Its blur can resize
          // the inspector before WebKit dispatches the click.
          onMouseDown={event => { if (event.button === 0) event.preventDefault(); }}
          onClick={() => setAdding(!adding)}>
          <Icon size={15} aria-hidden="true" />Формула
        </button>
      )}
      {adding && (
        <ChartFormulaEditor columns={columns} disabled={disabled} onCancel={() => setAdding(false)}
          onSave={value => {
            onChange(withChartFormula(spec, value));
            setAdding(false);
          }} />
      )}
      {allowRaw && !adding && (
        <button type="button" className="chart-metric-clear" disabled={disabled} onClick={() => onChange(rawValues(spec))}>
          Убрать агрегацию всех метрик
        </button>
      )}
    </>
  );
}
