import type { IHeaderParams } from "ag-grid-community";
import type { TableFormatStyle } from "../../shared/visual-table-format";
import type { SortPriority } from "../../shared/table-sort";
import { ariaSort, sortArrow, sortDescription } from "./table-sort-display";
import { formatShortcut } from "../shortcuts";
import { formatInk, tableVerticalAlign } from "./table-format-view";
import { fontStack } from "./text-fonts";
import { bindScaledColumnResize } from "./table-column-resize";
import { editTableColumnName } from "./table-column-rename";

export type SqlTableHeaderOptions = {
  definition: { id: string; name: string; width?: number; autoName?: boolean };
  editable: boolean;
  plain?: boolean;
  /** Manual first-row cells can be empty even when the column has a formula name. */
  manualCaption?: string;
  emptyName?: () => string | undefined;
  sortable?: boolean;
  /** Slide selection toggles editing without changing the caption's line breaks. */
  reserveActions?: boolean;
  selected?: boolean;
  actionSelected?: boolean;
  referenced?: boolean;
  align?: "left" | "center" | "right";
  format?: TableFormatStyle;
  order?: SortPriority;
  openEditor?: () => void;
  rename?: (name: string) => boolean;
  openAction?: (trigger: HTMLButtonElement) => void;
  sort: () => void;
  register?: (header: SqlTableHeader) => void;
  unregister?: (header: SqlTableHeader) => void;
};
type HeaderParams = IHeaderParams & SqlTableHeaderOptions;

/** Update title and selection in place without rebuilding the grid or moving focus. */
export class SqlTableHeader {
  private element = document.createElement("div");
  private title = document.createElement("div");
  private params!: HeaderParams;
  private name!: HTMLButtonElement | HTMLSpanElement;
  private caption!: HTMLSpanElement;
  private action?: HTMLButtonElement;
  private sort?: HTMLButtonElement;
  private unbindResize?: () => void;

  init(params: HeaderParams) {
    this.params = params;
    this.unbindResize = bindScaledColumnResize(params);
    this.element.className = "sql-table-column-header";
    this.title.className = "sql-table-column-title";
    this.element.append(this.title);
    this.element.addEventListener("pointerdown", (event) =>
      event.stopPropagation(),
    );
    this.title.addEventListener("dblclick", (event) => {
      if (!this.params.plain || !this.params.rename || !(this.name instanceof HTMLButtonElement)) return;
      event.stopPropagation();
      this.editCaption(event);
    });
    this.buildTitle();
    this.sync();
    params.register?.(this);
  }
  private editCaption(event: MouseEvent | KeyboardEvent) {
    const { definition, rename, manualCaption, emptyName } = this.params;
    if (rename && this.name instanceof HTMLButtonElement)
      editTableColumnName(this.name, event, definition.name, rename, manualCaption, emptyName?.());
  }
  private buildTitle() {
    const params = this.params;
    this.action = undefined;
    this.sort = undefined;
    const title = document.createDocumentFragment();
    this.name = document.createElement(params.editable ? "button" : "span");
    this.name.className = "sql-table-column-name";
    this.caption = document.createElement("span");
    this.name.append(this.caption);
    this.name.dataset.columnName = params.definition.id;
    if (this.name instanceof HTMLButtonElement) {
      this.name.type = "button";
      const button = this.name;
      button.addEventListener("click", (event) => {
        const { rename, openEditor } = this.params;
        if (!rename || (event.altKey && openEditor)) {
          event.stopPropagation();
          openEditor?.();
        } else if (!this.params.plain || !event.detail) {
          // In a plain row, pointer clicks select the cell. Keyboard
          // activation and the explicit Rename command still edit directly.
          this.editCaption(event);
        }
      });
    }
    title.append(this.name);
    // Empty spans share the buttons' geometry, including the narrow and
    // centered layouts. Read-only slides have no focusable editing controls.
    const reserve = (kind: "formula" | "sort") => {
      if (!params.reserveActions) return;
      const space = document.createElement("span");
      space.className = `sql-table-column-action sql-table-column-${kind}`;
      space.setAttribute("aria-hidden", "true");
      title.append(space);
    };
    if (params.editable && params.openAction) {
      const action = (this.action = document.createElement("button"));
      action.type = "button";
      action.className =
        "sql-table-column-action sql-table-column-formula nodrag";
      action.dataset.columnFormula = params.definition.id;
      action.addEventListener("click", (event) => {
        event.stopPropagation();
        this.params.openAction?.(action);
      });
      title.append(action);
    } else if (params.openAction) reserve("formula");
    if (params.sortable ?? params.editable) {
      const sort = (this.sort = document.createElement("button"));
      sort.type = "button";
      sort.className = "sql-table-column-action sql-table-column-sort nodrag";
      sort.addEventListener("click", () => this.params.sort());
      title.append(sort);
    } else {
      reserve("sort");
      params.eGridHeader.removeAttribute("aria-sort");
    }
    this.title.replaceChildren(title);
  }
  private sync() {
    const column = this.params.definition;
    const caption = this.params.manualCaption ?? column.name;
    this.element.dataset.caption = caption;
    if (!this.params.plain && column.autoName) this.caption.dataset.placeholder = column.name;
    else delete this.caption.dataset.placeholder;
    this.element.toggleAttribute(
      "data-auto-width",
      column.width === undefined && !this.params.reserveActions,
    );
    if (
      !this.caption.hasAttribute("contenteditable") &&
      this.caption.textContent !== caption
    )
      this.caption.textContent = caption;
    this.name.title = caption;
    const format = this.params.format ?? {};
    const cell = this.params.eGridHeader.style;
    cell.backgroundColor = format.background ?? "";
    cell.setProperty("--table-header-color", formatInk(format) ?? "");
    cell.setProperty("--table-header-font-family", format.fontFamily ? fontStack(format.fontFamily) : "");
    cell.setProperty("--table-header-font-size", format.fontSize ? `${format.fontSize}px` : "");
    cell.setProperty("--table-header-line-height", format.lineHeight?.toString() ?? "");
    cell.setProperty("--table-header-weight", format.bold ? "700" : "");
    this.name.style.fontStyle = format.italic ? "italic" : "";
    this.name.style.textDecoration = format.underline ? "underline" : "";
    this.name.style.textAlign = this.params.align ?? "";
    this.name.style.alignSelf = tableVerticalAlign(format.verticalAlign);
    this.name.style.marginBlock = format.verticalAlign ? "4px" : "";
    this.element.classList.toggle(
      "is-right-aligned",
      this.params.align === "right",
    );
    this.element.classList.toggle(
      "is-center-aligned",
      this.params.align === "center",
    );
    this.element.classList.toggle(
      "is-editing",
      Boolean(this.params.selected || this.params.actionSelected),
    );
    this.element.classList.toggle(
      "is-referenced",
      Boolean(this.params.referenced),
    );
    if (this.name instanceof HTMLButtonElement) {
      if (this.params.rename) {
        const gesture = this.params.plain ? "Двойной клик" : "Клик";
        const settings = this.params.openEditor ? `, ${formatShortcut("Alt+клик")} — настройки` : "";
        this.name.title = caption ? `${caption} · ${gesture} — переименовать${settings}` : "Двойной клик — ввести текст";
      }
      this.name.setAttribute(
        "aria-label",
        `${this.params.rename ? "Переименовать" : "Редактировать"} столбец ${column.name}`,
      );
      this.name.setAttribute(
        "aria-expanded",
        String(Boolean(this.params.selected)),
      );
    }
    if (this.action) {
      const label = `Формула столбца ${column.name}`;
      this.action.textContent = "ƒ";
      this.action.setAttribute("aria-label", label);
      this.action.setAttribute("aria-haspopup", "dialog");
      this.action.setAttribute(
        "aria-expanded",
        String(Boolean(this.params.actionSelected)),
      );
      this.action.title = label;
    }
    if (this.sort) {
      const { order } = this.params;
      this.sort.classList.toggle("is-sorted", !!order);
      this.params.eGridHeader.setAttribute("aria-sort", ariaSort(order));
      this.sort.textContent = sortArrow(order);
      if (order?.priority !== undefined) {
        const number = document.createElement("b");
        number.setAttribute("aria-hidden", "true");
        number.textContent = String(order.priority);
        this.sort.append(number);
      }
      this.sort.setAttribute("aria-label", `Сортировка: ${column.name}`);
      this.sort.setAttribute("aria-description", sortDescription(order));
      this.sort.dataset.tooltip = `${column.name} · ${sortDescription(order)}`;
    }
  }
  getGui() {
    return this.element;
  }
  get nameButton() {
    return this.name instanceof HTMLButtonElement ? this.name : undefined;
  }
  startRename() {
    if (this.params.rename) this.nameButton?.click();
  }
  handleKeyboard(event: KeyboardEvent) {
    if (!this.action && !this.sort && !this.params.plain) return false;
    const { manualCaption, rename, eGridHeader } = this.params;
    if ((manualCaption !== undefined || this.caption.hasAttribute("data-placeholder")) &&
        rename && this.name instanceof HTMLButtonElement &&
        (event.target === eGridHeader || event.target === this.name) &&
        !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
        !event.ctrlKey && !event.metaKey && !event.altKey &&
        (event.key === "Enter" || event.key === "F2" || [...event.key].length === 1)) {
      event.preventDefault();
      this.editCaption(event);
      return true;
    }
    const buttons = Array.from(
      this.element.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
    );
    const index = buttons.findIndex((button) => button === event.target);
    if (event.key === "Tab") {
      const next = buttons[index + (event.shiftKey ? -1 : 1)];
      if (!next) return false;
      event.preventDefault();
      next.focus();
      return true;
    }
    return index >= 0 && (event.key === "Enter" || event.key === " ");
  }
  update(options: SqlTableHeaderOptions) {
    return this.refresh({ ...this.params, ...options });
  }
  destroy() {
    this.unbindResize?.();
    this.params.unregister?.(this);
  }
  refresh(params: HeaderParams) {
    if (params.definition.id !== this.params.definition.id) return false;
    const rebuild =
      params.editable !== this.params.editable ||
      Boolean(params.openAction) !== Boolean(this.params.openAction) ||
      params.sortable !== this.params.sortable ||
      params.reserveActions !== this.params.reserveActions;
    this.params = params;
    if (rebuild) this.buildTitle();
    this.sync();
    return true;
  }
}
