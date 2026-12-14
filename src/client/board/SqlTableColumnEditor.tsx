import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { OnMount } from "@monaco-editor/react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { DeferredEditor as Editor } from "../components/DeferredEditor";
import { Select } from "../components/Select";
import {
  CaretDown,
  Function as FunctionIcon,
  SlidersHorizontal,
  Trash,
  X,
} from "@phosphor-icons/react";
import { columnTypes, nextColumnName } from "./sql-column-types";
import type { TableSpec } from "../../shared/tableTypes";
import {
  visualTableErrorMessage,
  VISUAL_TABLE_LIMITS,
  type VisualTableColumn,
  type VisualTableResult,
  type VisualTableSpec,
} from "../../shared/visual-table";
import {
  formatVisualFormulaColumnReference,
  normalizeVisualFormulaQuotes,
  parseVisualTableFormula,
  visualFormulaColumnReferences,
  visualFormulaDependencies,
  visualTableAggregateFunctions,
  visualTableScalarFunctions,
} from "../../shared/visual-table-formula";
import { evaluateVisualTable } from "../api";
import { prepareSqlTableColumnCandidate } from "./sql-table-column-candidate";
import SqlTableFormulaPreview from "./SqlTableFormulaPreview";
import SqlTableFormulaSuggestions from "./SqlTableFormulaSuggestions";
import {
  expressionType,
  formulaCallEdit,
  getSqlFormulaSuggestionEdit,
  getSqlFormulaSuggestions,
  wouldNestAggregate,
} from "./sql-formula-suggestions";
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
  initialPreviewRow?: number;
  previewPage?: VisualTableResult;
  onDraftChange?: (draft: SqlTableColumnDraft) => void;
  onReferencedColumnsChange?: (ids: string[]) => void;
  onSave: (column: VisualTableColumn) => void;
  onClose: () => void;
  onRemove?: (columnId: string) => boolean | void;
};
const columnNameLimit = 200;
const typeOptions = (Object.keys(columnTypes) as VisualTableColumn["type"][]).map(
  (value) => ({ value, label: columnTypes[value].label }),
);
const summaries = {
  none: "Без итога",
  sum: "Сумма",
  avg: "Среднее",
  min: "Минимум",
  max: "Максимум",
  count: "Количество",
};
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

function FormulaActionMenu({
  label,
  title,
  trigger,
  iconOnly = false,
  onOpen,
  groups,
}: {
  label: string;
  title: string;
  trigger: ReactNode;
  iconOnly?: boolean;
  onOpen?: () => void;
  groups: {
    label?: string;
    actions: {
      id: string;
      label: string;
      disabled?: boolean;
      apply: () => boolean;
    }[];
  }[];
}) {
  const actionFocusedEditor = useRef(false);
  return (
    <DropdownMenu.Root
      modal={false}
      onOpenChange={(open) => open && onOpen?.()}
    >
      <DropdownMenu.Trigger
        aria-label={label}
        title={title}
        className={`select-trigger sql-column-action-trigger${iconOnly ? " sql-column-function-trigger" : ""}`}
      >
        {trigger}
        {!iconOnly && (
          <CaretDown className="select-chevron" size={13} aria-hidden="true" />
        )}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="menu-surface sql-column-action-menu nodrag nopan nowheel nokey"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          hideWhenDetached
          onKeyDown={(event) => event.stopPropagation()}
          onKeyUp={(event) => event.stopPropagation()}
          onCloseAutoFocus={(event) => {
            if (actionFocusedEditor.current) event.preventDefault();
            actionFocusedEditor.current = false;
          }}
        >
          {groups.map(({ label: groupLabel, actions }) => (
            <DropdownMenu.Group key={groupLabel ?? ""} aria-label={groupLabel}>
              {groupLabel && (
                <DropdownMenu.Label className="sql-column-action-menu-label">
                  {groupLabel}
                </DropdownMenu.Label>
              )}
              {actions.map((action) => (
                <DropdownMenu.Item
                  key={action.id}
                  className="menu-item"
                  disabled={action.disabled}
                  title={
                    action.disabled
                      ? "Нельзя вкладывать агрегатные функции друг в друга"
                      : action.label
                  }
                  onSelect={() => {
                    actionFocusedEditor.current = action.apply();
                  }}
                >
                  <span>{action.label}</span>
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Group>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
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
  initialPreviewRow,
  previewPage,
  onDraftChange,
  onReferencedColumnsChange,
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
      normalizeVisualFormulaQuotes(
        initial.current?.formula ??
          (sourceColumn ? formatVisualFormulaColumnReference(sourceColumn.name) : ""),
      ),
  );
  const [type, setType] = useState<VisualTableColumn["type"]>(
    draft?.type ?? initial.current?.type ?? sourceColumn?.type ?? "number",
  );
  const [summary, setSummary] = useState<
    NonNullable<VisualTableColumn["summary"]>
  >(draft?.summary ?? initial.current?.summary ?? "none");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aggregateBlocked, setAggregateBlocked] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  const closed = useRef(false);
  const editor = useRef<Parameters<OnMount>[0] | null>(null);
  const expression = useRef<HTMLDivElement>(null);
  const suggestionListId = useId();
  const suggestionRequest = useRef(0);
  const [completion, setCompletion] = useState<{
    cursor: number;
    index: number;
  }>();
  const source = Boolean(initial.current?.sourceColumnId);
  const inspector = expressionOnly && !anchored && !source;
  const creatingFormula =
    anchored && !sourceColumn && !source && !initial.current?.formula;
  const compact = anchored || inspector;
  const completionCursor = completion?.cursor;
  const suggestions = useMemo(
    () =>
      !source &&
      completionCursor !== undefined &&
      formula.length <= VISUAL_TABLE_LIMITS.formulaLength
        ? getSqlFormulaSuggestions(formula, completionCursor, spec.columns, id)
        : undefined,
    [source, formula, completionCursor, spec.columns, id],
  );
  const optionCount = suggestions?.items.length ?? 0;
  const activeIndex = Math.min(
    completion?.index ?? 0,
    Math.max(0, optionCount - 1),
  );
  const suggestionHelp =
    suggestions?.patternHelp ?? suggestions?.enclosingFunction;
  const suggestionsOpen = optionCount > 0 || Boolean(suggestionHelp);
  useLayoutEffect(() => {
    if (!suggestionsOpen) return;
    const input = expression.current?.querySelector(
      '[role="textbox"], textarea',
    );
    if (!input) return;
    if (!optionCount) {
      const previousDescription = input.getAttribute("aria-describedby");
      input.setAttribute(
        "aria-describedby",
        [previousDescription, `${suggestionListId}-detail`]
          .filter(Boolean)
          .join(" "),
      );
      return () => {
        if (previousDescription === null)
          input.removeAttribute("aria-describedby");
        else input.setAttribute("aria-describedby", previousDescription);
      };
    }
    const previousAutocomplete = input.getAttribute("aria-autocomplete");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-controls", suggestionListId);
    input.setAttribute(
      "aria-activedescendant",
      `${suggestionListId}-${activeIndex}`,
    );
    return () => {
      input.removeAttribute("aria-controls");
      input.removeAttribute("aria-activedescendant");
      if (previousAutocomplete === null)
        input.removeAttribute("aria-autocomplete");
      else input.setAttribute("aria-autocomplete", previousAutocomplete);
    };
  }, [activeIndex, optionCount, suggestionListId, suggestionsOpen]);
  const currentColumn = spec.columns.find((c) => c.id === id);
  const effectiveName =
    expressionOnly && currentColumn ? currentColumn.name : name.trim();
  const draftColumn = useMemo<VisualTableColumn>(
    () => ({
      ...currentColumn,
      id,
      name: effectiveName,
      formula,
      type,
      summary:
        expressionOnly && currentColumn
          ? type !== "number" &&
            ["sum", "avg"].includes(currentColumn.summary ?? "")
            ? undefined
            : currentColumn.summary
          : summary,
    }),
    [currentColumn, effectiveName, expressionOnly, formula, id, summary, type],
  );
  const formulaReferences = useMemo(
    () =>
      compact && !source && formula.length <= VISUAL_TABLE_LIMITS.formulaLength
        ? visualFormulaColumnReferences(formula, spec.columns)
        : [],
    [compact, formula, source, spec.columns],
  );
  const paintReferences = useRef<
    ((ranges: typeof formulaReferences) => void) | undefined
  >(undefined);
  const latestReferences = useRef(formulaReferences);
  latestReferences.current = formulaReferences;
  useEffect(
    () => paintReferences.current?.(formulaReferences),
    [formulaReferences],
  );
  const reportReferences = useRef(onReferencedColumnsChange);
  reportReferences.current = onReferencedColumnsChange;
  const reportedIds = useRef<string[] | undefined>(undefined);
  useEffect(() => {
    if (!anchored || !onReferencedColumnsChange) return;
    const ids = [
      ...new Set(formulaReferences.map(({ columnId }) => columnId)),
    ].sort();
    const previous = reportedIds.current;
    if (
      previous?.length === ids.length &&
      previous.every((id, index) => id === ids[index])
    )
      return;
    reportedIds.current = ids;
    onReferencedColumnsChange(ids);
  }, [anchored, formulaReferences, onReferencedColumnsChange]);
  useEffect(
    () => () => {
      if (reportedIds.current?.length) reportReferences.current?.([]);
      reportedIds.current = undefined;
    },
    [anchored],
  );
  const normalizedName = effectiveName.toLocaleLowerCase();
  const missingFormula = creatingFormula && !formula.trim();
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
  else if (!columnId && !creatingFormula && !formula.trim())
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
  const dismissSuggestions = () => {
    suggestionRequest.current++;
    setCompletion(undefined);
  };
  const openSuggestions = () => {
    const instance = editor.current;
    if (!instance?.hasTextFocus()) return;
    const ticket = ++suggestionRequest.current;
    // Monaco fires its model change before settling the cursor after typing.
    queueMicrotask(() => {
      if (
        ticket !== suggestionRequest.current ||
        editor.current !== instance ||
        !instance.hasTextFocus()
      )
        return;
      const model = instance.getModel();
      const selections = instance.getSelections();
      setCompletion(
        model && selections?.length === 1 && selections[0].isEmpty()
          ? { cursor: model.getOffsetAt(selections[0].getPosition()), index: 0 }
          : undefined,
      );
    });
  };
  const activateSuggestion = (index: number) => {
    setCompletion((current) => current && { ...current, index });
  };
  const placeCursor = (cursor: number, selectTo?: number) => {
    const instance = editor.current;
    const model = instance?.getModel();
    if (!instance || !model) return;
    const start = model.getPositionAt(cursor);
    if (selectTo === undefined) instance.setPosition(start);
    else {
      const end = model.getPositionAt(selectTo);
      instance.setSelection({
        startLineNumber: start.lineNumber,
        startColumn: start.column,
        endLineNumber: end.lineNumber,
        endColumn: end.column,
      });
    }
    instance.focus();
  };
  const acceptSuggestion = (index: number) => {
    const item = suggestions?.items[index];
    const instance = editor.current;
    const model = instance?.getModel();
    const selections = instance?.getSelections();
    if (
      !item ||
      !instance ||
      !model ||
      selections?.length !== 1 ||
      !selections[0].isEmpty()
    )
      return;
    const edit = getSqlFormulaSuggestionEdit(
      model.getValue(),
      model.getOffsetAt(selections[0].getPosition()),
      item,
      type,
    );
    if (!edit) return;
    const start = model.getPositionAt(edit.start);
    const end = model.getPositionAt(edit.end);
    instance.pushUndoStop();
    const applied = instance.executeEdits("table-formula-suggestion", [
      {
        range: {
          startLineNumber: start.lineNumber,
          startColumn: start.column,
          endLineNumber: end.lineNumber,
          endColumn: end.column,
        },
        text: edit.text,
      },
    ]);
    instance.pushUndoStop();
    dismissSuggestions();
    if (!applied) return;
    placeCursor(edit.cursor, edit.selectTo);
    if (
      edit.selectTo === undefined &&
      (item.kind === "function" || item.kind === "operator")
    )
      openSuggestions();
  };
  const handleSuggestionKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      source ||
      !editor.current?.hasTextFocus() ||
      event.nativeEvent.isComposing ||
      event.defaultPrevented
    )
      return;
    const { key, altKey, ctrlKey, metaKey, shiftKey } = event;
    if (altKey || metaKey || shiftKey) return;
    if (key === " " && ctrlKey) openSuggestions();
    else {
      if (ctrlKey || !suggestionsOpen) return;
      if (key === "Escape") dismissSuggestions();
      else if (optionCount && (key === "Tab" || key === "Enter"))
        acceptSuggestion(activeIndex);
      else if (optionCount && (key === "ArrowDown" || key === "ArrowUp"))
        activateSuggestion(
          (activeIndex + (key === "ArrowDown" ? 1 : optionCount - 1)) %
            optionCount,
        );
      else return;
    }
    // Intercept before the native editor processes Tab, Enter, and the arrow keys.
    event.preventDefault();
    event.stopPropagation();
  };
  const close = () => {
    dismissSuggestions();
    closed.current = true;
    request.current?.abort();
    onClose();
  };
  const save = async () => {
    if (saving || closed.current || draftHint || missingFormula) return;
    try {
      const current = latestSpec.current;
      const existing = current.columns.find((column) => column.id === id);
      if (columnId && !existing)
        throw new Error(
          "Этот столбец уже удалён. Закройте редактор и откройте таблицу заново.",
        );
      const candidate = prepareSqlTableColumnCandidate(current, draftColumn);
      const controller = new AbortController();
      request.current?.abort();
      request.current = controller;
      setSaving(true);
      setError(undefined);
      try {
        await evaluateVisualTable(
          {
            table: candidate,
            validateAll: true,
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
    const text = formatVisualFormulaColumnReference(column.name);
    invalidate();
    const instance = editor.current;
    const model = instance?.getModel();
    const selection = instance?.getSelection();
    if (!instance || !model || !selection) {
      setFormula((value) => value + text);
      return false;
    }
    const cursor =
      model.getOffsetAt(selection.getStartPosition()) + text.length;
    instance.pushUndoStop();
    instance.executeEdits("column-reference", [
      { range: selection, text, forceMoveMarkers: true },
    ]);
    instance.pushUndoStop();
    instance.setPosition(model.getPositionAt(cursor));
    dismissSuggestions();
    instance.focus();
    return true;
  };
  const functionTarget = () => {
    const instance = editor.current;
    const model = instance?.getModel();
    const selection = instance?.getSelection();
    const range =
      selection && !selection.isEmpty()
        ? selection
        : model?.getFullModelRange();
    const start =
      model && range ? model.getOffsetAt(range.getStartPosition()) : 0;
    const selected = model && range ? model.getValueInRange(range) : formula;
    const argument =
      start === 0 ? selected.trimStart().replace(/^=/, "") : selected;
    return { instance, model, range, start, selected, argument };
  };
  const applyFunction = (name: string) => {
    invalidate();
    const { instance, model, range, start, argument } = functionTarget();
    const edit = formulaCallEdit(
      name,
      argument,
      type,
      expressionType(argument, spec.columns),
    );
    if (!instance || !model || !range) {
      setFormula(edit.text);
      return false;
    }
    instance.pushUndoStop();
    instance.executeEdits("apply-table-function", [{ range, text: edit.text }]);
    instance.pushUndoStop();
    dismissSuggestions();
    placeCursor(
      start + edit.cursor,
      edit.selectTo === undefined ? undefined : start + edit.selectTo,
    );
    return true;
  };
  const mountEditor: OnMount = (instance, monaco) => {
    editor.current = instance;
    if (inspector) {
      const resize = () =>
        expression.current?.style.setProperty(
          "--formula-height",
          `${instance.getContentHeight()}px`,
        );
      resize();
      const subscription = instance.onDidContentSizeChange(resize);
      instance.onDidDispose(() => subscription.dispose());
    }
    const applyAction = instance.addAction({
      id: "miracle.applyTableColumn",
      label: "Применить изменения столбца",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
      run: () => void saveRef.current(),
    });
    if (compact) {
      const decorations = instance.createDecorationsCollection();
      paintReferences.current = (ranges) => {
        const model = instance.getModel();
        if (!model) return;
        decorations.set(
          ranges.map(({ start, end }) => {
            const from = model.getPositionAt(start);
            const to = model.getPositionAt(end);
            return {
              range: new monaco.Range(
                from.lineNumber,
                from.column,
                to.lineNumber,
                to.column,
              ),
              options: { inlineClassName: "sql-column-expression-reference" },
            };
          }),
        );
      };
      paintReferences.current(latestReferences.current);
    }
    const moveCursor =
      !source &&
      instance.onDidChangeCursorSelection((event) => {
        if (event.modelVersionId === event.oldModelVersionId)
          dismissSuggestions();
      });
    instance.onDidDispose(() => {
      applyAction.dispose();
      if (moveCursor) moveCursor.dispose();
      editor.current = null;
      paintReferences.current = undefined;
    });
    if (
      (!columnId || expressionOnly) &&
      (!anchored ||
        closeButton.current ===
          closeButton.current?.ownerDocument.activeElement)
    )
      instance.focus();
  };
  const nameField = !expressionOnly && (
    <label className="sql-column-name-field">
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
  );
  const changeType = (value: string) => {
    if (type === value) return;
    invalidate();
    setType(value as VisualTableColumn["type"]);
    if (value !== "number" && ["sum", "avg"].includes(summary))
      setSummary("none");
  };
  const typeField = inspector || creatingFormula ? (
    <div
      className="sql-column-type-picker"
      role="group"
      aria-label={creatingFormula ? "Тип результата" : "Тип столбца"}
    >
      {typeOptions.map(({ value, label }) => {
        const Icon = columnTypes[value].icon;
        return (
          <button
            type="button"
            key={value}
            aria-pressed={type === value}
            disabled={needsNumber}
            title={needsNumber ? "Для сводной таблицы нужен числовой столбец" : undefined}
            onClick={() => changeType(value)}
          >
            <Icon size={16} aria-hidden="true" />
            {label}
          </button>
        );
      })}
    </div>
  ) : (
    <label>
      <span>Тип значений</span>
      <Select
        aria-label="Тип столбца"
        options={typeOptions}
        value={type}
        disabled={source || needsNumber}
        onValueChange={changeType}
      />
    </label>
  );
  const summaryField = !expressionOnly && (
    <label>
      <span>Итог внизу таблицы</span>
      <Select
        aria-label="Итог столбца"
        options={Object.entries(summaries)
          .filter(
            ([value]) => type === "number" || !["sum", "avg"].includes(value),
          )
          .map(([value, label]) => ({ value, label }))}
        value={summary}
        onValueChange={(value) => {
          invalidate();
          setSummary(value as typeof summary);
        }}
      />
    </label>
  );
  const functionMenu = source ? (
    <span className="sql-column-function-trigger" aria-hidden="true">
      ƒ
    </span>
  ) : (
    <FormulaActionMenu
      label="Выбрать функцию"
      title="Применить функцию к выделению или ко всему выражению"
      onOpen={() => {
        const { start, selected } = functionTarget();
        setAggregateBlocked(
          wouldNestAggregate(formula, start, start + selected.length),
        );
      }}
      trigger={
        anchored ? <span aria-hidden="true">ƒ</span> : (
          <>
            {inspector && <FunctionIcon size={16} aria-hidden="true" />}
            <span>Функция</span>
          </>
        )
      }
      iconOnly={anchored}
      groups={[
        { label: "Для строки", functions: visualTableScalarFunctions },
        { label: "Для всех строк", functions: visualTableAggregateFunctions },
      ].map(({ label, functions }) => ({
        label,
        actions: Array.from(functions, (value) => {
          const name = value.toUpperCase();
          return {
            id: value,
            label: name,
            disabled:
              aggregateBlocked && visualTableAggregateFunctions.has(value),
            apply: () => applyFunction(name),
          };
        }),
      }))}
    />
  );
  const removeButton = columnId &&
    !source &&
    spec.columns.length > 1 &&
    onRemove && (
      <button
        type="button"
        className="sql-column-remove"
        disabled={Boolean(removeHint)}
        title={removeHint}
        onClick={remove}
      >
        <Trash size={15} aria-hidden="true" />
        Удалить столбец
      </button>
    );
  const availableReferences = spec.columns.filter((column) => column.id !== id);
  const preview = compact && !source && (
    <SqlTableFormulaPreview
      spec={spec}
      column={draftColumn}
      blocked={Boolean(draftHint)}
      suggestionsOpen={suggestionsOpen}
      initialRow={initialPreviewRow}
      page={previewPage}
    />
  );
  const expressionHeight = anchored
    ? 36 + Math.min(3, formula.match(/\n/g)?.length ?? 0) * 22
    : undefined;
  const diagnostic = error && (
    <div className="sql-column-error" role="alert">
      {error}
    </div>
  );
  const suggestionsPanel = suggestionsOpen && suggestions && (
    <SqlTableFormulaSuggestions
      listId={suggestionListId}
      items={suggestions.items}
      activeIndex={activeIndex}
      call={suggestionHelp}
      onActivate={activateSuggestion}
      onAccept={acceptSuggestion}
    />
  );
  return (
    <aside
      className={`sql-column-editor nodrag nopan nowheel nokey${anchored ? " sql-column-inline-editor" : ""}${inspector ? " sql-column-inspector" : ""}`}
      role={anchored ? "dialog" : "complementary"}
      aria-label={
        anchored && (columnId || sourceColumn)
          ? "Редактор формулы"
          : "Редактор столбца"
      }
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onCopy={(event) => event.stopPropagation()}
      onPaste={(event) => event.stopPropagation()}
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
        <div className="sql-column-heading-title">
          {inspector ? (
            <h2 title={effectiveName}>Столбец «{effectiveName}»</h2>
          ) : anchored && !columnId ? (
            <h2>Новый столбец с формулой</h2>
          ) : (
            <>
              {anchored ? (
                <span>Формула столбца</span>
              ) : (
                <>
                  {sourceColumn && <span>Столбец «{sourceColumn.name}»</span>}
                  <span>Столбец</span>
                </>
              )}
              <h2>{columnId ? (currentColumn?.name ?? name) : "Новый столбец"}</h2>
            </>
          )}
        </div>
        <div className="sql-column-heading-buttons">
          {anchored && !creatingFormula && (
            <button
              type="button"
              aria-expanded={settingsOpen}
              aria-label="Параметры формулы"
              title="Параметры формулы"
              onClick={() => setSettingsOpen((open) => !open)}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
            </button>
          )}
          <button
            ref={closeButton}
            type="button"
            aria-label="Закрыть редактор столбца"
            title="Закрыть редактор столбца"
            onClick={close}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </header>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        onKeyDown={(event) => {
          if (
            !event.defaultPrevented &&
            (event.metaKey || event.ctrlKey) &&
            event.key === "Enter" &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            void save();
          }
        }}
      >
        <div className="sql-column-body">
          {inspector && typeField}
          {anchored && !columnId && (
            <div className="sql-column-fields">{nameField}</div>
          )}
          {creatingFormula && (
            <div className="sql-column-formula-result-type">
              Тип результата
              {typeField}
            </div>
          )}
          {!anchored && !inspector && (
            <div className="sql-column-fields">
              {nameField}
              {typeField}
              {summaryField}
            </div>
          )}
          {!anchored && (
            <div className="sql-column-expression-label">
              <span>SQL-выражение</span>
              {source ? <span>Из запроса SQL</span> : functionMenu}
            </div>
          )}
          <div className="sql-column-formula-row">
            <div
              ref={expression}
              className="sql-column-expression"
              style={anchored ? { height: expressionHeight } : undefined}
              onKeyDownCapture={handleSuggestionKey}
              onBlur={dismissSuggestions}
            >
              {anchored && functionMenu}
              <Editor
                language={
                  inspector || creatingFormula ? "miracle-formula" : "sql"
                }
                value={formula}
                onChange={(value, event) => {
                  if (!source) {
                    invalidate();
                    setFormula(value ?? "");
                    if (event?.isUndoing || event?.isRedoing || event?.isFlush)
                      dismissSuggestions();
                    else openSuggestions();
                  }
                }}
                onMount={mountEditor}
                loading={
                  <div className="sql-column-loading">Загрузка редактора…</div>
                }
                options={{
                  ariaLabel: "SQL-выражение столбца",
                  readOnly: source,
                  quickSuggestions: false,
                  suggestOnTriggerCharacters: false,
                  wordBasedSuggestions: "off",
                  parameterHints: { enabled: false },
                  fontSize: compact ? 13 : 14,
                  lineHeight: compact ? 22 : 24,
                  minimap: { enabled: false },
                  automaticLayout: true,
                  scrollBeyondLastLine: false,
                  wordWrap: anchored ? "off" : "on",
                  padding: anchored
                    ? { top: 6, bottom: 6 }
                    : inspector
                      ? { top: 12, bottom: 12 }
                      : { top: 16, bottom: 16 },
                  ...(inspector && {
                    bracketPairColorization: { enabled: false },
                  }),
                  tabSize: 2,
                  stickyScroll: { enabled: false },
                  ...(compact && {
                    placeholder: "Введите формулу",
                    lineNumbers: "off",
                    lineDecorationsWidth: inspector ? 10 : 0,
                    glyphMargin: false,
                    folding: false,
                    renderLineHighlight: "none",
                    overviewRulerLanes: 0,
                    hideCursorInOverviewRuler: true,
                    guides: { indentation: false },
                    scrollbar: {
                      horizontalScrollbarSize: 5,
                      verticalScrollbarSize: 5,
                      alwaysConsumeMouseWheel: false,
                    },
                  }),
                }}
              />
              {inspector && !error && !draftHint && (
                formula.trim() ? preview : (
                  <p className="sql-column-hint">
                    Без формулы значения вводятся в ячейках.
                  </p>
                )
              )}
            </div>
            {anchored && !source && availableReferences.length > 0 && (
              <FormulaActionMenu
                label="Вставить столбец"
                title="Вставить ссылку на столбец"
                trigger={<span>Столбцы</span>}
                groups={[
                  {
                    actions: availableReferences.map((column) => ({
                      id: column.id,
                      label: column.name,
                      apply: () => insertColumn(column),
                    })),
                  },
                ]}
              />
            )}
          </div>
          {anchored && settingsOpen && (
            <div className="sql-column-settings">
              <div className="sql-column-fields">
                {columnId && nameField}
                {typeField}
                {summaryField}
              </div>
              {removeButton && (
                <div className="sql-column-settings-actions">
                  {removeButton}
                </div>
              )}
              {removeHint && onRemove && (
                <p className="sql-column-hint">{removeHint}</p>
              )}
            </div>
          )}
          {!anchored && !source && availableReferences.length > 0 && (
            <div className="sql-column-references">
              <span>Вставить столбец</span>
              <div>
                {availableReferences.map((column) => {
                  const Icon = columnTypes[column.type].icon;
                  return (
                    <button
                      type="button"
                      key={column.id}
                      title={column.name}
                      onClick={() => insertColumn(column)}
                    >
                      {inspector && <Icon size={14} aria-hidden="true" />}
                      <span>{column.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {!anchored && !inspector && (
            <p className="sql-column-hint">
              {source
                ? "Значения можно изменить в ячейках таблицы. Для формулы добавьте вычисляемый столбец."
                : "Для названий столбцов используйте двойные кавычки, для текста — одинарные. Нажмите ƒ, чтобы выбрать функцию."}
              {!source && (
                <span>
                  {formula.length.toLocaleString("ru-RU")} /{" "}
                  {VISUAL_TABLE_LIMITS.formulaLength.toLocaleString("ru-RU")}
                </span>
              )}
            </p>
          )}
          {draftHint && <p className="sql-column-hint">{draftHint}</p>}
          {!anchored && removeHint && onRemove && (
            <p className="sql-column-hint">{removeHint}</p>
          )}
          {diagnostic}
        </div>
        {!anchored && suggestionsPanel}
        <div className="sql-column-footer">
          {anchored && !error && preview}
          <div className="sql-column-actions">
            {!anchored && removeButton}
            <button type="button" onClick={close}>
              Отмена
            </button>
            <button
              type="submit"
              className="primary"
              disabled={saving || Boolean(draftHint) || missingFormula}
            >
              {saving
                ? "Проверка…"
                : columnId
                  ? "Сохранить"
                  : "Добавить столбец"}
            </button>
          </div>
        </div>
        {anchored && suggestionsPanel}
      </form>
    </aside>
  );
}
