import type { JupyterCell, JupyterNotebook } from "./jupyter.js";
import { jsonValuesEqual } from "./json-values.js";

export const sourceText = (source: JupyterCell["source"]) =>
  Array.isArray(source) ? source.join("") : source;

// nbformat 4.0–4.4 did not require IDs. Bind positional references to the
// revision they were observed in so a later read cannot select another cell.
export function notebookCellId(cell: Pick<JupyterCell, "id">, index: number, lastModified: string) {
  return cell.id && /^[A-Za-z0-9_-]{1,64}$/.test(cell.id)
    ? cell.id
    : `legacy:${index}:${lastModified}`;
}

export function notebookCellLockMatches(lockId: string, cellId: string) {
  return notebookCellLockId(lockId) === notebookCellLockId(cellId);
}

export function notebookCellLockId(id: string) {
  const position = /^legacy:(\d+):/.exec(id);
  return position ? "legacy:" + position[1] : id;
}

// Jupyter derives code-cell trust from its signature when reading the file.
// Compare the saved nbformat fields independently of that flag and JSON key order.
function savedCell(cell: JupyterCell) {
  const metadata = cell.cell_type === "code" && typeof cell.metadata?.trusted === "boolean"
    ? { ...cell.metadata, trusted: undefined }
    : cell.metadata;
  return { ...cell, source: sourceText(cell.source), metadata };
}

export function notebookCellsEqual(a: JupyterCell, b: JupyterCell) {
  return jsonValuesEqual(savedCell(a), savedCell(b));
}

export function notebookContentsEqual(a: JupyterNotebook | null, b: JupyterNotebook | null) {
  if (a === b) return true;
  if (!a || !b || a.cells.length !== b.cells.length) return false;
  const { cells: left, ...leftHeader } = a;
  const { cells: right, ...rightHeader } = b;
  return jsonValuesEqual(leftHeader, rightHeader) &&
    left.every((cell, index) => notebookCellsEqual(cell, right[index]));
}

export function clearCellOutput(cell: JupyterCell): JupyterCell {
  return cell.cell_type === "code"
    ? { ...cell, execution_count: null, outputs: [] }
    : cell;
}

export function newCell(minor: number, template?: JupyterCell): JupyterCell {
  const cell: JupyterCell = template
    ? structuredClone(template)
    : {
        cell_type: "code",
        metadata: {},
        source: "",
        execution_count: null,
        outputs: [],
      };
  if (minor >= 5) cell.id = crypto.randomUUID();
  else delete cell.id;
  return cell;
}

// Code cells cannot contain top-level attachments in nbformat. Keep Markdown
// assets in valid metadata across a type change, including save and reopen.
const stashedAttachments = "miracle.markdownAttachments";
function attachmentsOf(cell: JupyterCell): Record<string, unknown> {
  const data = cell.attachments ?? cell.metadata[stashedAttachments];
  return data && typeof data === "object" && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : {};
}
export function asCellType(
  cell: JupyterCell,
  type: "code" | "markdown",
): JupyterCell {
  if (cell.cell_type === type) return cell;
  const next: JupyterCell = {
    ...cell,
    cell_type: type,
    metadata: { ...cell.metadata },
  };
  const attachments = attachmentsOf(cell);
  if (type === "code") {
    if (Object.keys(attachments).length)
      next.metadata[stashedAttachments] = attachments;
    delete next.attachments;
    return clearCellOutput(next);
  }
  delete next.outputs;
  delete next.execution_count;
  if (Object.keys(attachments).length) next.attachments = attachments;
  delete next.metadata[stashedAttachments];
  return next;
}

export function splitNotebookCell(
  cell: JupyterCell,
  minor: number,
  cursorPos: number,
): [JupyterCell, JupyterCell] | null {
  const source = sourceText(cell.source);
  if (
    !Number.isInteger(cursorPos) ||
    cursorPos < 0 ||
    cursorPos > source.length ||
    (source.codePointAt(cursorPos - 1) ?? 0) > 0xffff
  )
    return null;
  const first = clearCellOutput({
    ...cell,
    source: source.slice(0, cursorPos),
  });
  return [first, newCell(minor, { ...first, source: source.slice(cursorPos) })];
}

export function mergedCell(
  first: JupyterCell,
  second: JupyterCell,
): JupyterCell | null {
  const left = sourceText(first.source),
    right = sourceText(second.source);
  const a = attachmentsOf(first),
    b = attachmentsOf(second);
  // A single Markdown attachment name cannot refer to two different assets.
  for (const name of Object.keys(b)) {
    if (
      Object.hasOwn(a, name) &&
      JSON.stringify(a[name]) !== JSON.stringify(b[name])
    )
      return null;
  }
  const metadata = { ...second.metadata, ...first.metadata };
  const tags = [first.metadata.tags, second.metadata.tags].filter(
    Array.isArray,
  );
  if (tags.length) metadata.tags = [...new Set(tags.flat())];
  delete metadata[stashedAttachments];
  const next = clearCellOutput({
    ...first,
    metadata,
    source:
      left +
      (left && right && !left.endsWith("\n") && !right.startsWith("\n")
        ? "\n"
        : "") +
      right,
  });
  const attachments = { ...a, ...b };
  if (Object.keys(attachments).length) {
    if (first.cell_type === "code")
      next.metadata[stashedAttachments] = attachments;
    else next.attachments = attachments;
  }
  return next;
}

// A clean remote refresh may reorder cells while a CodeMirror editor has focus.
// Prefer nbformat ids. Older notebooks need a best-effort match on source, then position.
export function refreshedCellKeys(
  previous: JupyterCell[],
  keys: string[],
  next: JupyterCell[],
): string[] {
  const matchKey = (cell: JupyterCell) =>
    cell.id
      ? "id:" + cell.id
      : JSON.stringify([cell.cell_type, sourceText(cell.source)]);
  const byIdentity = new Map<string, number[]>();
  for (let i = previous.length - 1; i >= 0; i--) {
    const identity = matchKey(previous[i]);
    const positions = byIdentity.get(identity);
    if (positions) positions.push(i);
    else byIdentity.set(identity, [i]);
  }
  const matches = next.map((cell) => byIdentity.get(matchKey(cell))?.pop());
  const claimed = new Set(matches);
  return matches.map((old, index) => {
    if (old !== undefined) return keys[old];
    if (
      !claimed.has(index) &&
      previous[index] &&
      !previous[index].id &&
      !next[index].id &&
      previous[index].cell_type === next[index].cell_type
    )
      return keys[index];
    return crypto.randomUUID();
  });
}
