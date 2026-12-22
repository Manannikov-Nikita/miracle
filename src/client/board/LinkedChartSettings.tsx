import { useState, type MouseEventHandler, type PointerEventHandler } from "react";
import { linkedChartTrigger, type StartLinkedChart } from "./board-actions";
import * as Tooltip from "@radix-ui/react-tooltip";
import {
  ArrowSquareOut,
  ArrowUUpLeft,
  ChartBar,
  LinkBreak,
  Plus,
  Table,
} from "@phosphor-icons/react";
import type {
  BoardNode,
  ChartSpec,
  Column,
  ResultSet,
} from "../../shared/types";
import { detachChart, isChartSource } from "../../shared/linked-charts";
import { gridForBoardView } from "./board-result-view";
import { visualTableResultColumns } from "./board-sql-table";
import { chartBindingError } from "./chartTableModel";
import { getResultRows } from "../api";
import { Select } from "../components/Select";
import InspectorSection from "./InspectorSection";

export function AnalysisSettings({
  spec,
  columns,
  disabled,
  onChange,
  message,
}: {
  spec: ChartSpec;
  columns: Column[];
  disabled?: boolean;
  onChange: (chart: ChartSpec) => void;
  message?: string;
}) {
  const analysis = spec.analysis ?? {};
  const { filter, aggregate, month } = analysis;
  const change = (patch: ChartSpec["analysis"]) =>
    onChange({ ...spec, analysis: { ...analysis, ...patch } });
  const labels = {
    avg: "Среднее",
    sum: "Сумма",
    median: "Медиана",
    min: "Минимум",
    max: "Максимум",
  };
  const group = spec.kind !== "histogram";
  return (
    <>
      {message && (
        <p className="chart-binding-error" role="alert">
          {message}
        </p>
      )}
      <InspectorSection
        name="Отбор и группировка"
        value={
          [
            group &&
              (spec.countRows ? "Количество" : aggregate && labels[aggregate]),
            filter && "Фильтр",
          ]
            .filter(Boolean)
            .join(" · ") || "Все строки"
        }
      >
        {group && !spec.countRows && (
          <label>
            По оси X и серии
            <Select
              aria-label="Агрегация по оси X и серии"
              disabled={disabled}
              value={aggregate ?? ""}
              options={[
                { value: "", label: "Без агрегации" },
                ...Object.entries(labels).map(([value, label]) => ({
                  value,
                  label,
                })),
              ]}
              onValueChange={(value) =>
                change({ aggregate: (value || undefined) as typeof aggregate })
              }
            />
          </label>
        )}
        {group && spec.kind !== "scatter" && (
          <label className="linked-chart-month">
            <input
              type="checkbox"
              disabled={disabled}
              checked={!!month}
              onChange={(e) => change({ month: e.target.checked || undefined })}
            />{" "}
            По месяцам
          </label>
        )}
        <label>
          Фильтр графика
          <Select
            aria-label="Фильтр графика"
            disabled={disabled}
            value={filter?.column ?? ""}
            options={[
              { value: "", label: "Все строки таблицы" },
              ...columns.map(({ id, name }) => ({ value: id, label: name })),
            ]}
            onValueChange={(column) =>
              change({ filter: column ? { column, value: "" } : undefined })
            }
          />
        </label>
        {filter && (
          <label>
            Равно
            <input
              disabled={disabled}
              maxLength={4096}
              placeholder="Пустое значение"
              value={filter.value}
              onChange={(e) =>
                change({ filter: { ...filter, value: e.target.value } })
              }
            />
          </label>
        )}
      </InspectorSection>
    </>
  );
}

function LinkAction({
  label,
  icon: Icon,
  className,
  disabled,
  onClick,
  onPointerDown,
}: {
  label: string;
  icon: typeof Plus;
  className?: string;
  disabled?: boolean;
  onClick: MouseEventHandler<HTMLButtonElement>;
  onPointerDown?: PointerEventHandler<HTMLButtonElement>;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        type="button"
        className={className}
        aria-label={label}
        disabled={disabled}
        onPointerDown={onPointerDown}
        onClick={onClick}
      >
        <Icon size={16} aria-hidden="true" />
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          className="menu-surface linked-chart-hint"
          sideOffset={5}
          collisionPadding={8}
          onEscapeKeyDown={(event) => event.stopPropagation()}
        >
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export default function LinkedChartSettings({
  node,
  nodes,
  create,
  start,
  go,
  change,
  editable,
  ready,
}: {
  node: BoardNode;
  nodes: BoardNode[];
  create: (id: string) => void;
  start?: StartLinkedChart;
  go: (id: string) => void;
  change: (node: BoardNode) => void;
  editable: boolean;
  ready: boolean;
}) {
  const [warning, setWarning] = useState("");
  const [checking, setChecking] = useState(false);
  const owners = nodes.filter(isChartSource);
  const source = owners.find((n) => n.id === node.data.linkedTableId);
  const dependents: BoardNode[] = [];
  const counts = new Map<string, number>();
  for (const n of nodes) {
    const owner = n.data.linkedTableId;
    if (!owner) continue;
    if (owner === node.id) dependents.push(n);
    if (source) counts.set(owner, (counts.get(owner) ?? 0) + 1);
  }
  const name = (n: BoardNode) => n.data.title || "Таблица";
  const rebind = async (id: string) => {
    const owner = owners.find((n) => n.id === id);
    if (!owner || checking) return;
    setChecking(true);
    setWarning("");
    try {
      const result: ResultSet | undefined = owner.data.resultSetId
        ? (await getResultRows(owner.data.resultSetId, 0, 0)).result
        : undefined;
      const grid = gridForBoardView(owner, result);
      const columns = grid
        ? visualTableResultColumns(grid, result?.columns)
        : (result?.columns ?? []);
      const chart = node.data.chart;
      const filter = chart?.analysis?.filter;
      const error =
        chartBindingError(columns, chart) ??
        (filter && !columns.some((c) => c.id === filter.column)
          ? "В новой таблице нет поля фильтра."
          : undefined);
      if (error && !owner.data.table?.pivot && !owner.data.table?.reshape) {
        setWarning(error);
        return;
      }
      change({ ...node, data: { ...node.data, linkedTableId: id } });
    } catch (error) {
      setWarning((error as Error).message);
    } finally {
      setChecking(false);
    }
  };
  const createLabel = "Создать связанный график";
  if (!source && !dependents.length) {
    return editable ? (
      <button
        type="button"
        className="linked-chart-create"
        disabled={!ready}
        {...linkedChartTrigger(node.id, create, start)}
      >
        <Plus size={15} aria-hidden="true" />
        {createLabel}
      </button>
    ) : null;
  }
  return (
    <div className="linked-chart-settings">
      <Tooltip.Provider delayDuration={200}>
        <div className="linked-chart-row">
          {source ? (
            <>
              <Select
                aria-label="Источник графика"
                className="linked-chart-source"
                value={source.id}
                disabled={checking || !editable}
                onValueChange={(id) => void rebind(id)}
                options={owners.map((n) => ({
                  value: n.id,
                  label: name(n),
                  content: (
                    <span className="linked-chart-option" title={name(n)}>
                      <Table size={15} aria-hidden="true" />
                      <span>{name(n)}</span>
                      <span
                        className="linked-chart-count"
                        title={`Связанных графиков: ${counts.get(n.id) ?? 0}`}
                      >
                        <ChartBar size={13} aria-hidden="true" />
                        {counts.get(n.id) ?? 0}
                      </span>
                    </span>
                  ),
                }))}
              />
              <LinkAction
                label={`${source.data.sourceOnly ? "Вернуть на доску" : "Перейти к таблице"} «${name(source)}»`}
                icon={source.data.sourceOnly ? ArrowUUpLeft : ArrowSquareOut}
                disabled={source.data.sourceOnly && !editable}
                onClick={() => go(source.id)}
              />
            </>
          ) : (
            <InspectorSection
              name="Связанные графики"
              value={String(dependents.length)}
            >
              {dependents.map((n) => (
                <button key={n.id} type="button" onClick={() => go(n.id)}>
                  <ArrowSquareOut size={14} aria-hidden="true" />
                  <span>{n.data.title || "График"}</span>
                </button>
              ))}
            </InspectorSection>
          )}
          {editable && (
            <LinkAction
              label={createLabel}
              className="linked-chart-create"
              icon={Plus}
              disabled={!ready || checking}
              {...linkedChartTrigger(node.id, create, start)}
            />
          )}
          {source && editable && (
            <LinkAction
              label="Сделать независимым"
              icon={LinkBreak}
              disabled={checking}
              onClick={() => change(detachChart(node))}
            />
          )}
        </div>
      </Tooltip.Provider>
      {warning && (
        <p className="chart-binding-error" role="alert">
          {warning}
        </p>
      )}
    </div>
  );
}
