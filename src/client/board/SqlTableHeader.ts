import type { IHeaderParams } from "ag-grid-community";
import { bindScaledColumnResize } from "./board-table-grid";
import { columnTypes } from "./sql-column-types";
import { editTableColumnName } from "./table-column-rename";

export type SqlTableHeaderOptions = {
  definition: { id: string; name: string };
  editable: boolean;
  sortable?: boolean;
  selected?: boolean;
  actionSelected?: boolean;
  manualType?: keyof typeof columnTypes;
  formulaDisabled?: boolean;
  referenced?: boolean;
  align?: "left" | "center" | "right";
  direction?: "asc" | "desc";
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
  private params!: HeaderParams;
  private name!: HTMLButtonElement | HTMLSpanElement;
  private caption = document.createElement("span");
  private action?: HTMLButtonElement;
  private sort?: HTMLButtonElement;
  private unbindResize?: () => void;

  init(params: HeaderParams) {
    this.params = params;
    this.unbindResize = bindScaledColumnResize(params);
    this.element.className = "sql-table-column-header";
    const title = document.createElement("div");
    title.className = "sql-table-column-title";
    this.name = document.createElement(params.editable ? "button" : "span");
    this.name.className = "sql-table-column-name";
    this.name.append(this.caption);
    this.name.dataset.columnName = params.definition.id;
    if (this.name instanceof HTMLButtonElement) {
      this.name.type = "button";
      const button = this.name;
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        const { definition, rename, openEditor } = this.params;
        if (!rename || (event.altKey && openEditor)) openEditor?.();
        else editTableColumnName(button, event, definition.name, rename);
      });
    }
    title.append(this.name);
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
    }
    if (params.sortable ?? params.editable) {
      const sort = (this.sort = document.createElement("button"));
      sort.type = "button";
      sort.className = "sql-table-column-action sql-table-column-sort nodrag";
      sort.title = "Сортировка по столбцу";
      sort.addEventListener("click", () => this.params.sort());
      title.append(sort);
    }
    this.element.append(title);
    this.element.addEventListener("pointerdown", (event) =>
      event.stopPropagation(),
    );
    this.sync();
    params.register?.(this);
  }
  private sync() {
    const column = this.params.definition;
    this.element.dataset.caption = column.name;
    if (!this.caption.hasAttribute("contenteditable"))
      this.caption.textContent = column.name;
    this.name.title = column.name;
    this.name.style.textAlign = this.params.align ?? "";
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
        this.name.title = this.params.openEditor
          ? `${column.name} · Клик — переименовать, Alt + клик — настройки`
          : `${column.name} · Клик — переименовать`;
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
      const type = this.params.manualType;
      const label = `${type ? "Тип" : "Формула"} столбца ${column.name}`;
      this.action.textContent = type ? columnTypes[type].symbol : "ƒ";
      this.action.classList.toggle("sql-table-column-type", Boolean(type));
      this.action.setAttribute("aria-label", label);
      this.action.setAttribute("aria-haspopup", type ? "menu" : "dialog");
      this.action.setAttribute(
        "aria-expanded",
        String(Boolean(this.params.actionSelected)),
      );
      this.action.disabled = Boolean(this.params.formulaDisabled);
      this.action.title = this.params.formulaDisabled
        ? "Достигнут предел столбцов таблицы"
        : type
          ? `${columnTypes[type].label} · Изменить тип или задать формулу`
          : label;
    }
    if (this.sort) {
      this.sort.classList.toggle("is-sorted", Boolean(this.params.direction));
      this.params.eGridHeader.setAttribute(
        "aria-sort",
        this.params.direction === "asc"
          ? "ascending"
          : this.params.direction === "desc"
            ? "descending"
            : "none",
      );
      this.sort.textContent =
        this.params.direction === "asc"
          ? "↑"
          : this.params.direction === "desc"
            ? "↓"
            : "↕";
      this.sort.setAttribute("aria-label", `Сортировка: ${column.name}`);
    }
  }
  getGui() {
    return this.element;
  }
  handleKeyboard(event: KeyboardEvent) {
    if (!this.action) return false;
    if (
      event.target === this.action &&
      this.params.manualType &&
      event.key === "ArrowDown"
    ) {
      event.preventDefault();
      this.params.openAction?.(this.action);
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
    if (
      params.definition.id !== this.params.definition.id ||
      params.editable !== this.params.editable ||
      Boolean(params.openAction) !== Boolean(this.params.openAction) ||
      params.sortable !== this.params.sortable
    )
      return false;
    this.params = params;
    this.sync();
    return true;
  }
}
