import type { SortPriority } from "../../shared/table-sort";

export function sortDescription(order?: SortPriority) {
  if (!order) return "Сортировать по возрастанию";
  const next = order.direction === "asc" ? "Сортировать по убыванию" : "Снять сортировку по столбцу";
  return order.priority === undefined ? next : `Приоритет ${order.priority} · ${next}`;
}

export function sortArrow(order?: SortPriority) {
  return !order ? "↕" : order.direction === "asc" ? "↑" : "↓";
}

export function ariaSort(order?: SortPriority) {
  return !order ? "none" : order.direction === "asc" ? "ascending" : "descending";
}
