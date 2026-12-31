import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
} from "react";
import type { Cell, ResultSet, TableSpec } from "../../shared/types";
import type { VisualTableSpec } from "../../shared/visual-table";
import {
  applyVisualTableLayout,
  evaluatedVisualTableLayout,
  storedVisualTableLayout,
  visualTableLayout,
  visualTableResultColumns,
} from "./board-sql-table";
import { useBoardTableMenu } from "./board-table-menu";
import TableView from "./TableView";

const loadGrid = () => import("./SqlTableView");
const SqlTableView = lazy(loadGrid);
let readyGrid: typeof import("./SqlTableView").default | undefined;

// Warm the implementation only. Data and grid instances still wait for a
// visible card. A failed speculative import leaves the normal lazy path intact.
export function prepareBoardGrid() {
  if (readyGrid) return;
  const load = () => {
    void loadGrid().then(module => { readyGrid = module.default; }, () => {});
  };
  if (typeof requestIdleCallback === "function") {
    const idle = requestIdleCallback(load);
    return () => cancelIdleCallback(idle);
  }
  const timer = setTimeout(load, 100);
  return () => clearTimeout(timer);
}
const emptyRows: Cell[][] = [];

export default function BoardVisualTable({
  table,
  visibleColumns,
  onTableChange,
  snapshotRows,
  result,
  ...props
}: ComponentProps<typeof SqlTableView> & {
  table?: TableSpec;
  result?: ResultSet;
  visibleColumns?: string[];
  onTableChange?: (table: TableSpec, grid?: VisualTableSpec) => void;
  snapshotRows?: Cell[][];
}) {
  const { spec } = props;
  // Keep the component type stable for the lifetime of a mounted editor.
  const [Grid] = useState(() => readyGrid ?? SqlTableView);
  const transformed = !!(table?.pivot || table?.reshape || table?.nesting);
  const [editingRows, setEditingRows] = useState(false);
  const [formulaColumn, setFormulaColumn] = useState<string>();
  const canEditRows = Boolean(props.editable && props.onChange);
  useEffect(() => {
    if (!transformed || !canEditRows) setEditingRows(false);
  }, [transformed, canEditRows]);
  useBoardTableMenu(
    transformed && canEditRows
      ? [
          {
            label: !editingRows
              ? "Редактировать исходные строки"
              : table?.pivot || table?.reshape?.kind === "pivot"
                ? "Вернуться к сводной таблице"
                : "Вернуться к преобразованной таблице",
            onSelect: () => {
              setFormulaColumn(undefined);
              setEditingRows(!editingRows);
            },
          },
        ]
      : [],
  );
  const columns = useMemo(
    () => visualTableResultColumns(spec, result?.columns),
    [spec, result?.columns],
  );
  const layout = useMemo(
    () => visualTableLayout(spec, table, result?.columns, visibleColumns),
    [spec, table, result?.columns, visibleColumns],
  );
  if (transformed && !editingRows) {
    const editFormula = canEditRows
      ? (id: string) => {
          if (
            !spec.columns.some(
              (column) => column.id === id && !column.sourceColumnId,
            )
          )
            return;
          setFormulaColumn(id);
          setEditingRows(true);
        }
      : undefined;
    if (result && snapshotRows)
      return (
        <TableView
          result={result}
          initialRows={snapshotRows}
          spec={table}
          formattingActive={props.formattingActive}
          visibleColumns={visibleColumns}
          onChange={onTableChange}
          onEditSourceFormula={editFormula}
          boardGrid={!props.presentationBackground}
        />
      );
    const projection = evaluatedVisualTableLayout(
      spec,
      table,
      result?.columns,
      visibleColumns,
    );
    // Nesting keeps the original columns. The header must retain the sheet's
    // sort for the next click and when persisting a rename or resize.
    if (layout.nesting && !layout.reshape && !layout.pivot)
      projection.sort = layout.sort;
    return (
      <TableView
        result={{
          id: spec.sourceResultSetId ?? "manual",
          columns,
          rowCount: (result?.rowCount ?? 0) + (spec.rows?.length ?? 0),
        }}
        initialRows={emptyRows}
        spec={projection}
        formattingActive={props.formattingActive}
        visualTable={spec}
        onEditSourceFormula={editFormula}
        boardGrid={!props.presentationBackground}
        onChange={
          onTableChange &&
          ((next) => {
            const grid = applyVisualTableLayout(
              spec,
              projection,
              next,
              result?.columns,
            );
            onTableChange(storedVisualTableLayout(grid, next), grid);
          })
        }
      />
    );
  }
  return (
    <Suspense
      fallback={
        <div className="board-loading" role="status">
          Загрузка таблицы…
        </div>
      }
    >
      <Grid
        {...props}
        layout={layout}
        onColumnOptionsChange={onTableChange ? (id, patch) => {
          const columns = {
            ...layout.columns,
            [id]: { ...layout.columns?.[id], ...patch },
          };
          // A SQL snapshot may still have only a transient grid. Persist the
          // grid-owned sort, filters and widths alongside its first layout edit.
          onTableChange(storedVisualTableLayout(spec, { ...layout, columns }), spec);
        } : undefined}
        initialFormulaColumn={editingRows ? formulaColumn : undefined}
      />
    </Suspense>
  );
}
