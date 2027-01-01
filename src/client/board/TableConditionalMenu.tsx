import { Gradient } from "@phosphor-icons/react";
import ShapeFieldMenu from "./ShapeFieldMenu";
import TableConditionalControls, {
  tableCellDisplays,
  type TableConditionalProps,
} from "./TableConditionalControls";
import "./table-settings.css";

const label = "Условное форматирование";

export default function TableConditionalMenu({
  grid, numeric, options, set,
}: Omit<TableConditionalProps, "disabled"> & { grid: HTMLElement }) {
  const display = tableCellDisplays.find(item => item.value === (options.display ?? "auto"));
  const active = display && display.value !== "auto";
  return (
    <ShapeFieldMenu
      label={label}
      description={display?.label ?? "Обычный текст"}
      trigger={<Gradient size={17} weight={active ? "fill" : "regular"} aria-hidden="true" />}
      triggerClassName={active ? "table-conditional-active" : undefined}
      container={grid.closest<HTMLElement>(".board-workspace")}
      controlsClassName="table-settings table-conditional-fields"
      onReturnToEditor={() => grid.focus({ preventScroll: true })}
    >
      <TableConditionalControls options={options} set={set} numeric={numeric} disabled={false} />
    </ShapeFieldMenu>
  );
}
