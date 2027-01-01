import { useState } from "react";
import { Function as FormulaIcon, PencilSimple, Plus } from "@phosphor-icons/react";
import { chartFormula, hasChartAggregation, metricAggregate, metricSource } from "../../shared/chart-aggregates";
import { CHART_METRIC_LIMIT, isCalendarHeatmap } from "../../shared/chart-appearance";
import { isNumericColumn } from "../../shared/column-types";
import type { ChartAggregate, ChartSpec, Column } from "../../shared/types";
import { Select } from "../components/Select";
import ChartFormulaEditor from "./ChartFormulaEditor";
import { chartAggregateOptions, withChartFormula } from "./chart-metrics";

type Props = {
  spec: ChartSpec;
  columns: Column[];
  disabled: boolean;
  onChange: (patch: Partial<ChartSpec>) => void;
};

function rawValues(spec: ChartSpec) {
  return { analysis: { ...spec.analysis, aggregate: undefined, metricAggregates: undefined } };
}

export function MetricAggregateField({ spec, columns, disabled, onChange, metric }: Props & { metric: Column }) {
  const [editing, setEditing] = useState(false);
  const { id, name } = metric;
  const formula = chartFormula(spec, id);
  if (formula) {
    if (editing) return (
      <ChartFormulaEditor key={id} columns={columns} initial={formula} disabled={disabled}
        onCancel={() => setEditing(false)}
        onSave={value => {
          onChange(withChartFormula(spec, value, id, isCalendarHeatmap(spec)));
          setEditing(false);
        }} />
    );
    return (
      <button className="chart-metric-expression" type="button" disabled={disabled}
        aria-label={"Изменить формулу · " + name} title={formula.expression} onClick={() => setEditing(true)}>
        <FormulaIcon size={15} aria-hidden="true" />
        <code>{formula.expression}</code>
        <PencilSimple size={14} aria-hidden="true" />
      </button>
    );
  }
  const numeric = isNumericColumn(metric);
  const method = metricAggregate(spec, id);
  const repeated = metricSource(spec, id) !== id;
  return (
    <Select
      className="chart-metric-aggregate"
      aria-label={"Агрегация · " + name + (repeated ? " · " + (spec.y.indexOf(id) + 1) : "")}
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

export function AddChartFormula({ spec, columns, disabled, onChange }: Props) {
  const [adding, setAdding] = useState(false);
  const single = isCalendarHeatmap(spec);
  const allowRaw = spec.y.length > 1 && hasChartAggregation(spec) && spec.y.every(id =>
    columns.some(c => c.id === id && isNumericColumn(c)),
  );
  if (adding) return (
    <ChartFormulaEditor columns={columns} disabled={disabled} onCancel={() => setAdding(false)}
      onSave={value => {
        onChange(withChartFormula(spec, value, "calc:" + crypto.randomUUID(), single));
        setAdding(false);
      }} />
  );
  return (
    <>
      {(single || spec.y.length < CHART_METRIC_LIMIT) && (
        <button type="button" className="chart-metric-formula-add" disabled={disabled}
          aria-label="Добавить формулу"
          // Keep the column list mounted through mouseup. Its blur can resize
          // the inspector before WebKit dispatches the click.
          onMouseDown={event => { if (event.button === 0) event.preventDefault(); }}
          onClick={() => setAdding(true)}>
          <Plus size={15} aria-hidden="true" />Формула
        </button>
      )}
      {allowRaw && (
        <button type="button" className="chart-metric-clear" disabled={disabled} onClick={() => onChange(rawValues(spec))}>
          Убрать агрегацию всех метрик
        </button>
      )}
    </>
  );
}
