import { VISUAL_TABLE_LIMITS } from "../../shared/visual-table";

const { specBytes, columns, cellLength, edits: maxRows } = VISUAL_TABLE_LIMITS;
const selectionType = "application/x-miracle-table-selection";

/** Text-only writes (the context menu) cannot mark a literal multiline cell. */
export function plainTableClipboardText(text: string, single: boolean) {
  return single && /[\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Plain text remains usable outside Miracle. The optional marker distinguishes
 * literal tabs/newlines in one cell from separators in a copied rectangle. */
export function writeTableClipboard(data: DataTransfer, text: string, single: boolean) {
  data.setData("text/plain", text);
  try {
    data.setData(selectionType, single ? "cell" : "range");
  } catch {
    data.setData("text/plain", plainTableClipboardText(text, single));
  }
}

export function readTableClipboard(data: DataTransfer) {
  if (data.types && !data.types.includes("text/plain")) return;
  const text = data.getData("text/plain");
  const kind = data.types?.includes(selectionType) ? data.getData(selectionType) : undefined;
  if (kind === "cell" || (!kind && !/[\t\r\n]/.test(text))) {
    if (text.length > cellLength) throw new Error(`В ячейке может быть не более ${cellLength} символов.`);
    return [[text]];
  }
  return parseTableClipboardText(text, kind === "range");
}

function separator(char: string) {
  return char === "\t" || char === "\r" || char === "\n";
}

// A pair of double quotes inside a quoted field represents one literal quote.
function closingQuote(text: string, start: number) {
  let end = text.indexOf('"', start + 1);
  while (end >= 0 && text[end + 1] === '"') end = text.indexOf('"', end + 2);
  return end;
}

/** Excel terminates the last row with a newline. A copied Miracle range
 * uses newlines only between rows, so its final blank row must be kept. */
export function parseTableClipboardText(text: string, keepLastRow = false): string[][] {
  if (text.length > specBytes || new TextEncoder().encode(text).byteLength > specBytes)
    throw new Error("Скопированный диапазон превышает 1 МиБ. Выберите меньше ячеек.");

  const rows: string[][] = [];
  let row: string[] = [];
  let width = 0;
  let i = 0;
  while (true) {
    let value: string;
    if (text[i] === '"') {
      const end = closingQuote(text, i);
      if (end < 0 || (end + 1 < text.length && !separator(text[end + 1]))) {
        // Plain text copied from an editor can start with a literal quote.
        if (i !== 0 || /[\t\r\n]/.test(text))
          throw new Error("Неверные кавычки в скопированном диапазоне.");
        value = text;
        i = text.length;
      } else {
        value = text.slice(i + 1, end).replaceAll('""', '"');
        i = end + 1;
      }
    } else {
      const start = i;
      while (i < text.length && !separator(text[i])) i++;
      value = text.slice(start, i);
    }

    if (value.length > cellLength)
      throw new Error(`В ячейке может быть не более ${cellLength} символов.`);
    row.push(value);
    const delimiter = text[i++];
    if (delimiter === "\t") {
      if (row.length >= columns) throw new Error(`В таблице может быть не более ${columns} столбцов.`);
      continue;
    }

    rows.push(row);
    if (rows.length > maxRows) throw new Error("Слишком много строк для вставки. Выберите меньший диапазон.");
    width = Math.max(width, row.length);
    if (delimiter === "\r" && text[i] === "\n") i++;
    if (delimiter === undefined || (!keepLastRow && i === text.length)) break;
    row = [];
  }
  for (const fields of rows) {
    while (fields.length < width) fields.push("");
  }
  return rows;
}
