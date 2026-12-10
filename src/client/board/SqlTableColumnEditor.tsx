import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { OnMount } from "@monaco-editor/react";
import { DeferredEditor as Editor } from "../components/DeferredEditor";
import { Trash, X } from "@phosphor-icons/react";
import type { TableSpec } from "../../shared/tableTypes";
import {
  renameVisualTableColumn,
  visualTableErrorMessage,
  visualTableSpecSchema,
  VISUAL_TABLE_LIMITS,
  type VisualTableColumn,
  type VisualTableSpec,
} from "../../shared/visual-table";
import {
  parseVisualTableFormula,
  renameVisualFormulaReferences,
  visualFormulaDependencies,
  visualTableAggregateFunctions,
  visualTableScalarFunctions,
} from "../../shared/visual-table-formula";
import { evaluateVisualTable } from "../api";
import "./sql-table-column-editor.css";

export type SqlTableColumnDraft = {
  name: string;
  formula: string;
  type: VisualTableColumn["type"];
  summary: NonNullable<VisualTableColumn["summary"]>;
};

type Props = {
  spec: VisualTableSpec;
  layout?: TableSpec;
  columnId?: string;
  sourceColumn?: VisualTableColumn;
  anchored?: boolean;
  expressionOnly?: boolean;
  draft?: SqlTableColumnDraft;
  onDraftChange?: (draft: SqlTableColumnDraft) => void;
  onSave: (column: VisualTableColumn) => void;
  onClose: () => void;
  onRemove?: (columnId: string) => boolean | void;
};
const columnNameLimit = 200;
const summaries = {
  none: "Без итога",
  sum: "Сумма",
  avg: "Среднее",
  min: "Минимум",
  max: "Максимум",
  count: "Количество",
};
function nextColumnName(spec: VisualTableSpec) {
  let index = spec.columns.length + 1;
  while (spec.columns.some((column) => column.name === `Столбец ${index}`))
    index++;
  return `Столбец ${index}`;
}

function columnReference(name: string) {
  return `"${name.replaceAll('"', '""')}"`;
}

function derivedColumnName(spec: VisualTableSpec, sourceName: string) {
  const names = new Set(
    spec.columns.map((column) => column.name.toLocaleLowerCase()),
  );
  const makeName = (suffix: string) =>
    `${sourceName
      .slice(0, columnNameLimit - suffix.length)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd()}${suffix}`;
  let name = makeName(" (формула)");
  for (let index = 2; names.has(name.toLocaleLowerCase()); index++)
    name = makeName(` (формула ${index})`);
  return name;
}

/** Drafts remain local until the complete candidate passes the existing DuckDB evaluator. */
export default function SqlTableColumnEditor({
  spec,
  layout,
  columnId,
  sourceColumn,
  anchored = false,
  expressionOnly = false,
  draft,
  onDraftChange,
  onSave,
  onClose,
  onRemove,
}: Props) {
  const initial = useRef(spec.columns.find((column) => column.id === columnId));
  const [id] = useState(() => columnId ?? crypto.randomUUID());
  const [name, setName] = useState(
    () =>
      draft?.name ??
      initial.current?.name ??
      (sourceColumn
        ? derivedColumnName(spec, sourceColumn.name)
        : nextColumnName(spec)),
  );
  const [formula, setFormula] = useState(
    () =>
      draft?.formula ??
      initial.current?.formula ??
      (sourceColumn ? columnReference(sourceColumn.name) : ""),
  );
  const [type, setType] = useState<VisualTableColumn["type"]>(
    draft?.type ?? initial.current?.type ?? sourceColumn?.type ?? "number",
  );
  const [summary, setSummary] = useState<
    NonNullable<VisualTableColumn["summary"]>
  >(draft?.summary ?? initial.current?.summary ?? "none");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  const closed = useRef(false);
  const editor = useRef<Parameters<OnMount>[0] | null>(null);
  const source = Boolean(initial.current?.sourceColumnId);
  const currentColumn = spec.columns.find((c) => c.id === id);
  const effectiveName =
    expressionOnly && currentColumn ? currentColumn.name : name.trim();
  const normalizedName = effectiveName.toLocaleLowerCase();
  const pivot = layout?.pivot,
    reshape = layout?.reshape;
  const needsNumber = pivot?.value === id && pivot.aggregate !== "count";
  let draftHint: string | undefined;
  if (!normalizedName) draftHint = "Введите название столбца.";
  else if (
    spec.columns.some(
      (c) => c.id !== id && c.name.toLocaleLowerCase() === normalizedName,
    )
  )
    draftHint = "Столбец с таким названием уже есть.";
  else if (!columnId && !formula.trim())
    draftHint = "Введите SQL-выражение для нового столбца.";
  else if (formula.trim().length > VISUAL_TABLE_LIMITS.formulaLength)
    draftHint = "Сократите формулу до 2 000 символов.";
  const removeHint = useMemo(() => {
    if (!columnId || source || spec.columns.length <= 1) return;
    const required = pivot
      ? [pivot.row, pivot.column, pivot.value]
      : reshape?.kind === "melt"
        ? reshape.columns
        : reshape
          ? [...reshape.rows, reshape.column, reshape.value]
          : [];
    if (
      required.includes(id) ||
      ((pivot || reshape) && layout?.sort?.column === id)
    )
      return "Столбец используется в преобразовании таблицы. Измените его настройки перед удалением.";
    try {
      const dependents = spec.columns.filter((item) =>
        item.id !== id && item.formula?.trim()
          ? visualFormulaDependencies(
              parseVisualTableFormula(item.formula, spec.columns),
            ).includes(id)
          : false,
      );
      if (dependents.length)
        return `Перед удалением измените формулы в столбцах ${dependents.map((item) => `«${item.name}»`).join(", ")}.`;
    } catch (failure) {
      return visualTableErrorMessage(failure);
    }
  }, [
    columnId,
    id,
    source,
    spec.columns,
    pivot,
    reshape,
    layout?.sort?.column,
  ]);
  const closeButton = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const draftChange = useRef(onDraftChange);
  draftChange.current = onDraftChange;
  const draftKey = JSON.stringify([name, formula, type, summary]);
  const previousDraft = useRef(draftKey);
  useEffect(() => {
    if (previousDraft.current === draftKey || closed.current) return;
    previousDraft.current = draftKey;
    draftChange.current?.({ name, formula, type, summary });
  }, [draftKey, name, formula, type, summary]);
  useLayoutEffect(() => {
    const target = anchored ? closeButton.current : nameInput.current;
    target?.focus({ preventScroll: true });
  }, [anchored]);
  const latestSpec = useRef(spec);
  latestSpec.current = spec;

  useEffect(() => {
    // A concurrent document edit invalidates a pending validation, never the user's draft.
    request.current?.abort();
    request.current = undefined;
    setSaving(false);
  }, [spec]);
  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );

  const invalidate = () => {
    request.current?.abort();
    request.current = undefined;
    setSaving(false);
    setError(undefined);
  };
  const close = () => {
    closed.current = true;
    request.current?.abort();
    onClose();
  };
  const save = async () => {
    if (saving || closed.current || draftHint) return;
    try {
      const current = latestSpec.current;
      const existing = current.columns.find((column) => column.id === id);
      if (columnId && !existing)
        throw new Error(
          "Этот столбец уже удалён. Закройте редактор и откройте таблицу заново.",
        );
      const renamed = existing
        ? renameVisualTableColumn(current, id, effectiveName)
        : current;
      const nextFormula = source
        ? renamed.columns.find((item) => item.id === id)?.formula
        : existing
          ? renameVisualFormulaReferences(
              formula.trim(),
              current.columns,
              id,
              effectiveName,
            ) || undefined
          : formula.trim() || undefined;
      const column: VisualTableColumn = {
        ...existing,
        id,
        name: effectiveName,
        type: source ? existing!.type : type,
        formula: nextFormula,
        summary:
          expressionOnly && existing
            ? type !== "number" &&
              ["sum", "avg"].includes(existing.summary ?? "")
              ? undefined
              : existing.summary
            : summary,
      };
      const candidate = visualTableSpecSchema.parse({
        ...renamed,
        columns: existing
          ? renamed.columns.map((item) => (item.id === id ? column : item))
          : [...renamed.columns, column],
      });
      for (const item of candidate.columns) {
        if (item.formula?.trim())
          parseVisualTableFormula(item.formula, candidate.columns);
      }
      const controller = new AbortController();
      request.current?.abort();
      request.current = controller;
      setSaving(true);
      setError(undefined);
      try {
        await evaluateVisualTable(
          {
            table: candidate,
            offset: 0,
            limit: 1,
          },
          controller.signal,
        );
        if (
          controller.signal.aborted ||
          closed.current ||
          request.current !== controller
        )
          return;
        onSave(candidate.columns.find((item) => item.id === id)!);
      } catch (failure) {
        if (
          !controller.signal.aborted &&
          !closed.current &&
          request.current === controller
        )
          setError(visualTableErrorMessage(failure));
      } finally {
        if (request.current === controller) {
          request.current = undefined;
          setSaving(false);
        }
      }
    } catch (failure) {
      if (
        !closed.current &&
        !(failure instanceof DOMException && failure.name === "AbortError")
      )
        setError(visualTableErrorMessage(failure));
    }
  };
  const saveRef = useRef(save);
  saveRef.current = save;
  const remove = () => {
    if (!onRemove || closed.current || removeHint) return;
    invalidate();
    try {
      const current = latestSpec.current;
      const column = current.columns.find((item) => item.id === id);
      if (!column) throw new Error("Этот столбец уже удалён.");
      if (column.sourceColumnId || current.columns.length <= 1)
        throw new Error("Этот столбец нельзя удалить.");
      closed.current = true;
      if (onRemove(id) === false) closed.current = false;
    } catch (failure) {
      closed.current = false;
      setError(visualTableErrorMessage(failure));
    }
  };
  const insertColumn = (column: VisualTableColumn) => {
    const text = columnReference(column.name);
    invalidate();
    const selection = editor.current?.getSelection();
    if (editor.current && selection) {
      editor.current.executeEdits("column-reference", [
        { range: selection, text, forceMoveMarkers: true },
      ]);
      editor.current.focus();
    } else setFormula((value) => value + text);
  };
  const applyFunction = (name: string) => {
    invalidate();
    const instance = editor.current;
    const model = instance?.getModel();
    const selection = instance?.getSelection();
    const range =
      selection && !selection.isEmpty()
        ? selection
        : model?.getFullModelRange();
    if (!instance || !model || !range) {
      setFormula((value) => `${name}(${value.trim().replace(/^=/, "")})`);
      return;
    }
    let argument = model.getValueInRange(range);
    if (model.getOffsetAt(range.getStartPosition()) === 0)
      argument = argument.trimStart().replace(/^=/, "");
    const text = `${name}(${argument})`;
    const cursor =
      model.getOffsetAt(range.getStartPosition()) + text.length - 1;
    instance.pushUndoStop();
    instance.executeEdits("apply-table-function", [{ range, text }]);
    instance.pushUndoStop();
    instance.setPosition(model.getPositionAt(cursor));
    instance.focus();
  };
  const diagnostic = error && (
    <div className="sql-column-error" role="alert">
      {error}
    </div>
  );
  return (
    <aside
      className="sql-column-editor nodrag nopan nowheel nokey"
      role={anchored ? "dialog" : "complementary"}
      aria-label={
        anchored && (columnId || sourceColumn)
          ? "Редактор формулы"
          : "Редактор столбца"
      }
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          close();
        }
      }}
    >
      <header className="sql-column-heading">
        <div>
          {!!sourceColumn && <span>Столбец «{sourceColumn.name}»</span>}
          {!anchored && <span>Столбец</span>}
          <h2>{columnId ? (currentColumn?.name ?? name) : "Новый столбец"}</h2>
        </div>
        <button
          ref={closeButton}
          type="button"
          aria-label="Закрыть редактор столбца"
          title="Закрыть редактор столбца"
          onClick={close}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        onKeyDown={(event) => {
          if (
            (event.metaKey || event.ctrlKey) &&
            event.key === "Enter" &&
            event.nativeEvent.isComposing
          )
            return;
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            void save();
          }
        }}
      >
        <div className="sql-column-body">
          <div className="sql-column-fields">
            {!expressionOnly && (
              <label>
                <span>Название</span>
                <input
                  ref={nameInput}
                  aria-label="Название столбца"
                  value={name}
                  maxLength={columnNameLimit}
                  onChange={(event) => {
                    invalidate();
                    setName(event.target.value);
                  }}
                />
              </label>
            )}
            <label>
              <span>Тип значений</span>
              <select
                aria-label="Тип столбца"
                value={type}
                disabled={source || needsNumber}
                onChange={(event) => {
                  invalidate();
                  const value = event.target.value as VisualTableColumn["type"];
                  setType(value);
                  if (value !== "number" && ["sum", "avg"].includes(summary))
                    setSummary("none");
                }}
              >
                <option value="number">Число</option>
                <option value="text">Текст</option>
                <option value="boolean">Да / нет</option>
              </select>
            </label>
            {!expressionOnly && (
              <label>
                <span>Итог внизу таблицы</span>
                <select
                  aria-label="Итог столбца"
                  value={summary}
                  onChange={(event) => {
                    invalidate();
                    setSummary(event.target.value as typeof summary);
                  }}
                >
                  {Object.entries(summaries)
                    .filter(
                      ([value]) =>
                        type === "number" || !["sum", "avg"].includes(value),
                    )
                    .map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                </select>
              </label>
            )}
          </div>
          <div className="sql-column-expression-label">
            <span>SQL-выражение</span>
            {source ? (
              <span>Из запроса SQL</span>
            ) : (
              <select
                className="sql-column-function-select"
                aria-label="Выбрать функцию"
                title="Применить функцию к выделению или ко всему выражению"
                value=""
                onChange={(event) => applyFunction(event.target.value)}
              >
                <option value="" disabled>
                  Функция…
                </option>
                {(
                  [
                    ["Для строки", visualTableScalarFunctions],
                    ["Для всех строк", visualTableAggregateFunctions],
                  ] as const
                ).map(([label, functions]) => (
                  <optgroup key={label} label={label}>
                    {Array.from(functions, (fn) => (
                      <option key={fn} value={fn.toUpperCase()}>
                        {fn.toUpperCase()}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            )}
          </div>
          <div className="sql-column-expression">
            <Editor
              language="sql"
              theme="miracle-dark"
              value={formula}
              onChange={(value) => {
                if (!source) {
                  invalidate();
                  setFormula(value ?? "");
                }
              }}
              onMount={(instance, monaco) => {
                editor.current = instance;
                const applyAction = instance.addAction({
                  id: "miracle.applyTableColumn",
                  label: "Применить изменения столбца",
                  keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
                  run: () => {
                    void saveRef.current();
                  },
                });
                instance.onDidDispose(() => applyAction.dispose());
                if (!columnId || expressionOnly) instance.focus();
              }}
              loading={
                <div className="sql-column-loading">Загрузка редактора…</div>
              }
              options={{
                ariaLabel: "SQL-выражение столбца",
                readOnly: source,
                fontSize: 14,
                fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                lineHeight: 24,
                minimap: { enabled: false },
                automaticLayout: true,
                scrollBeyondLastLine: false,
                wordWrap: "on",
                padding: { top: 16, bottom: 16 },
                tabSize: 2,
                stickyScroll: { enabled: false },
              }}
            />
          </div>
          {!source && (
            <div className="sql-column-references">
              <span>Вставить столбец</span>
              <div>
                {spec.columns
                  .filter((column) => column.id !== id)
                  .map((column) => (
                    <button
                      type="button"
                      key={column.id}
                      onClick={() => insertColumn(column)}
                    >
                      {column.name}
                    </button>
                  ))}
              </div>
            </div>
          )}
          {!anchored && (
            <p className="sql-column-hint">
              {source
                ? "Значения можно изменить в ячейках таблицы. Для формулы добавьте вычисляемый столбец."
                : 'Например: "Количество" * "Цена". Доступны арифметика, сравнения, IF, COALESCE, SUM и AVG.'}
              {!source && (
                <span>
                  {formula.length.toLocaleString("ru-RU")} /{" "}
                  {VISUAL_TABLE_LIMITS.formulaLength.toLocaleString("ru-RU")}
                </span>
              )}
            </p>
          )}
          {draftHint && <p className="sql-column-hint">{draftHint}</p>}
          {removeHint && onRemove && (
            <p className="sql-column-hint">{removeHint}</p>
          )}
          {!anchored && diagnostic}
        </div>
        {anchored && diagnostic}
        <div className="sql-column-actions">
          {columnId && !source && spec.columns.length > 1 && onRemove && (
            <button
              type="button"
              className="sql-column-remove"
              disabled={Boolean(removeHint)}
              title={removeHint}
              onClick={remove}
            >
              <Trash size={15} />
              Удалить столбец
            </button>
          )}
          <button type="button" onClick={close}>
            Отмена
          </button>
          <button
            type="submit"
            className="primary"
            disabled={saving || Boolean(draftHint)}
          >
            {saving ? "Проверка…" : columnId ? "Сохранить" : "Добавить столбец"}
          </button>
        </div>
      </form>
    </aside>
  );
}
