import {
  useCallback,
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
import type { BoardArtifactEdit, BoardNodeData } from "../../shared/types";
import { PRESENTATION_HEIGHT } from "../../shared/presentation";
import { paddingSides } from "../../shared/board-padding";
import {
  SlideTableContext,
  type SlideTableContextValue,
  type SlideTableReport,
} from "./slide-table-context";
import {
  slideTableLayout,
  slideTableFontFit,
  slideTableFooter,
  type SlideTablePage,
} from "./slide-table-layout";
import "./slide-table.css";

function sameReport(a?: SlideTableReport, b?: SlideTableReport) {
  if (!a || !b) return a === b;
  return (
    a.total === b.total &&
    a.sourceSchema === b.sourceSchema &&
    a.header === b.header &&
    a.row === b.row &&
    a.summary === b.summary &&
    a.scrollable === b.scrollable &&
    a.heights?.length === b.heights?.length &&
    (!a.heights ||
      Array.from(a.heights).every((height, i) => height === b.heights?.[i]))
  );
}

type FrameProps = {
  children: ReactNode;
  data: BoardNodeData;
  zoom: number;
  height: number;
  top: number;
  slideHeight?: number;
  style: SlideTableContextValue["style"];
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
    slideHeight = PRESENTATION_HEIGHT,
    style,
    editor,
    playback,
    selected,
    update,
    split,
    fit,
  } = props;
  const range = data.slideTable;
  const padding = paddingSides(style.padding);
  const first = range?.offset ?? 0;
  const [history, setHistory] = useState<number[]>([]);
  const start = playback ? (history.at(-1) ?? first) : first;
  const [info, setInfo] = useState<SlideTableReport>();
  const report = useCallback((next?: SlideTableReport) => {
    setInfo((prev) => (sameReport(prev, next) ? prev : next));
  }, []);
  const page = info && slideTableLayout(height, info, info.total, range, start, props.top, slideHeight);
  const paged = info?.scrollable === undefined && page?.overflow;
  const maxHeight = !selected && paged ? page.pageHeight : undefined;
  const limit =
    range?.limit === undefined ? undefined : range.limit - (start - first);
  const [input, setInput] = useState<string | null>(null);
  const open = input !== null;
  const limited = !!first || range?.limit !== undefined;
  // The plain caption is row one of a manual table. Slide ranges store
  // only data rows, and a slice starting later repeats the caption separately.
  const captionRows = Number(
    !first &&
    data.visualTable?.headerRow === false &&
    !data.visualTable.sourceResultSetId &&
    !data.table?.pivot && !data.table?.reshape && !data.table?.nesting,
  );
  const total = (info?.total ?? 0) + captionRows;
  const count = (page?.count ?? 0) + captionRows;
  const visible = (page?.visible ?? 0) + captionRows;
  const warning = page?.overflow && !info?.scrollable;
  const showRange = selected && (limited || page?.overflow);
  // The context menu can open the same controls without a permanent counter.
  const initialLimit = page && (range?.limit ?? (page.visible || page.count)) + captionRows;
  const context = useMemo(
    () => ({
      start, limit, style, maxHeight, report, editor,
      openRows: editor && initialLimit !== undefined ? () => setInput(String(initialLimit)) : undefined,
    }),
    [start, limit, style, maxHeight, report, editor, initialLimit],
  );
  const font =
    info &&
    page?.overflow &&
    slideTableFontFit(
      page.innerHeight,
      info,
      page.count,
      data.table?.appearance,
      data.table?.density === "comfortable",
    );
  const dataLimit = Number(input) - captionRows;
  const validLimit =
    info &&
    input !== null && /^\d+$/.test(input) &&
    dataLimit >= 1 &&
    dataLimit <= Math.min(1_000_000, info.total - first);
  const applyLimit = () => {
    if (!validLimit) return;
    update({ slideTable: { ...range, limit: dataLimit } });
    setInput(null);
  };
  return (
    <SlideTableContext.Provider value={context}>
      {props.children}
      {editor && info && page && (showRange || warning || open) && (
        <Menu.Root
          open={open}
          onOpenChange={(value) => value ? context.openRows?.() : setInput(null)}
        >
          <Menu.Trigger asChild>
            <button
              type="button"
              className="slide-table-trigger nodrag nopan nokey"
              data-warning={warning || undefined}
              style={{ transform: `scale(${1 / props.zoom})`, marginBlock: 8 / props.zoom }}
              data-below={props.top * props.zoom < 36 || undefined}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              title="Размещение таблицы на слайде"
            >
              {warning && <Warning size={15} />}
              {page.overflow
                ? `Видно ${visible} из ${count} строк`
                : limited
                  ? `Строки ${count ? first + 1 : 0}–${count ? first + count : 0} из ${total}`
                  : `Строки · ${total}`}
              <CaretDown size={14} />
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
              {page.overflow && (
                <p>
                  На слайде видно {visible} из {count} строк.
                </p>
              )}
              <Menu.Item
                disabled={
                  !page.count ||
                  page.fullHeight + props.top > slideHeight ||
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
                    min={1 + captionRows}
                    max={Math.max(1 + captionRows, total - first)}
                    value={input ?? ""}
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
      {!editor && paged && (
        <div
          className="slide-table-page"
          style={{
            top: padding.top + page.pageHeight,
            left: padding.left,
            right: padding.right,
            height: Math.min(page.innerHeight, slideTableFooter),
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
    </SlideTableContext.Provider>
  );
}
