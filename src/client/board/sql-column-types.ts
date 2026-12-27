import { CheckSquare, Hash, TextAa } from "@phosphor-icons/react";
import type { VisualTableSpec } from "../../shared/visual-table";

export const columnTypes = {
  number: { icon: Hash, label: "Число" },
  text: { icon: TextAa, label: "Текст" },
  boolean: { icon: CheckSquare, label: "Да / нет" },
};

export function nextColumnName(spec: VisualTableSpec) {
  const names = new Set(
    spec.columns.map((column) => column.name.toLocaleLowerCase()),
  );
  let index = spec.columns.length + 1;
  while (names.has(`столбец ${index}`)) index++;
  return `Столбец ${index}`;
}
