import type { IHeaderParams } from "ag-grid-community";
import { bindScaledColumnResize } from "./board-table-grid";

export type SqlTableHeaderOptions = {
  definition: { id: string; name: string };
  editable: boolean;
  sortable?: boolean;
  selected?: boolean;
  formulaSelected?: boolean;
  formulaDisabled?: boolean;
  referenced?: boolean;
  align?: "left" | "center" | "right";
  direction?: "asc" | "desc";
  openEditor?: () => void;
  openFormula?: (trigger: HTMLButtonElement) => void;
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
  private formula?: HTMLButtonElement;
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
    this.name.dataset.columnName = params.definition.id;
    if (this.name instanceof HTMLButtonElement) {
      this.name.type = "button";
      this.name.addEventListener("click", () => this.params.openEditor?.());
    }
    title.append(this.name);
    if (params.editable && params.openFormula) {
      const formula = (this.formula = document.createElement("button"));
      formula.type = "button";
      formula.className =
        "sql-table-column-action sql-table-column-formula nodrag";
      formula.dataset.columnFormula = params.definition.id;
      formula.textContent = "ƒ";
      formula.setAttribute("aria-haspopup", "dialog");
      formula.addEventListener("click", (event) => {
        event.stopPropagation();
        this.params.openFormula?.(formula);
      });
      title.append(formula);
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
    this.name.textContent = column.name;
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
      Boolean(this.params.selected || this.params.formulaSelected),
    );
    this.element.classList.toggle(
      "is-referenced",
      Boolean(this.params.referenced),
    );
    if (this.name instanceof HTMLButtonElement) {
      this.name.setAttribute(
        "aria-label",
        `Редактировать столбец ${column.name}`,
      );
      this.name.setAttribute(
        "aria-expanded",
        String(Boolean(this.params.selected)),
      );
    }
    if (this.formula) {
      const label = `Формула столбца ${column.name}`;
      this.formula.setAttribute("aria-label", label);
      this.formula.setAttribute(
        "aria-expanded",
        String(Boolean(this.params.formulaSelected)),
      );
      this.formula.disabled = Boolean(this.params.formulaDisabled);
      this.formula.title = this.params.formulaDisabled
        ? "Достигнут предел столбцов таблицы"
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
    if (!this.formula) return false;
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
      Boolean(params.openFormula) !== Boolean(this.params.openFormula) ||
      params.sortable !== this.params.sortable
    )
      return false;
    this.params = params;
    this.sync();
    return true;
  }
}
