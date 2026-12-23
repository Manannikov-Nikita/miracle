import FrameSettings from "./FrameSettings";
import LinkedChartSettings from "./LinkedChartSettings";
import type { StartLinkedChart } from "./board-actions";
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BoardNode, ChartSpec, ResultSet } from "../../shared/types";
import { ArrowsOut, Code, Funnel, X } from "@phosphor-icons/react";
import ExpandedChartEditor from "./ExpandedChartEditor";
import { ChartSettings } from "./ResultView";
import { defaultChart } from "./model";
import { defaultTableHeight } from "./canvas-tools";
import { TABLE_RESIZE_MAXIMUM } from "./resize-snapping";
import { gridForBoardView, withBoardResultView } from "./board-result-view";
import {
  BOARD_CARD_HEADING_SIZES,
  BOARD_CARD_SUBTITLE_LIMIT,
  hasBoardCardHeading,
  isBoardTableCard,
} from "../../shared/board-card-heading";
import TableSettings, { type TableSettingsTarget } from "./TableSettings";
import {
  resolveBoardSqlTable,
  selectedTableLayout,
  visualTableResultColumns,
  visualTableLayout,
  applyVisualTableLayout,
  storedVisualTableLayout,
} from "./board-sql-table";
import { visualTableErrorMessage } from "../../shared/visual-table";
import type { SlideTableSpec, TableSpec } from "../../shared/tableTypes";
import { createTableSpec, snapshotTableSpec } from "./tableModel";
import CustomChartDetails from "./CustomChartDetails";
import MarkdownBlockSettings from "./MarkdownBlockSettings";
import ShapeSettings, { NumberField, SurfacePaddingField } from "./ShapeSettings";
import ColorPicker from "../colors/ColorPicker";
import { Select } from "../components/Select";
import { useAppearance } from "../appearance";
import { chartSurfaceColors } from "./chart-surface";
import TextBlockSettings from "./TextBlockSettings";

const cardHeadingFields = [
  {
    text: "title",
    size: "titleFontSize",
    color: "titleColor",
    colorLabel: "Цвет заголовка",
    label: "Заголовок",
    sizeLabel: "Размер заголовка, пикс.",
    maxLength: 500,
  },
  {
    text: "subtitle",
    size: "subtitleFontSize",
    color: "subtitleColor",
    colorLabel: "Цвет подзаголовка",
    label: "Подзаголовок",
    sizeLabel: "Размер подзаголовка, пикс.",
    maxLength: BOARD_CARD_SUBTITLE_LIMIT,
  },
] as const;
export default function Inspector({
  boardId,
  node,
  result,
  supportsGrid = false,
  editable,
  change,
  close,
  openSource,
  tableTarget,
  editExpression,
  presentation = false,
  presentationBackground,
  gradientEnd,
  gradientAngle,
  autoFocus = true,
  frameNodes = [],
  sourceNodes = [],
  createLinkedChart, createFilteredTable, startLinkedChart, goToCard,
  canEditFrameMember = () => true,
  convertShape,
}: {
  boardId?: string;
  node: BoardNode;
  result?: ResultSet;
  supportsGrid?: boolean | "checking";
  editable: boolean;
  change: (node: BoardNode) => void;
  close: () => void;
  openSource: () => void;
  tableTarget?: TableSettingsTarget;
  editExpression?: (id: string) => void;
  presentation?: boolean;
  presentationBackground?: string;
  gradientEnd?: string;
  gradientAngle?: number;
  autoFocus?: boolean;
  frameNodes?: BoardNode[];
  sourceNodes?: BoardNode[];
  createLinkedChart?: (id:string) => void;
  createFilteredTable?: (id: string) => void;
  startLinkedChart?: StartLinkedChart;
  goToCard?: (id:string) => void;
  canEditFrameMember?: (id: string) => boolean;
  convertShape?: (id: string) => void;
}) {
  const firstField = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const showCardHeadings = !presentation && hasBoardCardHeading(node.data);
  const theme = useAppearance();
  const surface = node.data.view === "chart" && node.data.chart?.surface;
  const headingColors = useMemo(() => {
    if (surface && surface.mode === "solid") {
      const ink = chartSurfaceColors(surface.color ?? "#ffffff");
      return { titleColor: ink.text, subtitleColor: ink.muted };
    }
    const styles = showCardHeadings && typeof document !== "undefined"
      ? getComputedStyle(document.documentElement) : undefined;
    return {
      titleColor: styles?.getPropertyValue("--text").trim() || "#eeeff0",
      subtitleColor: styles?.getPropertyValue("--muted").trim() || "#a9adb1",
    };
  }, [theme, showCardHeadings, surface]);
  const markdownBlock = !presentation && node.data.kind === "markdown";
  const [editingTitle, setEditingTitle] = useState<string>();
  const showNameField =
    !showCardHeadings &&
    node.data.kind !== "shape" &&
    node.data.kind !== "text";
  const tableView = isBoardTableCard(node.data);
  const changeHeading = (data: BoardNode["data"]) => {
    if (!editable) return;
    // Let a new table grow with its caption, preserving custom viewport sizes.
    const autoHeight =
      tableView &&
      node.data.kind === "table" &&
      !node.data.tableFillHeight &&
      node.height === defaultTableHeight(node.data);
    change({
      ...node,
      ...(autoHeight && {
        height: Math.min(TABLE_RESIZE_MAXIMUM, defaultTableHeight(data)),
      }),
      data,
    });
  };
  const source = node.data.kind === "result" ? result : undefined;
  const savedGrid = gridForBoardView(node, source, presentation);
  const storedLayout = node.data.table;
  const table =
    storedLayout &&
    !node.data.visualTable &&
    source &&
    source.id === node.data.resultSetId
      ? snapshotTableSpec(source.columns, storedLayout)
      : storedLayout;
  // A saved pivot can render without running the sheet evaluator until its source rows are opened.
  const canShowNativeSettings =
    supportsGrid === true ||
    (supportsGrid === "checking" && !table?.pivot && !table?.reshape && !table?.nesting);
  const grid =
    savedGrid ??
    (source &&
    source.id === node.data.resultSetId &&
    tableView &&
    (!presentation || editable) &&
    !node.data.visualTable &&
    canShowNativeSettings
      ? resolveBoardSqlTable(source, undefined, table, node.data.visibleColumns)
      : undefined);
  const checkingGrid =
    supportsGrid === "checking" && !savedGrid && Boolean(grid);
  const columns = grid
    ? visualTableResultColumns(grid, source?.columns)
    : source?.columns;
  const layout = grid
    ? visualTableLayout(grid, table, source?.columns, node.data.visibleColumns)
    : tableView && columns
      ? selectedTableLayout(columns, table, node.data.visibleColumns)
      : (table ??
        (columns && createTableSpec(columns, node.data.visibleColumns)));
  const [layoutError, setLayoutError] = useState<{
    id: string;
    message: string;
  }>();
  const [expanded, setExpanded] = useState<string>();
  const isChart = node.data.view === "chart" && !!columns;
  const changeTableSurface = (surface?: SlideTableSpec["surface"]) => {
    if (!editable || checkingGrid || !presentation) return;
    const data = {
      ...node.data,
      slideTable: { ...node.data.slideTable, surface },
    };
    if (!surface && data.table)
      data.table = { ...data.table, appearance: undefined };
    change({ ...node, data });
  };
  const changeLayout = (next: TableSpec, chart?: ChartSpec) => {
    if (!editable || checkingGrid || !layout) return;
    setLayoutError(undefined);
    if (!grid) {
      // Do not materialize the legacy selection when changing unrelated fields.
      if (table && layout !== table) {
        if (next.columns === layout.columns) {
          next = { ...next, columns: table.columns };
        } else if (next.columns) {
          // A per-column change also copies the visibility inferred for other
          // columns. Persist only explicit choices, including hidden: false.
          const columns = { ...next.columns };
          for (const [id, options] of Object.entries(columns)) {
            if (
              !options.hidden ||
              !layout.columns?.[id]?.hidden ||
              table.columns?.[id]?.hidden !== undefined
            )
              continue;
            const { hidden, ...rest } = options;
            if (Object.keys(rest).length) columns[id] = rest;
            else delete columns[id];
          }
          next = { ...next, columns };
        }
        if (next.order === layout.order) next = { ...next, order: table.order };
      }
      change({
        ...node,
        data: { ...node.data, ...(chart && { chart }), table: next },
      });
      return;
    }
    let updated;
    try {
      updated = applyVisualTableLayout(grid, layout, next, source?.columns);
    } catch (error) {
      setLayoutError({ id: node.id, message: visualTableErrorMessage(error) });
      return;
    }
    change({
      ...node,
      data: {
        ...node.data,
        ...(chart && { chart }),
        visualTable: updated,
        ...(source && { visualTableEnabled: true }),
        table: storedVisualTableLayout(updated, next),
      },
    });
  };
  useLayoutEffect(() => {
    setExpanded(undefined);
  }, [node.id, isChart]);
  useLayoutEffect(() => {
    const trigger = document.activeElement as HTMLElement | null;
    const element = panel.current;
    if (autoFocus)
      (firstField.current ?? element)?.focus({ preventScroll: true });
    return () => {
      if (element?.contains(document.activeElement) && trigger?.isConnected)
        trigger.focus({ preventScroll: true });
    };
  }, []);
  return (
    <aside
      ref={panel}
      className="board-inspector nodrag nopan nowheel"
      aria-label="Свойства блока"
      data-chart={isChart || undefined}
      tabIndex={-1}
    >
      <header>
        <strong>Свойства блока</strong>
        {isChart && editable && (
          <button
            type="button"
            className="chart-expand"
            title="Развернуть настройку графика"
            aria-label="Развернуть настройку графика"
            onClick={() => setExpanded(node.id)}
          >
            <ArrowsOut size={17} aria-hidden="true" />
          </button>
        )}
        <button
          aria-label="Закрыть свойства"
          title="Закрыть свойства"
          onClick={close}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="board-inspector-body">
        {showCardHeadings && (
          <div className="board-card-heading-fields" key={node.id}>
            {cardHeadingFields.map((field) => (
              <Fragment key={field.text}>
                <input
                  aria-label={field.label}
                  placeholder={field.label}
                  ref={field.text === "title" ? firstField : undefined}
                  maxLength={field.maxLength}
                  value={node.data[field.text] ?? ""}
                  readOnly={!editable}
                  onChange={(event) =>
                    changeHeading({
                      ...node.data,
                      [field.text]: event.target.value,
                    })
                  }
                />
                <NumberField
                  label={field.sizeLabel}
                  inlineUnit="px"
                  value={
                    node.data[field.size] ??
                    BOARD_CARD_HEADING_SIZES[field.text]
                  }
                  min={BOARD_CARD_HEADING_SIZES.min}
                  max={BOARD_CARD_HEADING_SIZES.max}
                  disabled={!editable}
                  onChange={(size) =>
                    changeHeading({ ...node.data, [field.size]: size })
                  }
                />
                <ColorPicker
                  label={field.colorLabel}
                  compact
                  disabled={!editable}
                  value={node.data[field.color] ?? headingColors[field.color]}
                  defaultOption={{
                    label: "Авто",
                    selected: !node.data[field.color],
                    onSelect: () => changeHeading({ ...node.data, [field.color]: undefined }),
                  }}
                  onChange={(color) => changeHeading({ ...node.data, [field.color]: color })}
                />
              </Fragment>
            ))}
          </div>
        )}
        {showCardHeadings && tableView && (
          <div className="text-block-padding" key={node.id + "-table-padding"}>
            <span>Отступ таблицы</span>
            <SurfacePaddingField
              label="Отступ таблицы"
              value={node.data.tablePadding ?? 0}
              disabled={!editable}
              onChange={(tablePadding) => changeHeading({ ...node.data, tablePadding })}
            />
          </div>
        )}
        {showNameField && (
          <label>
            Название
            <input
              ref={firstField}
              maxLength={500}
              placeholder={markdownBlock ? "Без заголовка" : undefined}
              value={
                markdownBlock && node.data.title === "Markdown" && editingTitle !== node.id
                  ? ""
                  : node.data.title
              }
              readOnly={!editable}
              onBlur={() => setEditingTitle(undefined)}
              onChange={(e) => {
                // Keep the prefix visible while typing a title like “Markdown 101”.
                if (markdownBlock) setEditingTitle(node.id);
                change({
                  ...node,
                  data: { ...node.data, title: e.target.value },
                });
              }}
            />
          </label>
        )}
        {markdownBlock && (
          <MarkdownBlockSettings
            key={node.id}
            textStyle={node.data.textStyle}
            disabled={!editable}
            onChange={(textStyle) => {
              if (editable) change({ ...node, data: { ...node.data, textStyle } });
            }}
          />
        )}
        {node.data.kind === "frame" && (
          <FrameSettings
            node={node}
            nodes={frameNodes}
            disabled={!editable}
            canEdit={canEditFrameMember}
            change={(frame) =>
              change({ ...node, data: { ...node.data, frame } })
            }
          />
        )}
        {node.data.kind === "shape" && (
          <ShapeSettings
            key={node.id}
            shape={node.data.shape ?? { type: "rectangle" }}
            disabled={!editable}
            onConvert={convertShape && (() => convertShape(node.id))}
            onChange={(shape) => {
              if (editable) change({ ...node, data: { ...node.data, shape } });
            }}
          />
        )}
        {node.data.kind === "image" && node.data.image && (
          <>
            <label>
              Описание изображения
              <textarea
                aria-label="Описание изображения"
                maxLength={2000}
                value={node.data.image.alt ?? ""}
                readOnly={!editable}
                onChange={(event) =>
                  change({
                    ...node,
                    data: {
                      ...node.data,
                      image: { ...node.data.image!, alt: event.target.value },
                    },
                  })
                }
              />
            </label>
            <label>
              Размещение
              <Select
                aria-label="Размещение изображения"
                disabled={!editable}
                value={node.data.image.fit ?? "contain"}
                options={[
                  { value: "contain", label: "Вписать целиком" },
                  { value: "cover", label: "Заполнить блок" },
                ]}
                onValueChange={(fit) =>
                  change({
                    ...node,
                    data: {
                      ...node.data,
                      image: {
                        ...node.data.image!,
                        fit: fit as "contain" | "cover",
                      },
                    },
                  })
                }
              />
            </label>
          </>
        )}
        {node.data.kind === "text" && (
          <TextBlockSettings
            key={node.id}
            textStyle={node.data.textStyle}
            disabled={!editable}
            onChange={(textStyle) => {
              if (editable)
                change({ ...node, data: { ...node.data, textStyle } });
            }}
          />
        )}
        {hasBoardCardHeading(node.data) && (
          <>
            {!presentation && createLinkedChart && goToCard && node.data.view !== "custom" &&
              <LinkedChartSettings key={"links:"+node.id} node={node} nodes={sourceNodes} create={createLinkedChart}
                start={startLinkedChart} go={goToCard} change={change} editable={editable} ready={!!columns}/>}
            {!presentation && editable && createFilteredTable && isBoardTableCard(node.data) && (
              <button type="button" className="filtered-table-create"
                onClick={() => createFilteredTable(node.id)}>
                <Funnel size={15} aria-hidden="true" />
                Создать таблицу с фильтрами
              </button>
            )}
            {!node.data.linkedTableId && <div className="board-view-tabs">
              <button
                disabled={!editable}
                aria-pressed={!node.data.view || node.data.view === "table"}
                onClick={() => {
                  if (node.data.view && node.data.view !== "table")
                    change({ ...node, data: { ...node.data, view: "table" } });
                }}
              >
                Таблица
              </button>
              <button
                disabled={!editable || !columns}
                aria-pressed={node.data.view === "chart"}
                onClick={() => {
                  if (node.data.view !== "chart" && columns)
                    change(
                      withBoardResultView(node, "chart", source, presentation),
                    );
                }}
              >
                График
              </button>
              {node.data.customChart && (
                <button
                  disabled={!editable}
                  aria-pressed={node.data.view === "custom"}
                  onClick={() => {
                    if (node.data.view !== "custom")
                      change({
                        ...node,
                        data: { ...node.data, view: "custom" },
                      });
                  }}
                >
                  Кастомный график
                </button>
              )}
            </div>}
            {node.data.view === "custom" && node.data.customChart && (
              <CustomChartDetails boardId={boardId} node={node} />
            )}
            {node.data.view === "chart" && columns && (
              <ChartSettings
                inferBindings={!node.data.chart}
                key={node.id}
                presentationBackground={presentationBackground}
                gradientEnd={gradientEnd}
                result={source}
                visualTable={grid}
                table={table}
                visibleColumns={node.data.visibleColumns}
                spec={node.data.chart ?? defaultChart(columns)}
                disabled={!editable}
                onTableChange={node.data.linkedTableId ? undefined : changeLayout}
                linked={!!node.data.linkedTableId}
                onChange={(chart) => {
                  if (editable)
                    change({ ...node, data: { ...node.data, chart } });
                }}
              />
            )}
            {isChart && editable && columns && expanded === node.id && (
              <ExpandedChartEditor
                linked={!!node.data.linkedTableId}
                gradientAngle={gradientAngle}
                title={node.data.title}
                inferBindings={!node.data.chart}
                presentationBackground={presentationBackground}
                gradientEnd={gradientEnd}
                result={source}
                visualTable={grid}
                table={table}
                visibleColumns={node.data.visibleColumns}
                spec={node.data.chart ?? defaultChart(columns)}
                close={() => setExpanded(undefined)}
                apply={(chart, next) => {
                  if (next) changeLayout(next, chart);
                  else change({ ...node, data: { ...node.data, chart } });
                  setExpanded(undefined);
                }}
              />
            )}
            {tableView && columns && layout && (
              <TableSettings
                key={node.id}
                result={{ columns }}
                spec={layout}
                target={tableTarget}
                slide={
                  presentation
                    ? {
                        surface: node.data.slideTable?.surface,
                        background: presentationBackground ?? "#ffffff",
                        gradientEnd,
                        change: changeTableSurface,
                        reset: () => changeTableSurface(),
                      }
                    : undefined
                }
                editExpression={presentation ? undefined : editExpression}
                grid={grid}
                disabled={!editable || checkingGrid}
                onChange={changeLayout}
              />
            )}
            {layoutError?.id === node.id && (
              <p className="table-setting-error" role="alert">
                {layoutError.message}
              </p>
            )}
            {node.data.kind === "result" && (
              <details
                key={`source:${node.id}`}
                className="board-source-details"
              >
                <summary>Источник</summary>
                <div className="board-source-content">
                  {node.data.source && (
                    <button
                      className="board-open-source"
                      onClick={openSource}
                      title="Открыть SQL в редакторе"
                    >
                      <Code size={16} aria-hidden="true" /> Открыть SQL
                    </button>
                  )}
                  <p className="board-source-note">
                    Снимок {node.data.resultSetId?.slice(0, 8)}
                  </p>
                </div>
              </details>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
