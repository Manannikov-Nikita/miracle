import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  ArrowsOutLineVertical,
  CaretDown,
  CaretLeft,
  CaretRight,
  Copy,
  TextAa,
  Warning,
} from "@phosphor-icons/react";
import type {
  BoardArtifactEdit,
  BoardNodeData,
  TableSpec,
} from "../../shared/types";
import { PRESENTATION_HEIGHT } from "../../shared/presentation";
import { tableRowHeight } from "./table-appearance";
import { slideGridMetrics } from "./table-content-size";
import { presentationTableStyle } from "./presentation-table-style";
import {
  slideTableLayout,
  slideTableFontFit,
  slideTableFooter,
  type SlideTablePage,
  type SlideTableMetrics,
} from "./slide-table-layout";
import "./slide-table.css";

type Report = SlideTableMetrics & { total: number; sourceSchema: string };
function sameReport(a?: Report, b?: Report) {
  if (!a || !b) return a === b;
  return (
    a.total === b.total &&
    a.sourceSchema === b.sourceSchema &&
    a.header === b.header &&
    a.row === b.row &&
    a.summary === b.summary &&
    a.tooWide === b.tooWide &&
    a.heights?.length === b.heights?.length &&
    (!a.heights ||
      Array.from(a.heights).every((height, i) => height === b.heights?.[i]))
  );
}
type SlideTableContextValue = {
  style: ReturnType<typeof presentationTableStyle>;
  start: number;
  limit?: number;
  maxHeight?: number;
  report: (metrics: Report | undefined) => void;
};
const Context = createContext<SlideTableContextValue | null>(null);
export const useSlideTable = () => useContext(Context);

export function useSlideTableMeasure(
  host: HTMLElement | null,
  total: number | undefined,
  layout: TableSpec | undefined,
) {
  const report = useSlideTable()?.report;
  const row = tableRowHeight(layout);
  const wrap = Boolean(layout?.wrap);
  const sourceSchema = layout?.sourceSchema ?? "";
  useLayoutEffect(() => {
    if (!report || !host || total === undefined) return;
    const grid = host.classList.contains("sql-table-grid");
    const table = host.querySelector("table");
    const measure = () => {
      if (!host.clientWidth) return;
      const truncated = Array.from(
        host.querySelectorAll<HTMLElement>(
          ".sql-table-column-name, .table-header-sort > span",
        ),
      ).some(
        (title) =>
          title.clientHeight && title.scrollHeight > title.clientHeight + 1,
      );
      if (grid) {
        const metrics = slideGridMetrics(host, row, wrap);
        if (metrics)
          report({
            ...metrics,
            total,
            sourceSchema,
            tooWide: metrics.tooWide || truncated,
          });
      } else if (table) {
        const heights: number[] | undefined = wrap ? [] : undefined;
        if (heights)
          for (const tr of table.querySelectorAll<HTMLTableRowElement>(
            ".table-view-row",
          ))
            heights[Number(tr.dataset.index)] = tr.offsetHeight;
        report({
          total,
          sourceSchema,
          heights,
          header: table.tHead?.offsetHeight ?? 0,
          summary: table.tFoot?.offsetHeight ?? 0,
          row,
          tooWide: truncated || table.offsetWidth > host.clientWidth + 1,
        });
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    for (const part of host.querySelectorAll(
      "table,thead,tfoot,.sql-table-column-title,.table-header-sort,.ag-header,.ag-grid-pinned-bottom-rows,.ag-grid-scrolling-container",
    ))
      observer.observe(part);
    return () => observer.disconnect();
  }, [host, report, row, total, wrap, sourceSchema]);
  useLayoutEffect(() => () => report?.(undefined), [report]);
}

type FrameProps = {
  children: ReactNode;
  data: BoardNodeData;
  zoom: number;
  height: number;
  top: number;
  background: string;
  gradientEnd?: string;
  selected: boolean;
  editor: boolean;
  playback: boolean;
  update: (patch: BoardArtifactEdit) => void;
  fit: (height: number) => void;
  split?: (pages: SlideTablePage[]) => void;
};

export default function SlideTableFrame(props: FrameProps) {
  const {
    data,
    height,
    background,
    gradientEnd,
    editor,
    playback,
    selected,
    update,
    split,
    fit,
  } = props;
  const range = data.slideTable;
  const first = range?.offset ?? 0;
  const [history, setHistory] = useState<number[]>([]);
  const start = playback ? (history.at(-1) ?? first) : first;
  const [info, setInfo] = useState<Report>();
  const report = useCallback((next?: Report) => {
    setInfo((prev) => (sameReport(prev, next) ? prev : next));
  }, []);
  const style = useMemo(
    () =>
      presentationTableStyle(
        data.table?.appearance,
        range?.surface,
        background,
        gradientEnd,
      ),
    [data.table?.appearance, range?.surface, background, gradientEnd],
  );
  const page = info && slideTableLayout(height, info, info.total, range, start);
  const maxHeight = !selected && page?.overflow ? page.pageHeight : undefined;
  const limit =
    range?.limit === undefined ? undefined : range.limit - (start - first);
  const context = useMemo(
    () => ({ start, limit, style, maxHeight, report }),
    [start, limit, style, maxHeight, report],
  );
  const [input, setInput] = useState("");
  const [open, setOpen] = useState(false);
  const limited = !!first || range?.limit !== undefined;
  const warning = page?.overflow || info?.tooWide;
  const font =
    info &&
    page?.overflow &&
    slideTableFontFit(
      height,
      info,
      page.count,
      data.table?.appearance,
      data.table?.density === "comfortable",
    );
  const validLimit =
    info &&
    /^\d+$/.test(input) &&
    Number(input) >= 1 &&
    Number(input) <= Math.min(1_000_000, info.total - first);
  const applyLimit = () => {
    if (!validLimit) return;
    update({ slideTable: { ...range, limit: Number(input) } });
    setOpen(false);
  };
  return (
    <Context.Provider value={context}>
      {props.children}
      {editor && info && page && (selected || warning || open) && (
        <Menu.Root
          open={open}
          onOpenChange={(value) => {
            if (value)
              setInput(String(range?.limit ?? (page.visible || page.count)));
            setOpen(value);
          }}
        >
          <Menu.Trigger asChild>
            <button
              type="button"
              className="slide-table-trigger nodrag nopan nokey"
              data-warning={warning || undefined}
              style={{ transform: `scale(${1 / props.zoom})` }}
              data-below={props.top * props.zoom < 36 || undefined}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              title="Размещение таблицы на слайде"
            >
              {warning && <Warning size={15} />}
              {info.tooWide
                ? "Столбцы не помещаются"
                : page.overflow
                  ? `Видно ${page.visible} из ${page.count} строк`
                  : limited
                    ? `Строки ${page.count ? first + 1 : 0}–${page.count ? page.end : 0} из ${info.total}`
                    : `Строки · ${info.total}`}
              <CaretDown size={12} />
            </button>
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content
              className="dropdown-menu slide-table-menu nodrag nokey"
              align="end"
              sideOffset={5}
              collisionPadding={10}
              onClick={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <Menu.Label>Строки на слайде</Menu.Label>
              {info.tooWide && (
                <p>
                  Расширьте блок или скройте часть столбцов в свойствах таблицы.
                </p>
              )}
              {page.overflow && (
                <p>
                  На слайде видно {page.visible} из {page.count} строк.
                </p>
              )}
              <Menu.Item
                disabled={
                  !page.count ||
                  page.fullHeight + props.top > PRESENTATION_HEIGHT ||
                  page.fullHeight === height
                }
                onSelect={() => fit(page.fullHeight)}
              >
                <ArrowsOutLineVertical size={16} /> Подогнать высоту
              </Menu.Item>
              {page.overflow && (
                <>
                  <Menu.Item
                    disabled={!font}
                    onSelect={() => {
                      if (font)
                        update({
                          table: {
                            version: 1,
                            sourceSchema: info.sourceSchema,
                            ...data.table,
                            appearance: { ...data.table?.appearance, ...font },
                          },
                        });
                    }}
                  >
                    <TextAa size={16} /> Подобрать шрифт
                    {font && ` · ${font.rowFontSize} px`}
                  </Menu.Item>
                  <Menu.Item
                    disabled={!split || page.pages.length < 2}
                    onSelect={() => split?.(page.pages)}
                  >
                    <Copy size={16} /> Разбить на слайды
                    {page.pages.length > 1 && ` · ${page.pages.length}`}
                  </Menu.Item>
                  {!page.pages.length && (
                    <p>
                      Увеличьте блок или сократите число строк перед разбивкой.
                    </p>
                  )}
                </>
              )}
              <Menu.Separator />
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  applyLimit();
                }}
              >
                <label>
                  {first ? "Показать строк" : "Первые строки"}
                  <input
                    aria-label="Число строк на слайде"
                    type="number"
                    min={1}
                    max={Math.max(1, info.total - first)}
                    value={input}
                    onKeyDown={(event) => {
                      if (event.key !== "Escape") event.stopPropagation();
                    }}
                    onChange={(event) => setInput(event.target.value)}
                  />
                </label>
                <button type="submit" disabled={!validLimit}>
                  Применить
                </button>
              </form>
              {limited && (
                <Menu.Item
                  onSelect={() =>
                    update({
                      slideTable: range?.surface
                        ? { surface: range.surface }
                        : undefined,
                    })
                  }
                >
                  Показать все строки
                </Menu.Item>
              )}
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      )}
      {!editor && page?.overflow && (
        <div
          className="slide-table-page"
          style={{
            top: page.pageHeight,
            height: Math.min(height, slideTableFooter),
            color: style.appearance.headerColor,
            background: style.appearance.headerBackground,
          }}
          onClick={(event) => event.stopPropagation()}
        >
          {playback && (
            <button
              type="button"
              aria-label="Предыдущие строки"
              disabled={!history.length}
              onClick={() => setHistory(history.slice(0, -1))}
            >
              <CaretLeft size={18} />
            </button>
          )}
          <span>
            {page.visible
              ? `${start + 1}–${start + page.visible} из ${page.end}`
              : "Увеличьте высоту таблицы"}
          </span>
          {playback && (
            <button
              type="button"
              aria-label="Следующие строки"
              disabled={!page.visible || start + page.visible >= page.end}
              onClick={() => setHistory([...history, start + page.visible])}
            >
              <CaretRight size={18} />
            </button>
          )}
        </div>
      )}
    </Context.Provider>
  );
}
