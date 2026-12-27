import type { ICellEditorComp, ICellEditorParams } from "ag-grid-community";
import type {
  VisualTableRow,
  VisualTableScalar,
} from "../../shared/visual-table";
import { previewTableRowHeight } from "./table-content-size";
import { caretAtClick, editorOffset } from "./text-editor-selection";

type Params = ICellEditorParams<VisualTableRow, VisualTableScalar> & {
  align?: string;
};

const clicked = new WeakMap<HTMLElement, number>();

/** Capture the caret before the grid replaces the displayed text. */
export function rememberTextCellClick(event: MouseEvent) {
  if (!(event.target instanceof Element)) return;
  const cell = event.target.closest<HTMLElement>(
    ".sql-table-text.ag-cell-not-inline-editing",
  );
  if (!cell) return;
  const caret = caretAtClick(cell, event);
  const offset = caret
    ? editorOffset(cell, caret.node, caret.offset)
    : cell.textContent?.length ?? 0;
  clicked.set(cell, offset);
  // Keep the offset through the grid's bubbling double-click handler only.
  setTimeout(() => clicked.delete(cell), 0);
}

export class SqlTableTextEditor
  implements ICellEditorComp<VisualTableRow, VisualTableScalar>
{
  private readonly root = document.createElement("div");
  private readonly input = document.createElement("textarea");
  private params!: Params;
  private cursor?: number;
  private observer?: ResizeObserver;
  private measuredHeight = 0;
  private preview?: ReturnType<typeof previewTableRowHeight>;

  init(params: Params) {
    this.params = params;
    const { input, root } = this;
    root.className = "sql-table-cell-editor";
    root.style.textAlign = params.align ?? "var(--table-row-align, left)";
    input.className = "nodrag nopan nokey";
    input.rows = 1;
    input.spellcheck = false;
    input.setAttribute(
      "aria-label",
      params.colDef.headerName ?? "Значение ячейки",
    );
    const key = params.cellStartedEdit ? params.eventKey : null;
    if (key?.length === 1) input.value = key;
    else if (key !== "Backspace" && key !== "Delete")
      input.value = String(params.value ?? "");
    this.cursor =
      key?.length === 1 || key === "F2"
        ? input.value.length
        : clicked.get(params.eGridCell);
    root.append(input);
    root.dataset.text = input.value;
    input.addEventListener("input", () => {
      root.dataset.text = input.value;
      this.measure();
    });
    input.addEventListener("keydown", (event) => {
      // The grid owns navigation, commit and cancellation. Keep native text
      // selection, undo, IME composition and Shift+Enter inside the textarea.
      const gridKey =
        event.key === "Tab" ||
        event.key === "Escape" ||
        (event.key === "Enter" && !event.shiftKey);
      if (event.isComposing || !gridKey) event.stopPropagation();
    });
  }

  getGui() {
    return this.root;
  }

  private measure() {
    if (!this.root.isConnected) return;
    const height = this.root.offsetHeight;
    if (!height || height === this.measuredHeight) return;
    this.measuredHeight = height;
    this.preview?.resize(height);
  }

  afterGuiAttached() {
    const { api, node, eGridCell } = this.params;
    this.preview = previewTableRowHeight(api, node, eGridCell);
    // Typing updates the row in the same event. Keep observing the mirror
    // for line breaks caused by a column resize or a newly loaded font.
    this.observer = new ResizeObserver(() => this.measure());
    this.observer.observe(this.root);
    this.input.focus({ preventScroll: true });
    if (this.cursor === undefined) this.input.select();
    else this.input.setSelectionRange(this.cursor, this.cursor);
  }

  getValue() {
    const original = this.params.value;
    return this.input.value === String(original ?? "").replace(/\r\n?/g, "\n")
      ? original
      : this.input.value;
  }

  destroy() {
    this.observer?.disconnect();
    this.preview?.restore();
  }
}
