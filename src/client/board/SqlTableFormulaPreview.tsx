import { CaretLeft, CaretRight } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  VISUAL_TABLE_LIMITS,
  visualTableErrorMessage,
  type VisualTableColumn,
  type VisualTableResult,
  type VisualTableScalar,
  type VisualTableSpec,
} from "../../shared/visual-table";
import { normalizeVisualFormulaQuotes } from "../../shared/visual-table-formula";
import { evaluateVisualTable } from "../api";
import { prepareSqlTableColumnCandidate } from "./sql-table-column-candidate";
import { formatSqlTableCell } from "./sql-table-model";
import "./sql-table-formula-preview.css";

type Props = {
  spec: VisualTableSpec;
  column: VisualTableColumn;
  blocked?: boolean;
  suggestionsOpen?: boolean;
  initialRow?: number;
  page?: VisualTableResult;
};
type Draft = Pick<Props, "spec" | "column">;
type Sample = {
  id: string;
  value: VisualTableScalar;
  formulaValue?: VisualTableScalar;
};
type Preview = {
  draft: Draft;
  count: number;
  values: ReadonlyMap<number, Sample>;
};
const sampleSize = 20;
const debounceMs = 250;

export default function SqlTableFormulaPreview({
  spec,
  column,
  blocked,
  suggestionsOpen,
  initialRow = 0,
  page,
}: Props) {
  const draft = useMemo(() => ({ spec, column }), [spec, column]);
  const [selectedRow, setSelectedRow] = useState(() =>
    Number.isSafeInteger(initialRow)
      ? Math.min(
          Math.max(0, initialRow),
          VISUAL_TABLE_LIMITS.sourceRows + VISUAL_TABLE_LIMITS.manualRows,
        )
      : 0,
  );
  const [last, setLast] = useState<Preview>();
  const [failure, setFailure] = useState<{
    draft: Draft;
    offset: number;
    message: string;
    phase: "prepare" | "evaluate";
  }>();
  const prepared = useRef<{ draft: Draft; table: VisualTableSpec }>(undefined);
  const formula = column.formula?.trim();
  const active = Boolean(formula && !blocked);
  const existing = spec.columns.find((item) => item.id === column.id);
  const savedFormula = existing?.formula?.trim();
  const overrides = useMemo(() => {
    const values = new Map<string, VisualTableScalar>();
    for (const edit of spec.edits)
      if (edit.columnId === column.id) values.set(edit.rowId, edit.value);
    return values;
  }, [spec.edits, column.id]);
  const reusablePage =
    active &&
    existing?.name === column.name &&
    existing.type === column.type &&
    (savedFormula === formula ||
      normalizeVisualFormulaQuotes(savedFormula ?? "") === formula)
      ? page
      : undefined;
  const preview = active && last?.draft === draft ? last : undefined;
  const count = preview?.count ?? reusablePage?.totalRowCount;
  const row = Math.max(0, Math.min(selectedRow, (count ?? Infinity) - 1));
  const offset = Math.floor(row / sampleSize) * sampleSize;
  const pageRow = reusablePage?.rows[row - reusablePage.offset];
  // Keep the grid's filters, sort and manual edits intact. The server projects
  // the pre-override expression alongside the final row, under the same ID.
  const sample = preview?.values.get(row);
  const rowId = sample?.id ?? pageRow?.id;
  const manualValue = rowId === undefined ? undefined : overrides.get(rowId);
  const overridden = manualValue !== undefined;
  const value = overridden
    ? sample?.formulaValue
    : sample
      ? sample.value
      : pageRow?.values[column.id];
  const currentFailure =
    active && failure?.draft === draft && failure.offset === offset
      ? failure
      : undefined;
  const error =
    suggestionsOpen && currentFailure?.phase === "prepare"
      ? undefined
      : currentFailure?.message;
  const needsRequest =
    active && !sample && value === undefined && count !== 0 && !currentFailure;
  const delay = count === undefined ? debounceMs : 0;

  useEffect(() => {
    if (!needsRequest) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      let phase: "prepare" | "evaluate" = "prepare";
      try {
        const table =
          prepared.current?.draft === draft
            ? prepared.current.table
            : prepareSqlTableColumnCandidate(draft.spec, draft.column);
        prepared.current = { draft, table };
        phase = "evaluate";
        const result = await evaluateVisualTable(
          {
            table,
            offset,
            limit: sampleSize,
            ...(overrides.size > 0 && { previewColumnId: draft.column.id }),
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setLast((previous) => {
          const values = new Map(
            previous?.draft === draft ? previous.values : undefined,
          );
          result.rows.forEach((item, index) => {
            values.set(result.offset + index, {
              id: item.id,
              value: item.values[draft.column.id] ?? null,
              formulaValue: item.formulaValue,
            });
          });
          return { draft, count: result.totalRowCount, values };
        });
      } catch (reason) {
        if (!controller.signal.aborted)
          setFailure({
            draft,
            offset,
            message: visualTableErrorMessage(reason),
            phase,
          });
      }
    }, delay);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [delay, draft, needsRequest, offset, overrides.size]);

  const format = (input: VisualTableScalar) =>
    input === "" ? '""' : formatSqlTableCell(input, column.type);
  const display =
    value === undefined ? (needsRequest ? "…" : "—") : format(value);
  const status =
    error ||
    (count === 0
      ? "Нет строк"
      : overridden && sample && value === undefined
        ? "Результат формулы недоступен"
        : undefined);
  const manualDisplay = overridden
    ? `Вручную · ${manualValue === null ? "пусто" : format(manualValue)}`
    : undefined;
  const keepEdits = active && !savedFormula && overrides.size > 0;

  return (
    <div className="sql-formula-preview">
      <div className="sql-formula-preview-values">
        <output
          className={`sql-formula-preview-value${error ? " is-error" : ""}`}
          aria-label="Результат формулы"
          title={status ?? (value === undefined ? undefined : display)}
        >
          {status ?? (overridden ? `По формуле · ${display}` : `= ${display}`)}
        </output>
        {manualDisplay && (
          <span className="sql-formula-manual-value" title={manualDisplay}>
            {manualDisplay}
          </span>
        )}
        {keepEdits && (
          <span className="sql-formula-manual-count">
            Ручные правки сохранятся ({overrides.size.toLocaleString("ru-RU")})
          </span>
        )}
      </div>
      {count !== undefined && count > 0 && (
        <div className="sql-formula-preview-navigation">
          <span className="sql-formula-preview-position" aria-live="polite">
            {(row + 1).toLocaleString("ru-RU")} из{" "}
            {count.toLocaleString("ru-RU")}
          </span>
          <button
            type="button"
            aria-label="Предыдущая строка"
            disabled={row === 0}
            onClick={() => setSelectedRow(row - 1)}
          >
            <CaretLeft size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Следующая строка"
            disabled={row + 1 >= count}
            onClick={() => setSelectedRow(row + 1)}
          >
            <CaretRight size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
