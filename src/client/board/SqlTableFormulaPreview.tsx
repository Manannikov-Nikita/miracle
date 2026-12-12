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
type Preview = {
  draft: Draft;
  count: number;
  values: ReadonlyMap<number, VisualTableScalar>;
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
  const value = preview?.values.has(row)
    ? preview.values.get(row)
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
    active && value === undefined && count !== 0 && !currentFailure;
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
          { table, offset, limit: sampleSize },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const pageValues = result.rows.map(
          (item) => item.values[draft.column.id] ?? null,
        );
        setLast((previous) => {
          const values = new Map(
            previous?.draft === draft ? previous.values : undefined,
          );
          pageValues.forEach((value, index) => {
            values.set(result.offset + index, value);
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
  }, [delay, draft, needsRequest, offset]);

  const display =
    value === undefined
      ? needsRequest
        ? "…"
        : "—"
      : value === ""
        ? '""'
        : formatSqlTableCell(value, column.type);
  const status = error || (count === 0 ? "Нет строк" : undefined);

  return (
    <div className="sql-formula-preview">
      <output
        className={`sql-formula-preview-value${error ? " is-error" : ""}`}
        aria-label="Результат формулы"
        title={status ?? (value === undefined ? undefined : display)}
      >
        {status ?? `= ${display}`}
      </output>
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
