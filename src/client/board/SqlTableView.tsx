import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import { createGrid, type ColDef, type GridApi, type IRowNode } from "ag-grid-community";
import { tableColumnWidths, tableFontSize } from "../../shared/tableTypes";
import { useBoardFont } from "../font-preferences";
import {
  commonRangeStyle,
  createTableFormatLookup,
  hasTableFormatting,
  patchTableFormatting,
  type TableFormatSelection,
} from "../../shared/visual-table-format";
import { useHistoryRecorder } from "../colors/color-edit";
import { useRoleColors } from "../colors/role-colors";
import { resolveTableColors } from "../../shared/board-role-colors";
import {
  ArrowCounterClockwise,
  ArrowClockwise,
  ArrowsOut,
  CaretLeft,
  CaretRight,
  Code,
  DotsThree,
  EyeSlash,
  Function as FunctionIcon,
  Funnel,
  Copy,
  PencilSimple,
  Plus,
  SlidersHorizontal,
  X,
} from "@phosphor-icons/react";
import type { TableSpec } from "../../shared/types";
import {
  VISUAL_TABLE_VALUE_UNSUPPORTED,
  VISUAL_TABLE_LIMITS,
  canEditVisualTableCell,
  insertVisualTableRow,
  isVisualTableSourceCell,
  moveVisualTableRow,
  nextColumnName,
  rebindVisualTableColumns,
  renameVisualTableColumn,
  setVisualTableCell,
  visualTableBoolean,
  visualTableCaption,
  visualTableErrorMessage,
  visualTableSpecSchema,
  type VisualTableColumn,
  type VisualTableRow,
  type VisualTableSpec,
} from "../../shared/visual-table";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Select } from "../components/Select";
import BoardTableSurface from "./BoardTableSurface";
import { BoardActions } from "./board-actions";
import {
  BoardTableMenuContext,
  useBoardTableMenu,
  type BoardColumnMenu,
  type BoardTableMenuTarget,
  type BoardTableMenuItem,
} from "./board-table-menu";
import { columnRemovalHint, lastVisibleColumn } from "./sql-table-column-candidate";
import SqlTableColumnEditor, {
  type SqlTableColumnDraft,
} from "./SqlTableColumnEditor";
import SqlTableFormulaPopover from "./SqlTableFormulaPopover";
import SqlTableColumnTypeMenu, { ColumnTypeButton } from "./SqlTableColumnTypeMenu";
import SqlTableGridFrame, { type InsertPosition } from "./SqlTableGridFrame";
import TableFormatOverlay from "./TableFormatOverlay";
import { containsSequence, formatCellAt, tableMenuAxes, type TableCellGesture } from "./table-cell-selection";
import { removePlainFirstRow } from "./table-first-row-removal";
import { cycleSort, packSort, sortKeys, sortPriorities } from "../../shared/table-sort";
import { moveTableColumn } from "./table-column-move";
import { formatGridCell, showsTableCheckbox, tableSelectionAlignment } from "./table-format-view";
import { columnTypes } from "./sql-column-types";
import { evaluateVisualTable } from "../api";
import { SqlTableHeader, type SqlTableHeaderOptions } from "./SqlTableHeader";
import { bindBodyColumnResize } from "./table-column-resize";
import {
  rememberTextCellClick,
  SqlTableTextEditor,
} from "./SqlTableTextEditor";
import {
  boardTableGridOptions,
  userResizedColumnWidths,
} from "./board-table-grid";
import {
  parseSqlTableCell,
  formatVisualTableCell,
  isVisualTableDecimalInput,
} from "./sql-table-model";
import { tableGridCellStyle } from "./tableModel";
import { useVisualTableEvaluation } from "./useVisualTableEvaluation";
import { useSlideTable, useSlideTableMeasure } from "./slide-table-context";
import { writeClipboardText } from "../clipboard-text";
import { visualTableMarkdown } from "./visual-table-markdown";
import { liveTableRowHeight, observeWrappedRows, registerBoardTableGrid } from "./table-content-size";
import { observeTableColumnWidths, syncColumnWidth, syncTableMinimumWidth } from "./board-table-column-sizing";
import { visualTableColumnWidth } from "./table-column-widths";
import {
  tableAppearanceProps,
  tableHeaderHeight,
  tableRowHeight,
  tableTextHeight,
} from "./table-appearance";
import "./sql-table.css";

type Props = {
  spec: VisualTableSpec;
  layout?: TableSpec;
  onHideColumn?: (id: string) => void;
  editable?: boolean;
  formattingActive?: boolean;
  presentationBackground?: string;
  onChange?: (spec: VisualTableSpec) => void;
  onInspectSettings?: (section: "columns" | "data", columnId?: string) => void;
  allowReaderSort?: boolean;
  onSourceCapability?: (id: string, supported: boolean) => void;
  initialFormulaColumn?: string;
};
type HistoryEntry = { before: VisualTableSpec; after: VisualTableSpec };
type ColumnEditorTarget = {
  id: string | null;
  anchor?: HTMLButtonElement;
  insertAt?: InsertPosition;
  sourceColumn?: VisualTableColumn;
  pickType?: boolean;
  fromToolbar?: boolean;
};
const hasFormulaAction = (column: VisualTableColumn) =>
  Boolean(column.sourceColumnId || column.formula);
const columnEditorOpened = "miracle:column-editor-opened";
const wholeTable = { kind: "table" } as const;
const fixedTableTheme = boardTableGridOptions.theme.withParams({ bodyScrollbarBorder: false });
const copyError = "Не удалось скопировать таблицу";
const draftKey = (id: string | null | undefined, source = false) =>
  JSON.stringify([id, source]);
const equals = (a: unknown, b: unknown) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);
const filterOps = {
  contains: "содержит",
  eq: "равно",
  neq: "не равно",
  gt: "больше",
  gte: "не меньше",
  lt: "меньше",
  lte: "не больше",
  isNull: "пусто",
  notNull: "не пусто",
};

export default function SqlTableView(props: Props) {
  const {
    presentationBackground,
    allowReaderSort = false,
    onSourceCapability,
  } = props;
  const canAuthor = Boolean(props.editable && props.onChange);
  const [readerSort, setReaderSort] = useState<{
    scope: string;
    sort: VisualTableSpec["sort"];
  }>();
  const sortScope = JSON.stringify([
    props.spec.sourceResultSetId,
    props.spec.sort,
  ]);
  const spec = useMemo(
    () =>
      !canAuthor && allowReaderSort && props.spec.headerRow !== false && readerSort?.scope === sortScope
        ? { ...props.spec, sort: readerSort.sort }
        : props.spec,
    [canAuthor, allowReaderSort, readerSort, sortScope, props.spec],
  );
  const [expanded, setExpanded] = useState(false);
  const [showSql, setShowSql] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [gridOffset, setOffset] = useState(0);
  const frame = useSlideTable();
  const slide = !expanded ? frame : null;
  const menu = useContext(BoardTableMenuContext);
  const canvas = !expanded && (!!menu || !!slide);
  // Only short SQL results auto-fit by default, so the first page is enough
  // to decide that case. An explicit opt-out must include every result page.
  const allRows = canvas && !(spec.scrollable ?? !!spec.sourceResultSetId);
  const offset = slide?.start ?? (allRows ? 0 : gridOffset);
  const layout = props.layout;
  const roles = useRoleColors();
  const headerRow = spec.headerRow !== false;
  const displayed = useMemo(() => {
    const view = slide
      ? { ...layout!, appearance: slide.style.appearance }
      : layout && resolveTableColors(layout, roles);
    const appearance = view?.appearance;
    if (headerRow || !appearance) return view;
    // Keep column metadata and authored header defaults intact for toggling back.
    return { ...view, appearance: {
      ...appearance,
      headerBackground: appearance.rowBackground,
      headerColor: appearance.rowColor,
      headerFontFamily: appearance.rowFontFamily,
      headerFontSize: appearance.rowFontSize,
      headerAlign: appearance.rowAlign,
    } };
  }, [layout, roles, slide, headerRow]);
  const rangeColumns = useMemo(
    () =>
      spec.columns
        .filter((column) => {
          const options = layout?.columns?.[column.id];
          return (
            !options?.hidden &&
            (options?.display === "bar" ||
              options?.display === "color-scale") &&
            column.type === "number"
          );
        })
        .map((column) => column.id),
    [spec.columns, layout?.columns],
  );
  const evaluation = useVisualTableEvaluation(
    spec,
    offset,
    rangeColumns.length ? rangeColumns : undefined,
    allRows ? slide?.limit ?? Infinity : undefined,
  );
  const scrollable = spec.scrollable ??
    (Boolean(spec.sourceResultSetId) && (evaluation.data?.totalRowCount ?? 0) > 20);
  const ranges = useRef(evaluation.data?.ranges);
  ranges.current = evaluation.data?.ranges;
  // Unsaved SQL grids become writable once the evaluator has read the source values.
  const editable =
    canAuthor && (!onSourceCapability || Boolean(evaluation.data));
  useEffect(() => {
    const id = spec.sourceResultSetId;
    if (!id || !onSourceCapability) return;
    if (evaluation.errorCode === VISUAL_TABLE_VALUE_UNSUPPORTED)
      onSourceCapability(id, false);
    else if (evaluation.data && !evaluation.stale && !evaluation.error)
      onSourceCapability(id, true);
  }, [
    spec.sourceResultSetId,
    evaluation.data,
    evaluation.stale,
    evaluation.error,
    evaluation.errorCode,
    onSourceCapability,
  ]);
  const [columnEditor, setColumnEditor] = useState<
    ColumnEditorTarget | undefined
  >(() =>
    props.initialFormulaColumn ? { id: props.initialFormulaColumn } : undefined,
  );
  const editingColumn = columnEditor?.id;
  const [formulaReferences, setFormulaReferences] = useState<{
    editor: ColumnEditorTarget;
    ids: ReadonlySet<string>;
  }>();
  const referencedColumns =
    editable && formulaReferences?.editor === columnEditor
      ? formulaReferences?.ids
      : undefined;
  const columnDraftKey = draftKey(
    editingColumn,
    Boolean(columnEditor?.sourceColumn),
  );
  const columnDrafts = useRef(new Map<string, SqlTableColumnDraft>());
  const columnEditorOwner = useRef({});
  const formulaTrigger = useRef<HTMLElement | null>(
    props.initialFormulaColumn &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
      ? document.activeElement
      : null,
  );
  const [filterColumn, setFilterColumn] = useState(spec.columns[0]?.id ?? "");
  const [filterOp, setFilterOp] = useState<keyof typeof filterOps>("contains");
  const [filterValue, setFilterValue] = useState("");
  const [selectedCell, setSelectedCell] = useState<{
    rowId: string;
    columnId: string;
  }>();
  const selectedRow = selectedCell?.rowId;
  const [menuCell, setMenuCell] = useState<typeof selectedCell>();
  const [formatTarget, setFormatTarget] = useState<TableFormatSelection>();
  // Keep the trigger mounted while the type menu or its formula editor is open.
  const formattingActive = editable && (props.formattingActive || expanded) &&
    (!columnEditor || columnEditor.fromToolbar);
  const format = useMemo(() => createTableFormatLookup(spec.formatting), [spec.formatting]);
  const sizeKey = useMemo(() => {
    const sizes = spec.formatting?.filter(({ style }) => style.fontSize || style.lineHeight)
      .map(({ target, style }) => [target, style.fontSize, style.lineHeight]);
    return sizes?.length ? JSON.stringify(sizes) : undefined;
  }, [spec.formatting]);
  const fontKey = useMemo(() => spec.formatting
    ?.filter(({ style }) => style.fontFamily || style.bold || style.italic)
    .map(({ target, style }) => [target, style.fontFamily, style.bold, style.italic]), [spec.formatting]);
  const rowHeight = tableRowHeight(displayed);
  const rowFontSize = displayed?.appearance?.rowFontSize;
  const headerHeight = Math.max(headerRow ? tableHeaderHeight(displayed) : rowHeight, ...spec.columns
    .filter(({ id }) => !layout?.columns?.[id]?.hidden)
    .map(({ id }) => {
      const { fontSize, lineHeight } = format({ kind: "headerCell", columnId: id });
      return tableTextHeight(fontSize ?? displayed?.appearance?.headerFontSize, 0, lineHeight);
    }));
  // Cell rules run for every visible row. Index once, including formula
  // overrides in handwritten tables, but not their ordinary data entry.
  const overrides = useMemo(() => {
    const index = new Map<string, { formula: boolean; rows: Set<string> }>();
    for (const column of spec.columns) {
      const formula = Boolean(column.formula?.trim());
      if (spec.sourceResultSetId || formula)
        index.set(column.id, { formula, rows: new Set() });
    }
    for (const edit of spec.edits)
      index.get(edit.columnId)?.rows.add(edit.rowId);
    return index;
  }, [spec.columns, spec.edits, spec.sourceResultSetId]);
  const lastFocusedRow = useRef<string>(undefined);
  const [rowNotice, setRowNotice] = useState<string>();
  const [copying, setCopying] = useState(false);
  const pendingRow = useRef<string | undefined>(undefined);
  const [, historyTick] = useState(0);
  const history = useRef<HistoryEntry[]>([]),
    future = useRef<HistoryEntry[]>([]);
  const recordEdit = useHistoryRecorder<VisualTableSpec>(history, future, equals, 20);
  const [mountedHost, setMountedHost] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!formattingActive) setFormatTarget(undefined);
  }, [formattingActive]);
  useLayoutEffect(() => {
    setFormatTarget(undefined);
  }, [mountedHost, offset]);
  const gridHost = useRef<HTMLDivElement>(null),
    grid = useRef<GridApi<VisualTableRow> | undefined>(undefined);
  const { clearTableSelection } = useContext(BoardActions);
  const clearCellSelection = useCallback(() => {
    grid.current?.clearFocusedCell();
    setSelectedCell(undefined);
    setFormatTarget(undefined);
    gridHost.current?.focus({ preventScroll: true });
  }, []);
  const selectCell = useCallback((target: TableFormatSelection | undefined) => {
    // AG Grid only tracks body focus. Do not copy or edit the last data
    // cell when the selection has moved onto a column name.
    if (target?.kind === "headerCell") {
      grid.current?.clearFocusedCell();
      setSelectedCell(undefined);
    }
    setFormatTarget(target);
  }, []);
  const gesture = useRef<TableCellGesture>({
    api: grid, select: selectCell, dragging: false, suppressClick: false,
  });
  const headers = useRef(new Map<string, SqlTableHeader>());
  const installed = useRef({ structureKey: "", columnKey: "", hasData: false });
  const markedColumns = useRef<string[]>([]);
  const bindGridHost = useCallback((element: HTMLDivElement | null) => {
    gridHost.current = element;
    setMountedHost(element);
  }, []);
  const trigger = useRef<HTMLButtonElement>(null),
    focusColumn = useRef<string | undefined>(undefined);
  const addColumnTrigger = useRef<HTMLButtonElement>(null);
  const typeValidation = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => typeValidation.current?.abort(), [columnEditor, spec]);
  const latest = useRef({
    ...props,
    format,
    rowHeight,
    rowFontSize,
    sizeKey,
    spec,
    overrides,
    editable,
    columnEditor,
    referencedColumns,
    sortScope,
    expanded,
  });
  latest.current = {
    ...props,
    format,
    rowHeight,
    rowFontSize,
    sizeKey,
    spec,
    overrides,
    editable,
    columnEditor,
    referencedColumns,
    sortScope,
    expanded,
  };
  const updateReferencedColumns = useCallback(
    (ids: string[]) => {
      if (!columnEditor?.anchor || latest.current.columnEditor !== columnEditor)
        return;
      setFormulaReferences((previous) => {
        if (!ids.length) return undefined;
        if (
          previous?.editor === columnEditor &&
          previous.ids.size === ids.length &&
          ids.every((id) => previous.ids.has(id))
        )
          return previous;
        return { editor: columnEditor, ids: new Set(ids) };
      });
    },
    [columnEditor],
  );
  useLayoutEffect(() => {
    const board = mountedHost?.closest(".board-workspace");
    if (!board) return;
    const closeOtherEditor = (event: Event) => {
      if ((event as CustomEvent).detail !== columnEditorOwner.current)
        setColumnEditor(undefined);
    };
    board.addEventListener(columnEditorOpened, closeOtherEditor);
    return () =>
      board.removeEventListener(columnEditorOpened, closeOtherEditor);
  }, [mountedHost]);
  const claimColumnEditor = useCallback(() => {
    // One panel per board; switching tables keeps their unsaved drafts.
    gridHost.current?.closest(".board-workspace")?.dispatchEvent(
      new CustomEvent(columnEditorOpened, {
        detail: columnEditorOwner.current,
      }),
    );
  }, []);
  const openColumnEditor = useCallback(
    (id: string | null, anchor?: HTMLButtonElement, insertAt?: InsertPosition) => {
      const current = latest.current;
      if (!current.editable) return;
      if (anchor && current.columnEditor?.anchor === anchor) {
        setColumnEditor(undefined);
        return;
      }
      const column = current.spec.columns.find((item) => item.id === id);
      if (id !== null && !column) return;
      const sourceColumn =
        anchor && column?.sourceColumnId ? column : undefined;
      if (
        (id === null || sourceColumn) &&
        current.spec.columns.length >= VISUAL_TABLE_LIMITS.columns
      )
        return;

      const api = grid.current;
      const focused = api?.getFocusedCell();
      if (focused && !focused.rowPinned) {
        const row = api?.getDisplayedRowAtIndex(focused.rowIndex)?.data;
        if (row) lastFocusedRow.current = row.id;
      }
      api?.stopEditing();
      claimColumnEditor();
      formulaTrigger.current = anchor ?? null;
      const fromToolbar = Boolean(anchor && column && !hasFormulaAction(column));
      setColumnEditor({
        id,
        anchor,
        insertAt,
        sourceColumn,
        fromToolbar,
        pickType: fromToolbar || Boolean(anchor && id === null),
      });
    },
    [claimColumnEditor],
  );
  const dismissAnchoredEditor = useCallback((anchor: HTMLButtonElement) => {
    setColumnEditor((current) =>
      current?.anchor === anchor ? undefined : current,
    );
  }, []);
  const inspectColumn = useCallback(
    (id: string) => {
      const { expanded, onInspectSettings } = latest.current;
      if (!expanded && onInspectSettings) {
        grid.current?.stopEditing();
        claimColumnEditor();
        setColumnEditor(undefined);
        onInspectSettings("columns", id);
      } else openColumnEditor(id);
    },
    [claimColumnEditor, openColumnEditor],
  );
  useLayoutEffect(() => {
    const card = mountedHost?.closest("[data-board-card-menu]");
    if (!card || !props.onInspectSettings || !editable) return;
    const editFormula = (event: Event) => {
      const id = (event as CustomEvent).detail;
      const column = latest.current.spec.columns.find((c) => c.id === id);
      if (!column || column.sourceColumnId) return;
      const active = card.ownerDocument.activeElement;
      openColumnEditor(id);
      formulaTrigger.current =
        active instanceof HTMLElement && active !== card.ownerDocument.body
          ? active
          : null;
    };
    card.addEventListener("miracle:edit-column-formula", editFormula);
    return () =>
      card.removeEventListener("miracle:edit-column-formula", editFormula);
  }, [mountedHost, props.onInspectSettings, editable, openColumnEditor]);
  const pageKey = JSON.stringify([
    spec.sourceResultSetId,
    spec.filters,
    spec.sort,
  ]);
  useEffect(() => {
    if (!pendingRow.current) setOffset(0);
  }, [pageKey]);
  useEffect(() => {
    if (!spec.columns.some((c) => c.id === filterColumn))
      setFilterColumn(spec.columns[0]?.id ?? "");
  }, [spec.columns, filterColumn]);
  useEffect(() => {
    if (
      evaluation.data &&
      !slide &&
      !evaluation.stale &&
      !pendingRow.current &&
      offset > 0 &&
      offset >= evaluation.data.totalRowCount
    )
      setOffset(
        Math.max(
          0,
          Math.floor((evaluation.data.totalRowCount - 1) / 500) * 500,
        ),
      );
  }, [evaluation.data, evaluation.stale, offset, slide]);

  // The shared edit/rename helpers already return a schema-checked copy.
  // Avoid cloning and validating the entire sheet twice on each commit.
  const commitValidated = useCallback(
    (transform: (current: VisualTableSpec) => VisualTableSpec) => {
      const current = latest.current;
      if (!current.editable || !current.onChange) return false;
      try {
        const next = transform(current.spec);
        if (equals(next, current.spec)) return true;
        recordEdit(current.spec, next);
        setRowNotice(undefined);
        // A header action may finish an in-progress cell edit in the same event.
        latest.current = { ...current, spec: next };
        current.onChange(next);
        historyTick((value) => value + 1);
        return true;
      } catch (error) {
        setRowNotice(visualTableErrorMessage(error));
        return false;
      }
    },
    [recordEdit],
  );
  const change = useCallback(
    (transform: (current: VisualTableSpec) => VisualTableSpec) =>
      commitValidated(current => visualTableSpecSchema.parse(transform(current))),
    [commitValidated],
  );
  const travel = useCallback((back: boolean) => {
    const current = latest.current;
    if (!current.editable || !current.onChange) return;
    pendingRow.current = undefined;
    if (current.columnEditor?.pickType) setColumnEditor(undefined);
    setRowNotice(undefined);
    const from = back ? history : future,
      to = back ? future : history;
    const entry = from.current.at(-1);
    if (!entry) return;
    if (!equals(current.spec, back ? entry.after : entry.before)) {
      from.current = [];
      historyTick((v) => v + 1);
      return;
    }
    from.current.pop();
    to.current.push(entry);
    current.onChange(back ? entry.before : entry.after);
    historyTick((v) => v + 1);
  }, []);
  const editCell = useCallback(
    (row: VisualTableRow, columnId: string, raw: unknown) => {
      const column = latest.current.spec.columns.find((c) => c.id === columnId);
      if (
        !column ||
        !canEditVisualTableCell(latest.current.spec, row.id, columnId)
      )
        return false;
      try {
        const value = parseSqlTableCell(raw, column.type);
        const accepted = commitValidated((current) =>
          setVisualTableCell(current, row.id, columnId, value),
        );
        // AG Grid reads the value again as it removes the editor, before
        // React renders the new spec and before the row height is measured.
        if (accepted) row.values = { ...row.values, [columnId]: value };
        return accepted;
      } catch (error) {
        setRowNotice(`«${column.name}». ${visualTableErrorMessage(error)}`);
        return false;
      }
    },
    [commitValidated],
  );
  const definitions = useCallback(() => {
    const { layout, spec } = latest.current;
    const heading = spec.headerRow !== false;
    const priorities = sortPriorities(spec.sort);
    let visibleIndex = 0;
    return spec.columns.map((column): ColDef<VisualTableRow> => {
      const options = layout?.columns?.[column.id] ?? {};
      const caption = visualTableCaption(spec, column);
      const headerFormat = latest.current.format({ kind: "headerCell", columnId: column.id });
      const cellOptions = { ...options, nullText: options.nullText ?? "" };
      const active =
        latest.current.editable &&
        latest.current.columnEditor?.id === column.id;
      const pinned =
        !options.hidden && visibleIndex++ < (layout?.frozenColumns ?? 0);
      const override = (rowId: string) => {
        const entry = latest.current.overrides.get(column.id);
        return entry?.rows.has(rowId) ? entry : undefined;
      };
      return {
        colId: column.id,
        headerName: column.name,
        headerComponent: SqlTableHeader,
        context: {
          // Keep the same line breaks when a handwritten cell leaves edit mode.
          measureValues: !(
            layout?.wrap && column.type === "text" &&
            !spec.sourceResultSetId && !column.formula
          ),
          getMeasureFormat: () => {
            const { spec, format } = latest.current;
            if (!spec.formatting?.length) return;
            return (data: VisualTableRow) =>
              format({ kind: "cell", columnId: column.id, rowId: data.id });
          },
        },
        headerComponentParams: {
          register: (header: SqlTableHeader) =>
            headers.current.set(column.id, header),
          unregister: (header: SqlTableHeader) => {
            if (headers.current.get(column.id) === header)
              headers.current.delete(column.id);
          },
          definition: column,
          editable: latest.current.editable,
          plain: !heading,
          manualCaption: !heading && !spec.sourceResultSetId ? caption : undefined,
          sortable: heading && (latest.current.editable || latest.current.allowReaderSort),
          reserveActions: heading && Boolean(latest.current.presentationBackground),
          // Captions share a left edge by default, independently of cell types.
          align: headerFormat.textAlign ?? (!heading
            ? options.align ?? layout?.appearance?.rowAlign
            : layout?.appearance?.headerAlign ?? options.align),
          format: headerFormat,
          referenced:
            !active && latest.current.referencedColumns?.has(column.id),
          order: priorities.get(column.id),
          selected: active && !latest.current.columnEditor?.anchor,
          actionSelected:
            active && Boolean(latest.current.columnEditor?.anchor),
          formulaDisabled:
            Boolean(column.sourceColumnId) &&
            spec.columns.length >= VISUAL_TABLE_LIMITS.columns,
          openEditor: () => inspectColumn(column.id),
          rename: (name: string) =>
            commitValidated((current) => renameVisualTableColumn(current, column.id, name)),
          openAction: heading && hasFormulaAction(column)
            ? (anchor: HTMLButtonElement) => openColumnEditor(column.id, anchor)
            : undefined,
          sort: () => {
            const current = latest.current;
            const sort = cycleSort(current.spec.sort, {
              columnId: column.id,
              direction: "asc",
              ...(current.layout?.columns?.[column.id]?.dataType === "date" && { semanticType: "date" as const }),
            });
            if (current.editable) change((table) => ({ ...table, sort }));
            else if (current.allowReaderSort)
              setReaderSort({ scope: current.sortScope, sort });
          },
        },
        width: visualTableColumnWidth(column),
        flex: column.width === undefined ? 1 : 0,
        minWidth: tableColumnWidths.visual.min,
        autoHeaderHeight: true,
        hide: options.hidden ?? false,
        pinned: pinned ? "left" : null,
        wrapText: Boolean(layout?.wrap),
        autoHeight: Boolean(layout?.wrap),
        valueGetter: (params) => params.data?.values[column.id],
        valueFormatter: ({ value, node }) =>
          node?.rowPinned && column.summary === "count"
            ? String(value ?? "")
            : node?.rowPinned && (!column.summary || column.summary === "none")
              ? (value ?? "")
              : formatVisualTableCell(value ?? null, column, cellOptions),
        cellStyle: ({ value, node, data }) => {
          const base = tableGridCellStyle(
            value ?? null,
            column,
            options,
            column.type === "number",
            node.rowPinned ? undefined : ranges.current?.[column.id],
          );
          if (!data) return base;
          return formatGridCell(base, latest.current.format(node.rowPinned ? wholeTable : {
            kind: "cell", columnId: column.id, rowId: data.id,
          }));
        },
        cellDataType: false,
        ...(column.type === "boolean"
          ? {
              cellEditor: "agCheckboxCellEditor",
              cellRendererSelector: ({ node, value }) =>
                node.rowPinned || !showsTableCheckbox(value, options)
                  ? undefined
                  : { component: "agCheckboxCellRenderer" },
              // The checkbox renderer handles Space. Do not start a second edit.
              suppressKeyboardEvent: ({ event }) => event.key === " ",
            }
          : column.type === "text"
            ? {
                cellEditor: SqlTableTextEditor,
                cellEditorParams: ({ data }: { data: VisualTableRow }) => ({
                  align: latest.current.format({ kind: "cell", columnId: column.id, rowId: data.id }).textAlign ?? options.align,
                }),
              }
            : { cellEditor: "agTextCellEditor" }),
        cellClass: (params) =>
          [
            column.type === "text" ? "sql-table-text" : "",
            column.type === "number" ? "sql-table-numeric" : "",
            params.data &&
            !params.node?.rowPinned &&
            isVisualTableSourceCell(
              latest.current.spec,
              params.data.id,
              column.id,
            )
              ? "sql-table-source-cell"
              : "",
          ]
            .filter(Boolean)
            .join(" "),
        cellClassRules: {
          "sql-table-overridden": ({ data, node }) =>
            !!data && !node.rowPinned && Boolean(override(data.id)),
          "sql-table-column-active": () =>
            latest.current.editable &&
            latest.current.columnEditor?.id === column.id,
          "sql-table-column-reference": () =>
            latest.current.columnEditor?.id !== column.id &&
            Boolean(latest.current.referencedColumns?.has(column.id)),
        },
        tooltipValueGetter: ({ data, node }) => {
          if (!data || node?.rowPinned) return;
          const edit = override(data.id);
          if (edit?.formula)
            return latest.current.editable
              ? "Значение введено вручную. Выберите «Вернуть формулу» для этой ячейки."
              : "Значение введено вручную вместо результата формулы.";
          if (edit) return "Локальная правка таблицы";
        },
      };
    });
  }, [change, commitValidated, inspectColumn, openColumnEditor]);
  const columnKey = JSON.stringify([
    spec.columns,
    spec.sort,
    headerRow,
    displayed?.appearance?.headerAlign,
    spec.columns.map(({ id }) => format({ kind: "headerCell", columnId: id })),
    editable,
    allowReaderSort,
    editingColumn,
    Boolean(columnEditor?.anchor),
    [...(referencedColumns ?? [])],
  ]);
  const structureKey = JSON.stringify([
    spec.columns.map((column) => [column.id, column.type, column.summary]),
    layout?.frozenColumns,
    layout?.wrap,
    spec.columns.map((column) => {
      const { label, width, summary, ...appearance } =
        layout?.columns?.[column.id] ?? {};
      return appearance;
    }),
  ]);
  const previousEditable = useRef(editable);
  const minimumRowHeight = useCallback((node: IRowNode<VisualTableRow>) => {
    const current = latest.current;
    let height = current.rowHeight;
    if (!node.data || !current.sizeKey) return height;
    if (node.rowPinned) {
      const { fontSize, lineHeight } = current.format(wholeTable);
      return tableTextHeight(fontSize ?? current.rowFontSize, height, lineHeight);
    }
    for (const { id } of current.spec.columns) {
      if (current.layout?.columns?.[id]?.hidden) continue;
      const { fontSize, lineHeight } = current.format({ kind: "cell", rowId: node.data.id, columnId: id });
      if (fontSize || lineHeight)
        height = tableTextHeight(fontSize ?? current.rowFontSize, height, lineHeight);
    }
    return height;
  }, []);
  useLayoutEffect(() => {
    if (!mountedHost || mountedHost !== gridHost.current) return;
    const api = createGrid<VisualTableRow>(mountedHost, {
      ...boardTableGridOptions,
      // The canvas bounds the viewport of long tables in tableRowWindow.
      // At low zoom more than AG Grid's default 500 rows can fit on screen.
      suppressMaxRenderedRowRestriction: true,
      localeText: {
        ...boardTableGridOptions.localeText,
        ariaToggleCellValue: "Нажмите пробел, чтобы изменить значение",
        ariaChecked: "Да",
        ariaUnchecked: "Нет",
        ariaIndeterminate: "Нет значения",
      },
      columnDefs: definitions(),
      // ARIA column counts include hidden source fields. Keep the actual
      // displayed set separate from the virtualized headers in the DOM.
      onDisplayedColumnsChanged: ({ api }) => {
        mountedHost.dataset.visibleColumnCount = String(
          api.getAllDisplayedColumns().length,
        );
      },
      rowData: [],
      // The grid cannot distinguish an empty result from a pending request.
      suppressOverlays: ["noRows"],
      getRowId: (p) => p.data.id,
      defaultColDef: {
        maxWidth: mountedHost.closest("[data-board-table-card]")
          ? undefined
          : tableColumnWidths.visual.max,
        editable: (p) =>
          Boolean(
            latest.current.editable &&
            !p.node.rowPinned &&
            p.data &&
            canEditVisualTableCell(
              latest.current.spec,
              p.data.id,
              p.column.getColId(),
            ),
          ),
        valueSetter: ({ data, node, column, newValue }) =>
          !node?.rowPinned && editCell(data, column.getColId(), newValue),
        resizable: true,
        sortable: false,
        suppressMovable: true,
        suppressHeaderMenuButton: true,
        suppressHeaderKeyboardEvent: ({ column, event }) =>
          headers.current.get(column.getUniqueId())?.handleKeyboard(event) ??
          false,
      },
      stopEditingWhenCellsLoseFocus: true,
      onCellFocused: (event) => {
        // AG Grid queues these notifications. A completed drag can clear
        // focus before the anchor's event arrives. Ignore stale positions.
        const columnId =
          typeof event.column === "string"
            ? event.column
            : event.column?.getColId();
        const focused = grid.current?.getFocusedCell();
        if (event.rowIndex !== (focused?.rowIndex ?? null) ||
            columnId !== focused?.column.getColId() ||
            (event.rowPinned ?? null) !== (focused?.rowPinned ?? null)) return;
        const rowId =
          event.rowIndex == null || event.rowPinned
            ? undefined
            : grid.current?.getDisplayedRowAtIndex(event.rowIndex)?.data?.id;
        if (rowId) lastFocusedRow.current = rowId;
        setSelectedCell(rowId && columnId ? { rowId, columnId } : undefined);
        if (rowId && columnId && !gesture.current.dragging && (latest.current.formattingActive || latest.current.expanded))
          setFormatTarget({ kind: "cell", rowId, columnId });
      },
      onColumnResized: (event) => {
        if (!latest.current.editable) return;
        const widths = userResizedColumnWidths(event, tableColumnWidths.visual);
        if (!widths.size) return;
        change((current) => ({
          ...current,
          columns: current.columns.map((column) =>
            widths.has(column.id)
              ? { ...column, width: widths.get(column.id) }
              : column,
          ),
        }));
      },
    });
    // AG Grid clears aria-sort after creating custom headers because we sort
    // outside the grid. Restore it only on the mounted sortable headers.
    for (const [id, header] of headers.current) {
      const options = api.getColumn(id)?.getColDef().headerComponentParams as SqlTableHeaderOptions | undefined;
      if (options?.sortable) header.update(options);
    }
    const unregisterSize = registerBoardTableGrid(mountedHost, api);
    const unbindResize = bindBodyColumnResize(mountedHost, api, () =>
      latest.current.editable && (latest.current.formattingActive || latest.current.expanded),
    );
    mountedHost.dataset.visibleColumnCount = String(
      api.getAllDisplayedColumns().length,
    );
    grid.current = api;
    installed.current = { structureKey, columnKey, hasData: false };
    return () => {
      unbindResize();
      unregisterSize();
      grid.current = undefined;
      api.destroy();
    };
  }, [mountedHost, presentationBackground, definitions, editCell, change, minimumRowHeight]);
  useLayoutEffect(() => {
    if (mountedHost && grid.current && layout?.wrap)
      return observeWrappedRows(mountedHost, grid.current, minimumRowHeight);
  }, [mountedHost, layout?.wrap, presentationBackground, definitions, editCell, change, minimumRowHeight]);
  useLayoutEffect(() => {
    const api = grid.current;
    if (!api) return;
    const editingChanged = previousEditable.current !== editable;
    previousEditable.current = editable;
    // createGrid already installed the current definitions on a new host.
    if (installed.current.structureKey !== structureKey) {
      api.setGridOption("columnDefs", definitions());
      api.refreshCells({ force: true });
      installed.current.structureKey = structureKey;
    } else if (installed.current.columnKey !== columnKey) {
      // Replacing columnDefs (or refreshHeader) re-enters AG Grid's focus restoration.
      // Update live inputs in place; keep virtualized headers' future params current too.
      for (const definition of definitions()) {
        const id = definition.colId!;
        const column = api.getColumn(id);
        if (!column) continue;
        const current = column.getColDef();
        current.headerName = definition.headerName;
        current.context = definition.context;
        current.headerComponentParams = definition.headerComponentParams;
        headers.current
          .get(id)
          ?.update(definition.headerComponentParams as SqlTableHeaderOptions);
        const width = latest.current.spec.columns.find(
          (item) => item.id === id,
        )?.width;
        syncColumnWidth(api, column, width);
      }
      // Release the previous minimum before paint, in the same layout pass
      // as the columns. Waiting for the next resize frame delays the right edge.
      if (mountedHost?.dataset.tableScrollable === "false") {
        const article = mountedHost.closest<HTMLElement>("article[data-canvas-table]");
        if (article) syncTableMinimumWidth(article, mountedHost, api);
      }
      // Selecting a slide table changes permissions, not data or flex
      // weights. Only checkbox renderers cache their disabled state.
      if (editingChanged) {
        const checkboxes = latest.current.spec.columns
          .filter((column) => column.type === "boolean")
          .map((column) => column.id);
        if (checkboxes.length)
          api.refreshCells({
            columns: checkboxes,
            force: true,
            suppressFlash: true,
          });
      }
    }
    installed.current.columnKey = columnKey;
    if (focusColumn.current) {
      const id = focusColumn.current;
      focusColumn.current = undefined;
      if (formulaTrigger.current?.isConnected) {
        formulaTrigger.current.focus({ preventScroll: true });
        formulaTrigger.current = null;
        return;
      }
      grid.current?.ensureColumnVisible(id);
      queueMicrotask(() =>
        gridHost.current
          ?.querySelector<HTMLElement>(`[data-column-name="${CSS.escape(id)}"]`)
          ?.focus(),
      );
    }
  }, [columnKey, structureKey, mountedHost, definitions, editable]);
  useLayoutEffect(() => {
    const active = editable ? editingColumn : undefined;
    const next = [...(referencedColumns ?? [])];
    if (active) next.push(active);
    const columns = [...new Set([...markedColumns.current, ...next])];
    markedColumns.current = next;
    if (columns.length)
      grid.current?.refreshCells({ columns, suppressFlash: true });
  }, [editingColumn, editable, mountedHost, referencedColumns]);
  // A getRowHeight callback makes AG Grid estimate offscreen rows using
  // the theme's height. Keep the exact rowHeight for uniform tables.
  const variableHeight = Boolean(layout?.wrap || sizeKey);
  useLayoutEffect(() => {
    grid.current?.updateGridOptions({
      headerHeight, rowHeight,
      getRowHeight: variableHeight
        ? ({ node }) => liveTableRowHeight(node, minimumRowHeight(node), Boolean(latest.current.layout?.wrap))
        : undefined,
    });
  }, [mountedHost, presentationBackground, headerRow, headerHeight, rowHeight, variableHeight, minimumRowHeight]);
  useLayoutEffect(() => {
    grid.current?.refreshCells({ force: true, suppressFlash: true });
  }, [format]);
  useLayoutEffect(() => {
    grid.current?.resetRowHeights();
  }, [sizeKey, rowFontSize]);
  const canvasScroll = canvas ? scrollable : undefined;
  const compactScroll = canvasScroll === true && !slide && !presentationBackground;
  // Apply the buffer before AG Grid renders the first page. A theme change
  // remeasures the scrollbar gutter without replacing the active grid.
  useLayoutEffect(() => {
    grid.current?.updateGridOptions({
      theme: canvasScroll === false ? fixedTableTheme : boardTableGridOptions.theme,
      suppressHorizontalScroll: canvasScroll === false,
      rowBuffer: compactScroll ? 2 : undefined,
    });
  }, [mountedHost, canvasScroll, compactScroll]);
  const pendingEdits = evaluation.stale && !evaluation.error ? spec.edits : undefined;
  useLayoutEffect(() => {
    const data = evaluation.data;
    const hadData = installed.current.hasData;
    // A fresh grid is already empty. Still clear a previous result on source changes.
    if (!grid.current || (!data && !hadData)) return;
    installed.current.hasData = Boolean(data);
    // Keep the last successful result immutable for errors and undo. Only
    // the grid owns these row objects, with cell values copied on write.
    const rows = data?.rows ?? [];
    const page = slide?.limit !== undefined ? rows.slice(0, slide.limit) : rows;
    const rowData = page.map(row => ({ ...row }));
    if (pendingEdits?.length) {
      const byId = new Map(rowData.map((row, i) => [row.id, i]));
      for (const { rowId, columnId, value } of pendingEdits) {
        const i = byId.get(rowId);
        if (i === undefined || rowData[i].values[columnId] === value) continue;
        if (rowData[i].values === page[i].values)
          rowData[i].values = { ...page[i].values };
        rowData[i].values[columnId] = value;
      }
    }
    grid.current.updateGridOptions({
      rowData,
      activeOverlay: data?.rows.length === 0 ? "agNoRowsOverlay" : undefined,
    });
    if (data && Object.keys(data.summaries).length) {
      const values = { ...data.summaries };
      const label = spec.columns.find(
        (c) =>
          !layout?.columns?.[c.id]?.hidden &&
          (c.summary === undefined || c.summary === "none"),
      );
      if (label) values[label.id] = "Итого";
      grid.current.setGridOption("pinnedBottomRowData", [{ id: "__visual_totals__", values }]);
    } else if (hadData) grid.current.setGridOption("pinnedBottomRowData", []);
    // Only existing cells can retain stale formatting across evaluations.
    if (hadData) grid.current.refreshCells({ force: true, suppressFlash: true });
    const newRow = pendingRow.current;
    if (data && !evaluation.stale && newRow) {
      const index = data.rows.findIndex((row) => row.id === newRow);
      if (index >= 0) {
        const column = latest.current.spec.columns.find(
          (c) =>
            !layout?.columns?.[c.id]?.hidden &&
            canEditVisualTableCell(latest.current.spec, newRow, c.id),
        );
        pendingRow.current = undefined;
        const api = grid.current;
        if (column && mountedHost && api) {
          api.ensureIndexVisible(index);
          api.setFocusedCell(index, column.id);
          api.startEditingCell({
            rowIndex: index,
            colKey: column.id,
          });
        }
      }
    }
  }, [evaluation.data, evaluation.stale, pendingEdits, mountedHost, structureKey, slide?.limit]);
  useSlideTableMeasure(
    expanded ? null : mountedHost,
    evaluation.stale || evaluation.error ? undefined : evaluation.data?.totalRowCount,
    displayed,
    scrollable,
  );

  // Slide headers reserve the same controls inside and outside edit mode.
  const reserveActions = headerRow && Boolean(presentationBackground || editable);
  const widthKey = useMemo(() => JSON.stringify([
    spec.columns.map((column) => [
      visualTableCaption(spec, column), column.width, reserveActions && hasFormulaAction(column),
    ]),
    spec.sort,
    displayed?.appearance,
    sizeKey,
    fontKey,
    reserveActions || (headerRow && allowReaderSort),
  ]), [spec, displayed?.appearance, sizeKey, fontKey, reserveActions, headerRow, allowReaderSort]);
  useEffect(() => {
    if (mountedHost && grid.current)
      return observeTableColumnWidths(
        mountedHost,
        grid.current,
        tableColumnWidths.visual.max,
      );
  }, [
    mountedHost,
    presentationBackground,
    evaluation.data,
    structureKey,
    widthKey,
    scrollable,
  ]);

  const openNewColumnMenu = () => {
    const anchor = addColumnTrigger.current;
    if (anchor) openColumnEditor(null, anchor);
  };
  const manualColumn =
    columnEditor?.pickType && editable
      ? spec.columns.find(
          (column) =>
            column.id === columnEditor.id &&
            !column.sourceColumnId &&
            !column.formula,
        )
      : undefined;
  const closeTypeMenu = () => {
    setColumnEditor(undefined);
    columnEditor?.anchor?.focus({ preventScroll: true });
    formulaTrigger.current = null;
  };
  const selectColumnType = async (type: VisualTableColumn["type"]) => {
    if (columnEditor?.id === null) {
      addManualColumn(type, columnEditor.insertAt);
      return;
    }
    if (!manualColumn) return;
    typeValidation.current?.abort();
    if (type === manualColumn.type) return closeTypeMenu();
    const { id, summary } = manualColumn;
    const next = {
      ...manualColumn,
      type,
      ...(type !== "number" && (summary === "sum" || summary === "avg")
        ? { summary: undefined }
        : {}),
    };
    const candidate = {
      ...spec,
      columns: spec.columns.map((column) => (column.id === id ? next : column)),
    };
    // Validate existing values (including hidden edits) and dependent formulas.
    const validated = visualTableSpecSchema.safeParse(candidate);
    if (!validated.success) {
      const hint =
        type === "boolean"
          ? "Допустимы 0 и 1, true и false, да и нет или пустые ячейки."
          : "Проверьте значения в ячейках.";
      setRowNotice(
        `Не удалось поменять тип столбца «${manualColumn.name}» на «${columnTypes[type].label}». ${hint}`,
      );
      return closeTypeMenu();
    }
    const controller = new AbortController();
    typeValidation.current = controller;
    try {
      await evaluateVisualTable(
        { table: validated.data, offset: 0, limit: 1, validateAll: true },
        controller.signal,
      );
    } catch (error) {
      if (controller.signal.aborted) return;
      setRowNotice(`«${manualColumn.name}». ${visualTableErrorMessage(error)}`);
      return closeTypeMenu();
    }
    if (
      controller.signal.aborted ||
      latest.current.columnEditor !== columnEditor ||
      latest.current.spec !== spec
    )
      return;
    if (commitValidated(() => validated.data)) {
      const draft = columnDrafts.current.get(columnDraftKey);
      if (draft) columnDrafts.current.set(columnDraftKey, { ...draft, type });
    }
    closeTypeMenu();
  };
  const addManualColumn = (type: VisualTableColumn["type"], insertAt?: InsertPosition) => {
    grid.current?.stopEditing();
    saveColumn(
      { id: crypto.randomUUID(), name: nextColumnName(spec), type },
      { id: null, pickType: true, insertAt },
    );
  };
  const saveColumn = (column: VisualTableColumn, editor = columnEditor) => {
    const saved = change((current) => {
      const columns = [...current.columns];
      const existing = columns.findIndex((c) => c.id === column.id);
      if (existing < 0 && !current.sourceResultSetId && column.name === nextColumnName(current))
        column = { ...column, autoName: true };
      const target = editor?.insertAt;
      if (existing >= 0) columns[existing] = column;
      else if (target) {
        const index = columns.findIndex((c) => c.id === target.id);
        if (index < 0) throw new Error("Соседний столбец удалён.");
        columns.splice(index + Number(target.side === "after"), 0, column);
      } else columns.push(column);
      focusColumn.current = column.id;
      return {
        ...current,
        columns: rebindVisualTableColumns(current.columns, columns),
      };
    });
    if (saved) {
      if (editor?.id === null) formulaTrigger.current = null;
      if (editor?.pickType) {
        // A new manual column can take the name of a suspended formula draft.
        const key = draftKey(null);
        const draft = columnDrafts.current.get(key);
        if (draft?.name === column.name)
          columnDrafts.current.set(key, {
            ...draft,
            name: nextColumnName(latest.current.spec),
          });
      } else columnDrafts.current.delete(columnDraftKey);
      setColumnEditor(undefined);
    } else {
      focusColumn.current = undefined;
    }
  };
  const removeColumn = (columnId: string) => {
    grid.current?.stopEditing();
    const removed = change((current) => {
      const reason = columnRemovalHint(current.columns, columnId, latest.current.layout);
      if (reason) throw new Error(reason);
      return {
        ...current,
        columns: current.columns.filter((c) => c.id !== columnId),
        rows: current.rows?.map((row) => ({
          ...row,
          values: Object.fromEntries(
            Object.entries(row.values).filter(([id]) => id !== columnId),
          ),
        })),
        edits: current.edits.filter((edit) => edit.columnId !== columnId),
        filters: current.filters?.filter(
          (filter) => filter.columnId !== columnId,
        ),
        sort: packSort(sortKeys(current.sort).filter(key => key.columnId !== columnId)),
      };
    });
    if (removed) {
      columnDrafts.current.delete(draftKey(columnId));
      if (latest.current.columnEditor?.id === columnId) {
        formulaTrigger.current = null;
        setColumnEditor(undefined);
      }
    }
    return removed;
  };
  const addRow = (position?: InsertPosition) => {
    if (!evaluation.data || evaluation.busy || evaluation.stale) return;
    grid.current?.stopEditing();
    const id = crypto.randomUUID();
    const resetView = Boolean(spec.filters?.length || spec.sort);
    const { sourceRowCount, rows } = evaluation.data;
    // Both sides of a divider must identify the same neighbour when clearing
    // a filter or sort separates the two rows in the original order.
    const previous = resetView && position?.side === "before"
      ? rows[rows.findIndex((row) => row.id === position.id) - 1]
      : undefined;
    const anchor = previous
      ? { rowId: previous.id, side: "after" as const }
      : position && { rowId: position.id, side: position.side };
    let index = sourceRowCount;
    pendingRow.current = id;
    const added = change((current) => {
      const inserted = insertVisualTableRow(current, id, sourceRowCount, anchor);
      index = inserted.index;
      return { ...inserted.table, filters: undefined, sort: undefined };
    });
    if (!added) {
      pendingRow.current = undefined;
      return;
    }
    setOffset(allRows ? 0 : Math.floor(index / 500) * 500);
    setRowNotice(
      resetView
        ? "Фильтры и сортировка сняты, чтобы показать новую строку. Отмена восстановит их."
        : undefined,
    );
  };
  const removeRow = (rowId: string) => {
    grid.current?.stopEditing();
    change((current) => current.rows?.some(row => row.id === rowId) ? {
      ...current,
      rows: current.rows.filter(row => row.id !== rowId),
      edits: current.edits.filter(edit => edit.rowId !== rowId),
    } : current);
  };
  const keydown = (event: KeyboardEvent) => {
    const contextualKey =
      event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
    const input = (event.target as HTMLElement).closest(
      "input,textarea,select,[role=combobox],[contenteditable=true]",
    );
    if (contextualKey && boardCard && !expanded && !input) return;
    event.stopPropagation();
    if (!editable || event.defaultPrevented || input) return;
    if (event.key === "Escape" && formatTarget) {
      event.preventDefault();
      clearCellSelection();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      travel(!event.shiftKey);
    }
    if (event.ctrlKey && event.key.toLowerCase() === "y") {
      event.preventDefault();
      travel(false);
    }
  };
  const clipboard = (event: ClipboardEvent, paste = false) => {
    event.stopPropagation();
    if (
      (event.target as HTMLElement).closest(
        "input,textarea,[role=combobox],[role=listbox],[contenteditable=true]",
      )
    )
      return;
    const focused = grid.current?.getFocusedCell();
    if (!focused || focused.rowPinned) return;
    const node = grid.current?.getDisplayedRowAtIndex(focused.rowIndex);
    if (!node?.data) return;
    const id = focused.column.getColId();
    if (paste) {
      if (editable) {
        event.preventDefault();
        node.setDataValue(id, event.clipboardData.getData("text/plain"));
      }
    } else if (!window.getSelection()?.toString()) {
      event.preventDefault();
      event.clipboardData.setData("text/plain", String(node.data.values[id] ?? ""));
    }
  };
  const canUndo =
    editable &&
    Boolean(history.current.length) &&
    equals(spec, history.current.at(-1)?.after);
  const canRedo =
    editable &&
    Boolean(future.current.length) &&
    equals(spec, future.current.at(-1)?.before);
  const canAddColumn = spec.columns.length < VISUAL_TABLE_LIMITS.columns;
  const canAddRow =
    (spec.rows?.length ?? 0) < VISUAL_TABLE_LIMITS.manualRows &&
    !!evaluation.data &&
    !evaluation.busy &&
    !evaluation.stale;
  const canRemoveRow =
    !!selectedRow && spec.rows?.some((row) => row.id === selectedRow);
  const selectedEdits = selectedCell && overrides.get(selectedCell.columnId);
  const canRestoreFormula =
    editable &&
    selectedCell &&
    selectedEdits?.formula &&
    selectedEdits.rows.has(selectedCell.rowId) &&
    evaluation.data?.rows.some((row) => row.id === selectedCell.rowId);
  const restoreFormula = () => {
    if (!selectedCell || !canRestoreFormula) return;
    const { rowId, columnId } = selectedCell;
    grid.current?.stopEditing();
    change((current) => {
      if (!current.columns.some((c) => c.id === columnId && c.formula?.trim()))
        return current;
      return {
        ...current,
        edits: current.edits.filter(
          (edit) => edit.rowId !== rowId || edit.columnId !== columnId,
        ),
      };
    });
  };
  const expand = () => {
    grid.current?.stopEditing();
    claimColumnEditor();
    if (columnEditor?.anchor) setColumnEditor(undefined);
    setExpanded(true);
  };
  const toggleFilters = () => setShowFilters((shown) => !shown);
  const filterType = spec.columns.find((c) => c.id === filterColumn)?.type;
  const filterNeedsValue = filterOp !== "isNull" && filterOp !== "notNull";
  const numberFilter =
    filterNeedsValue && filterOp !== "contains" && filterType === "number";
  const booleanFilter =
    filterNeedsValue && filterOp !== "contains" && filterType === "boolean";
  const filterArgument = numberFilter
    ? filterValue.trim().replace(",", ".")
    : booleanFilter
      ? String(visualTableBoolean(filterValue) ?? "")
      : filterValue;
  const canAddFilter =
    Boolean(filterType) &&
    (spec.filters?.length ?? 0) < VISUAL_TABLE_LIMITS.filters &&
    (!numberFilter || isVisualTableDecimalInput(filterArgument)) &&
    (!booleanFilter || ["true", "false"].includes(filterArgument));
  const toggleSql = () => setShowSql((shown) => !shown);
  const copyDisabled =
    !evaluation.data || evaluation.busy || evaluation.stale || copying;
  async function copyMarkdown() {
    if (!evaluation.data || copyDisabled) return;
    setCopying(true);
    try {
      await writeClipboardText(
        visualTableMarkdown(spec, evaluation.data, layout),
      );
      if (boardCard)
        setRowNotice((notice) => (notice === copyError ? undefined : notice));
      else setRowNotice("Скопировано в Markdown");
    } catch {
      setRowNotice(copyError);
    } finally {
      setCopying(false);
    }
  }
  const columnMenu = (id: string): BoardColumnMenu | undefined => {
    const column = spec.columns.find((item) => item.id === id);
    if (!column || !editable || expanded || presentationBackground) return;
    const items: BoardTableMenuItem[] = [
      {
        label: "Переименовать",
        icon: PencilSimple,
        onSelect: () => headers.current.get(id)?.startRename(),
      },
      {
        label: "Настройки столбца",
        icon: SlidersHorizontal,
        onSelect: () => inspectColumn(id),
      },
    ];
    const lastVisible = lastVisibleColumn(spec.columns, id, layout);
    if (props.onHideColumn)
      items.push({
        label: "Скрыть столбец",
        icon: EyeSlash,
        disabled: lastVisible,
        onSelect: () => {
          grid.current?.stopEditing();
          const current = latest.current;
          if (current.editable && !lastVisibleColumn(current.spec.columns, id, current.layout))
            current.onHideColumn?.(id);
        },
      });
    const hint = lastVisible
      ? "Оставьте хотя бы один видимый столбец."
      : !column.sourceColumnId
        ? columnRemovalHint(spec.columns, id, layout)
        : undefined;
    if (!column.sourceColumnId)
      items.push({
        label: "Удалить столбец",
        danger: true,
        disabled: !!hint,
        onSelect: () => removeColumn(id),
      });
    return { name: column.name, items, hint };
  };
  const menuItems: BoardTableMenuItem[] = [];
  if ((!presentationBackground || editable) && !expanded) {
    menuItems.push({ label: "Развернуть таблицу", icon: ArrowsOut, onSelect: expand });
    if (editable) {
      if (!presentationBackground) {
        menuItems.push(
          { label: "Добавить строку", icon: Plus, disabled: !canAddRow, onSelect: () => addRow() },
          {
            label: "Добавить столбец",
            icon: Plus,
            disabled: !canAddColumn,
            children: [
              ...(["text", "number", "boolean"] as const).map((type) => ({
                label: columnTypes[type].label,
                icon: columnTypes[type].icon,
                onSelect: () => addManualColumn(type),
              })),
              { label: "Формула", icon: FunctionIcon, onSelect: () => openColumnEditor(null) },
            ],
          },
        );
      }
      const selectedCellMenu = formattingActive && formatTarget?.kind === "cell" &&
        menuCell?.rowId === formatTarget.rowId && menuCell.columnId === formatTarget.columnId &&
        selectedCell?.rowId === formatTarget.rowId && selectedCell.columnId === formatTarget.columnId;
      if (selectedCellMenu && canRestoreFormula)
        menuItems.push({ label: "Вернуть формулу", icon: ArrowCounterClockwise, onSelect: restoreFormula });
      menuItems.push({
        label: "Фильтры таблицы",
        icon: Funnel,
        onSelect: props.onInspectSettings
          ? () => {
              setColumnEditor(undefined);
              claimColumnEditor();
              props.onInspectSettings!("data");
            }
          : toggleFilters,
        checked: props.onInspectSettings ? undefined : showFilters,
      });
      if (canUndo)
        menuItems.push({
          label: "Отменить изменение таблицы",
          icon: ArrowCounterClockwise,
          onSelect: () => travel(true),
        });
      if (canRedo)
        menuItems.push({
          label: "Повторить изменение таблицы",
          icon: ArrowClockwise,
          onSelect: () => travel(false),
        });
    }
    menuItems.push({
      label: "Ещё",
      icon: DotsThree,
      children: [
        {
          label: "Скопировать таблицу в Markdown",
          icon: Copy,
          disabled: copyDisabled,
          onSelect: copyMarkdown,
        },
        {
          label: "Показать SQL таблицы",
          icon: Code,
          onSelect: toggleSql,
          checked: showSql,
        },
      ],
    });
  }
  // Discard a selection if a filter, sort or page change breaks its rectangle.
  const rangeVisible = formatTarget?.kind !== "range" || (
    (!formatTarget.includeHeader || !headerRow) &&
    containsSequence(spec.columns.filter(({ id }) => !layout?.columns?.[id]?.hidden), formatTarget.columnIds) &&
    containsSequence(evaluation.data?.rows.slice(0, slide?.limit) ?? [], formatTarget.rowIds, formatTarget.includeHeader)
  );
  useLayoutEffect(() => {
    if (!rangeVisible) setFormatTarget(undefined);
  }, [rangeVisible]);
  const formatColumn = formatTarget && "columnId" in formatTarget
    ? spec.columns.find(({ id }) => id === formatTarget.columnId && !layout?.columns?.[id]?.hidden)
    : undefined;
  const activeFormat = formattingActive && rangeVisible && formatTarget &&
    (!("columnId" in formatTarget) || formatColumn) &&
    (!("rowId" in formatTarget) || evaluation.data?.rows.some(({ id }) => id === formatTarget.rowId))
    ? formatTarget : undefined;

  // Resolve the selection when the menu opens. AG Grid may clear or move
  // its focus while the user is choosing a command in the submenu.
  const menuTarget = (target: Element): BoardTableMenuTarget | undefined => {
    const cell = mountedHost?.contains(target) ? formatCellAt(target) : undefined;
    setMenuCell(cell?.kind === "cell" ? cell : undefined);
    if (!cell && target !== mountedHost) return;
    const axes = activeFormat && tableMenuAxes(activeFormat, cell);
    if (cell?.kind === "headerCell" && headerRow && !presentationBackground &&
        (!axes || activeFormat?.kind === "headerCell"))
      return { columnMenu: columnMenu(cell.columnId) };
    if (!axes) return;
    const { rowId, columnId, firstRow } = axes;
    const removals: BoardTableMenuItem[] = [];
    if (rowId && spec.rows?.some(row => row.id === rowId))
      removals.push({ label: "Строку", danger: true, onSelect: () => removeRow(rowId) });
    if (firstRow && !headerRow && offset === 0 && !evaluation.stale && removePlainFirstRow(spec))
      removals.push({
        label: "Строку", danger: true,
        onSelect: () => {
          grid.current?.stopEditing();
          commitValidated(current => removePlainFirstRow(current) ?? current);
        },
      });
    if (columnId && !columnRemovalHint(spec.columns, columnId, layout))
      removals.push({ label: "Столбец", danger: true, onSelect: () => removeColumn(columnId) });
    return { removals };
  };
  const boardCard = useBoardTableMenu(menuItems, formattingActive && !expanded ? menuTarget : undefined);
  const inlineControls = !boardCard || expanded;
  const showEdgeButtons = inlineControls || !!presentationBackground;
  // The first click selects the card. Only an inner selection consumes Escape
  // before the canvas and handles cell keyboard shortcuts.
  const toolbarTarget = activeFormat ?? (formattingActive && boardCard && !expanded ? wholeTable : undefined);
  const hasCanvasSelection = boardCard && !expanded && !!activeFormat;
  useLayoutEffect(() => {
    if (!clearTableSelection || !hasCanvasSelection) return;
    clearTableSelection.current = clearCellSelection;
    return () => {
      if (clearTableSelection.current === clearCellSelection) clearTableSelection.current = null;
    };
  }, [clearTableSelection, hasCanvasSelection, clearCellSelection]);
  const typeColumn = activeFormat && formatColumn && !hasFormulaAction(formatColumn)
    ? formatColumn : undefined;
  useLayoutEffect(() => {
    if (columnEditor?.fromToolbar && columnEditor.id !== typeColumn?.id)
      setColumnEditor(undefined);
  }, [columnEditor, typeColumn?.id]);
  const headerFormatActive = activeFormat?.kind === "header" || activeFormat?.kind === "headerCell" ||
    (activeFormat?.kind === "range" && activeFormat.includeHeader && !activeFormat.rowIds.length);
  const tableOption = toolbarTarget?.kind === "table" ? "scrollable"
    : headerFormatActive ? "headerRow" : undefined;
  const appearance = displayed?.appearance;
  const fontFamily = useBoardFont("table", headerFormatActive ? appearance?.headerFontFamily : appearance?.rowFontFamily);
  const fontSize = (headerFormatActive ? appearance?.headerFontSize : appearance?.rowFontSize) ?? tableFontSize.default;
  const selectedStyle = useMemo(() => {
    // An explicit undefined means Auto. commonRangeStyle drops the key for mixed values.
    const defaults = { fontFamily, fontSize, lineHeight: undefined, textAlign: undefined, verticalAlign: "middle" as const };
    return toolbarTarget?.kind === "range"
      ? commonRangeStyle(toolbarTarget, format, defaults)
      : { ...defaults, ...(toolbarTarget && format(toolbarTarget)) };
  }, [toolbarTarget, format, fontFamily, fontSize]);
  const resolvedAlign = useMemo(() => {
    if (!toolbarTarget || selectedStyle.textAlign) return selectedStyle.textAlign;
    const rows = evaluation.data?.rows ?? [];
    return tableSelectionAlignment(toolbarTarget, spec.columns,
      slide ? rows.slice(0, slide.limit) : rows, displayed, format, headerRow);
  }, [toolbarTarget, selectedStyle.textAlign, spec.columns, evaluation.data, slide, displayed, format, headerRow]);
  const hasPages = !allRows && (evaluation.data?.totalRowCount ?? 0) > 500;
  const displayedRows = (evaluation.data?.totalRowCount ?? 0) + Number(!headerRow && !spec.sourceResultSetId);
  // A linked view can be moved even though its source cells are read-only.
  const draggableHeader = boardCard && !expanded && (editable || !presentationBackground) &&
    (headerRow || !formattingActive);
  const focusCard = () =>
    gridHost.current
      ?.closest<HTMLElement>(".react-flow__node")
      ?.focus({ preventScroll: true });
  const presentationStyle = presentationBackground
    ? ({
        "--sql-table-bg": slide ? slide.style.fill ?? "transparent" : presentationBackground,
        "--table-surface": slide ? slide.style.fill ?? "transparent" : presentationBackground,
        "--board-border": slide?.style.grid,
        "--slide-alt-color": slide?.style.alternateColor,
        "--slide-check": slide?.style.checkboxMark,
        "--slide-alt-check": slide?.style.alternateCheckboxMark,
        maxHeight: slide?.maxHeight,
        "--board-control": "var(--sql-table-bg)",
        "--sql-table-text": "var(--board-text)",
        "--sql-table-raised": "var(--board-raised)",
        "--sql-table-border": "var(--board-border)",
      } as CSSProperties)
    : undefined;
  const editor =
    columnEditor && editable && !columnEditor.pickType ? (
      <SqlTableColumnEditor
        key={columnDraftKey}
        spec={spec}
        layout={layout}
        columnId={
          columnEditor.sourceColumn ? undefined : (columnEditor.id ?? undefined)
        }
        sourceColumn={columnEditor.sourceColumn}
        anchored={Boolean(columnEditor.anchor)}
        onReferencedColumnsChange={updateReferencedColumns}
        previewPage={
          evaluation.stale || evaluation.error ? undefined : evaluation.data
        }
        initialPreviewRow={
          offset +
          Math.max(
            0,
            evaluation.data?.rows.findIndex(
              (row) => row.id === lastFocusedRow.current,
            ) ?? -1,
          )
        }
        expressionOnly={Boolean(
          columnEditor.id &&
          !columnEditor.sourceColumn &&
          (columnEditor.anchor || (props.onInspectSettings && !expanded)),
        )}
        draft={columnDrafts.current.get(columnDraftKey)}
        onDraftChange={(draft) =>
          columnDrafts.current.set(columnDraftKey, draft)
        }
        onSave={saveColumn}
        onClose={() => {
          const id = columnEditor.id;
          const selector = columnEditor.anchor
            ? "[data-column-formula]"
            : "[data-column-name]";
          const target = formulaTrigger.current;
          formulaTrigger.current = null;
          columnDrafts.current.delete(columnDraftKey);
          setColumnEditor(undefined);
          // A header trigger stays mounted. Restore focus before another menu
          // can open and take it. The hidden inspector needs a render first.
          if (columnEditor.anchor?.isConnected) {
            columnEditor.anchor.focus({ preventScroll: true });
            return;
          }
          requestAnimationFrame(() => {
            if (target?.isConnected) {
              target.focus({ preventScroll: true });
              return;
            }
            if (id) {
              grid.current?.ensureColumnVisible(id);
              Array.from(
                gridHost.current?.querySelectorAll<HTMLButtonElement>(
                  selector,
                ) ?? [],
              )
                .find(
                  (element) =>
                    (element.dataset.columnFormula ??
                      element.dataset.columnName) === id,
                )
                ?.focus({ preventScroll: true });
            }
          });
        }}
        onRemove={columnEditor.anchor ? undefined : removeColumn}
      />
    ) : undefined;
  const addColumnButton = editable && (
    <button
      ref={addColumnTrigger}
      type="button"
      className="sql-table-edge-action sql-table-add-column nodrag nopan"
      onClick={(event) => {
        event.stopPropagation();
        openNewColumnMenu();
      }}
      disabled={!canAddColumn}
      title="Добавить столбец"
      aria-label="Добавить столбец"
      aria-haspopup={
        columnEditor?.id === null && !columnEditor.pickType ? "dialog" : "menu"
      }
      aria-expanded={columnEditor?.id === null && !columnEditor.insertAt}
    >
      <Plus aria-hidden="true" />
    </button>
  );
  const showRowLabel = !presentationBackground || expanded;
  const addRowButton = editable && (
    <button
      type="button"
      className="sql-table-edge-action sql-table-add-row nodrag nopan"
      data-labeled={showRowLabel || undefined}
      onClick={(event) => {
        event.stopPropagation();
        addRow();
      }}
      disabled={!canAddRow}
      title="Добавить строку"
      aria-label="Добавить строку"
    >
      <Plus aria-hidden="true" />
      {showRowLabel && "Строка"}
    </button>
  );
  const body = (
    <div
      className={`board-sql-table ${draggableHeader ? "board-table-draggable-grid" : "nodrag"} nopan nowheel nokey${expanded ? " sql-table-expanded" : ""}`}
      data-format-selection={mountedHost ? activeFormat?.kind : undefined}
      data-plain-first-row={!headerRow || undefined}
      {...tableAppearanceProps(displayed?.appearance, presentationStyle)}
      onKeyDown={keydown}
      onCopy={(event) => clipboard(event)}
      onPaste={(event) => clipboard(event, true)}
    >
      {(!presentationBackground || expanded) && inlineControls && (
        <div
          className="sql-table-toolbar"
          role="toolbar"
          aria-label="Действия таблицы"
        >
          {editable && (
            <>
              <button
                onClick={() => travel(true)}
                disabled={!canUndo}
                data-shortcut="Mod+Z"
                aria-label="Отменить изменение таблицы"
              >
                <ArrowCounterClockwise size={15} />
              </button>
              <button
                onClick={() => travel(false)}
                disabled={!canRedo}
                data-shortcut="Mod+Shift+Z"
                aria-label="Повторить изменение таблицы"
              >
                <ArrowClockwise size={15} />
              </button>
              <span className="sql-table-divider" />
              {canRestoreFormula && (
                <button
                  type="button"
                  className="sql-table-restore-formula"
                  onClick={restoreFormula}
                  title="Снять ручную правку выбранной ячейки"
                >
                  Вернуть формулу
                </button>
              )}
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <button
                    title="Настройки столбцов"
                    aria-label="Настройки столбцов"
                  >
                    <SlidersHorizontal size={15} />
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    className="dropdown-menu sql-table-columns-menu"
                    sideOffset={6}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    {spec.columns.map((column) => (
                      <DropdownMenu.Item
                        key={column.id}
                        onSelect={() => openColumnEditor(column.id)}
                      >
                        {column.name}
                      </DropdownMenu.Item>
                    ))}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
              {canRemoveRow && (
                <button
                  onClick={() => removeRow(selectedRow!)}
                  aria-label="Удалить выбранную строку"
                  title="Удалить выбранную строку"
                >
                  Удалить строку
                </button>
              )}
            </>
          )}
          {editable && (
            <button
              onClick={toggleFilters}
              aria-label="Фильтры таблицы"
              aria-expanded={showFilters}
              aria-pressed={Boolean(spec.filters?.length)}
              title="Фильтры"
            >
              <Funnel size={15} />
              {Boolean(spec.filters?.length) && spec.filters!.length}
            </button>
          )}
          <button
            onClick={toggleSql}
            aria-label="Показать SQL таблицы"
            aria-expanded={showSql}
            title="Показать SQL"
          >
            <Code size={16} />
          </button>
          <button
            onClick={copyMarkdown}
            disabled={copyDisabled}
            aria-label="Скопировать таблицу в Markdown"
            title="Скопировать таблицу в Markdown"
          >
            <Copy size={15} />
          </button>
          {!expanded && (
            <button
              ref={trigger}
              onClick={expand}
              aria-label="Развернуть таблицу"
              title="Развернуть таблицу"
            >
              <ArrowsOut size={15} />
            </button>
          )}
          {expanded && addColumnButton}
        </div>
      )}
      {showFilters && editable && (expanded || !props.onInspectSettings) && (
        <div className="sql-table-filters">
          <div className="sql-table-filter-list">
            {spec.filters?.map((filter, index) => (
              <span key={index}>
                {spec.columns.find((c) => c.id === filter.columnId)?.name}{" "}
                {filterOps[filter.op]} {filter.value}
                <button
                  aria-label={`Удалить фильтр ${index + 1}`}
                  onClick={() =>
                    change((current) => ({
                      ...current,
                      filters: current.filters?.filter((_, i) => i !== index),
                    }))
                  }
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!canAddFilter) return;
              change((current) => ({
                ...current,
                filters: [
                  ...(current.filters ?? []),
                  {
                    columnId: filterColumn,
                    op: filterOp,
                    ...(filterNeedsValue && {
                      value: filterArgument,
                    }),
                  },
                ],
              }));
            }}
          >
            <Select
              autoFocus={boardCard && !expanded}
              aria-label="Столбец фильтра"
              value={filterColumn}
              onValueChange={setFilterColumn}
              options={spec.columns.map((column) => ({
                value: column.id,
                label: column.name,
              }))}
            />
            <Select
              aria-label="Условие фильтра"
              value={filterOp}
              onValueChange={(value) =>
                setFilterOp(value as keyof typeof filterOps)
              }
              options={Object.entries(filterOps).map(([value, label]) => ({
                value,
                label,
              }))}
            />
            {booleanFilter ? (
              <Select
                aria-label="Значение фильтра"
                value={filterArgument}
                onValueChange={setFilterValue}
                options={[
                  { value: "", label: "Выберите значение" },
                  { value: "true", label: "Да" },
                  { value: "false", label: "Нет" },
                ]}
              />
            ) : (
              filterNeedsValue && (
                <input
                  aria-label="Значение фильтра"
                  maxLength={VISUAL_TABLE_LIMITS.cellLength}
                  value={filterValue}
                  onChange={(event) => setFilterValue(event.target.value)}
                  placeholder={numberFilter ? "Введите число" : "Значение"}
                />
              )
            )}
            <button type="submit" disabled={!canAddFilter}>
              Добавить
            </button>
          </form>
        </div>
      )}
      {evaluation.error && (
        <div className="sql-table-error" role="alert">
          <span>{evaluation.error}</span>
          {evaluation.data && (
            <small>Показан последний успешный результат.</small>
          )}
          <button onClick={evaluation.retry}>Повторить</button>
        </div>
      )}
      <div
        className="sql-table-grid-area"
        style={
          {
            "--sql-table-header-height": `${headerHeight}px`,
          } as CSSProperties
        }
      >
        <SqlTableGridFrame
          onInsertRow={editable && canAddRow ? addRow : undefined}
          onInsertColumn={
            editable && canAddColumn
              ? (position, button) => openColumnEditor(null, button, position)
              : undefined
          }
          columnMenuOpen={Boolean(columnEditor?.insertAt)}
        >
          <div
            className="sql-table-grid"
            ref={bindGridHost}
            data-table-scrollable={canvasScroll}
            data-plain-first-row-height={headerRow ? undefined : headerHeight}
            tabIndex={-1}
            data-variable-row-height={sizeKey ? true : undefined}
            onFocusCapture={(event) => {
              // AG Grid moves DOM focus to the header without clearing the
              // previous body cell. Sync before any queued cellFocused event.
              if (!formattingActive || gesture.current.dragging ||
                  !event.target.matches(".ag-header-cell[col-id]")) return;
              selectCell(formatCellAt(event.target));
            }}
            onClickCapture={(event) => {
              if (gesture.current.suppressClick && event.detail) {
                gesture.current.suppressClick = false;
                event.preventDefault();
                event.stopPropagation();
                return;
              }
              const target = event.target as Element;
              if (!formattingActive || event.button || event.altKey || event.shiftKey || event.ctrlKey || event.metaKey ||
                target.closest(".sql-table-column-action, .ag-header-cell-resize")) return;
              // AG Grid can replace a focused cell between pointerdown and click.
              // A click retargeted to the grid must not clear the selection.
              const cell = formatCellAt(target);
              if (cell) selectCell(cell);
            }}
            onDoubleClickCapture={(event) =>
              rememberTextCellClick(event.nativeEvent)
            }
            onClick={(event) => {
              // AG Grid handles Space and undo on the cell, not the nested input.
              const target = event.target;
              if (
                target instanceof HTMLInputElement &&
                target.matches('.ag-checkbox-cell input[type="checkbox"]')
              )
                target
                  .closest<HTMLElement>(".ag-cell")
                  ?.focus({ preventScroll: true });
            }}
            aria-label="Редактируемая таблица"
            aria-busy={evaluation.busy}
            data-board-table-size-pending={
              !evaluation.data ||
              evaluation.busy ||
              evaluation.stale ||
              Boolean(evaluation.error) ||
              undefined
            }
          />
        </SqlTableGridFrame>
        {formattingActive && mountedHost && (
          <TableFormatOverlay
            grid={mountedHost}
            gesture={gesture}
            headerRow={headerRow}
            target={toolbarTarget}
            option={tableOption && {
              kind: tableOption,
              active: tableOption === "headerRow" ? headerRow : scrollable,
              toggle: () => {
                grid.current?.stopEditing();
                if (tableOption === "scrollable") {
                  setOffset(0);
                  change(current => ({ ...current, scrollable: !scrollable }));
                } else {
                  // Data settings can set a new sort while headings are off.
                  change(current => ({ ...current, headerRow: !headerRow, sort: headerRow ? undefined : current.sort }));
                  if (activeFormat?.kind === "range") setFormatTarget({ kind: "header" });
                }
              },
            }}
            sorted={Boolean(spec.sort)}
            onMove={(source, drop) => {
              const { data, stale, error } = evaluation;
              if (source.kind === "row" && (!data || stale || error || spec.sort)) return;
              grid.current?.stopEditing();
              grid.current?.clearFocusedCell();
              const saved = change((current) => source.kind === "column"
                ? moveTableColumn(current, source.columnId, drop.id, drop.side)
                : moveVisualTableRow(current, data!.sourceRowCount, source.rowId, drop.id, drop.side));
              if (saved) {
                setFormatTarget(source);
                mountedHost.focus({ preventScroll: true });
              }
            }}
            columnType={typeColumn && (
              <ColumnTypeButton
                column={typeColumn}
                open={Boolean(columnEditor?.fromToolbar)}
                onOpen={(anchor) => openColumnEditor(typeColumn.id, anchor)}
              />
            )}
            canReset={!!toolbarTarget && hasTableFormatting(spec.formatting, toolbarTarget)}
            style={selectedStyle}
            resolvedAlign={resolvedAlign}
            onSelect={(target) => {
              grid.current?.stopEditing();
              if (!target) return clearCellSelection();
              grid.current?.clearFocusedCell();
              setFormatTarget(target);
              mountedHost.focus({ preventScroll: true });
            }}
            onChange={(patch) => {
              if (!toolbarTarget) return;
              grid.current?.stopEditing();
              change((current) => patchTableFormatting(current, toolbarTarget, patch));
            }}
          />
        )}
        {showEdgeButtons && !expanded && addColumnButton}
      </div>
      {showEdgeButtons && !expanded && addRowButton}
      {rowNotice && (
        <div className="sql-table-row-notice" role="status">
          <span>{rowNotice}</span>
          <button
            aria-label="Скрыть сообщение"
            onClick={() => setRowNotice(undefined)}
          >
            <X size={12} />
          </button>
        </div>
      )}
      {(!presentationBackground || expanded) &&
        (inlineControls || hasPages) && (
          <div className="sql-table-footer">
            {inlineControls && (
              <span role="status">
                {evaluation.busy
                  ? "Пересчёт…"
                  : evaluation.data
                    ? `${spec.filters?.length ? "После фильтров" : "Строк"}: ${displayedRows.toLocaleString("ru-RU")}`
                    : null}
              </span>
            )}
            {inlineControls && Boolean(spec.edits.length) && (
              <span title="Правки сохранены в проекте, исходный результат SQL не изменён">
                Правок: {spec.edits.length}
              </span>
            )}
            {expanded && addRowButton}
            {hasPages && evaluation.data && (
              <div className="sql-table-pages">
                <button
                  aria-label="Предыдущие строки"
                  disabled={offset === 0 || evaluation.busy}
                  onClick={() => setOffset(Math.max(0, offset - 500))}
                >
                  <CaretLeft size={14} />
                </button>
                <span>
                  {offset + 1}–
                  {Math.min(offset + 500, evaluation.data.totalRowCount)}
                </span>
                <button
                  aria-label="Следующие строки"
                  disabled={
                    offset + 500 >= evaluation.data.totalRowCount ||
                    evaluation.busy
                  }
                  onClick={() => setOffset(offset + 500)}
                >
                  <CaretRight size={14} />
                </button>
              </div>
            )}
          </div>
        )}
      {showSql && (
        <div className="sql-table-query">
          <div>
            SQL представления
            {evaluation.stale && " · последний успешный запрос"}
          </div>
          <pre>
            {evaluation.data?.sql ?? "Запрос появится после успешного расчёта."}
          </pre>
          {Boolean(evaluation.data?.parameters.length) && (
            <details>
              <summary>Параметры</summary>
              <pre>{JSON.stringify(evaluation.data?.parameters, null, 2)}</pre>
            </details>
          )}
        </div>
      )}
    </div>
  );
  return (
    <>
      <BoardTableSurface
        sidePanel={columnEditor?.anchor ? undefined : editor}
        expanded={expanded}
        onClose={() => {
          grid.current?.stopEditing();
          if (columnEditor?.anchor) setColumnEditor(undefined);
          setExpanded(false);
          requestAnimationFrame(() =>
            boardCard ? focusCard() : trigger.current?.focus(),
          );
        }}
      >
        {body}
      </BoardTableSurface>
      {editable &&
        columnEditor?.anchor &&
        columnEditor.pickType &&
        (columnEditor.id === null || manualColumn) && (
          <SqlTableFormulaPopover
            anchor={columnEditor.anchor}
            onDismiss={dismissAnchoredEditor}
            maxWidth={176}
          >
            <SqlTableColumnTypeMenu
              column={manualColumn}
              needsNumber={Boolean(
                manualColumn &&
                layout?.pivot?.value === manualColumn.id &&
                layout.pivot.aggregate !== "count",
              )}
              onType={selectColumnType}
              onFormula={() =>
                setColumnEditor({ ...columnEditor, pickType: false })
              }
              onClose={closeTypeMenu}
            />
          </SqlTableFormulaPopover>
        )}
      {editor && columnEditor?.anchor && (
        <SqlTableFormulaPopover
          anchor={columnEditor.anchor}
          onDismiss={dismissAnchoredEditor}
        >
          {editor}
        </SqlTableFormulaPopover>
      )}
    </>
  );
}
