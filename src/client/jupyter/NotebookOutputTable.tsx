import { memo, useLayoutEffect, useRef } from "react";
import { notebookHeaderRowCount } from "../../shared/notebook-table";
import type { DisplayOutput } from "./output";

type TableOutput = Extract<DisplayOutput, { type: "table" }>;

// HTML output carries formatted strings, while a data resource declares types.
const isNumber = (text?: string) => !!text && Number.isFinite(Number(text));

function numericColumns(item: TableOutput, body: TableOutput["rows"]) {
  if (item.columnTypes)
    return item.columnTypes.map((type) => type === "number");
  // MultiIndex merges header and index cells. Align its values individually
  // because the same array offset can refer to different columns.
  if (
    !body.length ||
    item.rows.some((row) => row.some((c) => c.colSpan || c.rowSpan))
  )
    return undefined;
  return body[0].map((_, i) =>
    body.every((row) => {
      const text = row[i]?.text;
      return text === "" || text === "NaN" || text === "..." || isNumber(text);
    }),
  );
}

export const NotebookOutputTable = memo(function NotebookOutputTable({
  item,
}: {
  item: TableOutput;
}) {
  const container = useRef<HTMLDivElement>(null);
  const count = notebookHeaderRowCount(item);
  const body = item.rows.slice(count);
  const numeric = numericColumns(item, body);
  const hasIndex =
    body.length > 0 &&
    item.rows.every(
      ([first]) => first?.heading && !first.rowSpan && !first.colSpan,
    );

  useLayoutEffect(() => {
    const viewport = container.current;
    const table = viewport?.querySelector("table");
    if (
      !viewport ||
      !table ||
      !viewport.closest(".jupyter-cell") ||
      typeof ResizeObserver === "undefined"
    )
      return;
    const index = hasIndex && table.rows[0]?.cells[0];
    const observer = new ResizeObserver(() => {
      const width = viewport.clientWidth;
      const wide = table.offsetWidth > width;
      viewport.tabIndex = wide ? 0 : -1;
      // A long text index must not hide the rest of the table in a split pane.
      viewport.toggleAttribute(
        "data-pin-index",
        !!index && wide && index.offsetWidth < width / 3,
      );
    });
    observer.observe(viewport);
    observer.observe(table);
    if (index) observer.observe(index);
    return () => observer.disconnect();
  }, [hasIndex, item]);

  const renderRow = (row: TableOutput["rows"][number], i: number) => (
    <tr key={i}>
      {row.map((cell, j) => {
        const Tag = cell.heading ? "th" : "td";
        const alignRight =
          numeric?.[j] ?? (!cell.heading && isNumber(cell.text));
        return (
          <Tag
            key={j}
            rowSpan={cell.rowSpan}
            colSpan={cell.colSpan}
            data-number={alignRight || undefined}
          >
            {cell.text}
          </Tag>
        );
      })}
    </tr>
  );

  return (
    <div
      ref={container}
      className="notebook-output-table"
      role="region"
      aria-label="Таблица вывода"
    >
      <table>
        {item.caption && <caption>{item.caption}</caption>}
        {count > 0 && <thead>{item.rows.slice(0, count).map(renderRow)}</thead>}
        <tbody>{body.map(renderRow)}</tbody>
      </table>
    </div>
  );
});
