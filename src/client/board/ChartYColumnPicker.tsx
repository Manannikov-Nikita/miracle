import { useId } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { CaretDown, Check } from "@phosphor-icons/react";
import { CHART_METRIC_LIMIT } from "../../shared/chart-appearance";
import "./chart-y-column-picker.css";

type Props = {
  columns: readonly { id: string; name: string }[];
  value: readonly string[];
  onChange: (value: string[]) => void;
  label?: string;
  disabled?: boolean;
};

export function ChartYColumnPicker({
  columns,
  value,
  onChange,
  label = "Столбцы Y",
  disabled = false,
}: Props) {
  const descriptionId = useId();
  const namesById = new Map(columns.map(({ id, name }) => [id, name]));
  const selectedIds = new Set(value);
  const selectedNames = value.map((id) => namesById.get(id) ?? id);
  const summary =
    selectedNames[0] ??
    (columns.length ? "Выбрать столбцы" : "Нет числовых столбцов");
  const description = selectedNames.length ? selectedNames.join(", ") : summary;

  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        className="select-trigger board-y-column-trigger nodrag nopan"
        aria-label={label}
        aria-describedby={descriptionId}
        title={description}
        data-placeholder={!selectedNames.length || undefined}
        disabled={disabled || !columns.length}
      >
        <span className="board-y-column-summary">{summary}</span>
        {selectedNames.length > 1 && (
          <span className="board-y-column-count" aria-hidden="true">
            +{selectedNames.length - 1}
          </span>
        )}
        <CaretDown className="select-chevron" size={13} aria-hidden="true" />
      </DropdownMenu.Trigger>
      <span id={descriptionId} hidden>
        {description}
      </span>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="menu-surface board-y-column-menu nodrag nopan nowheel nokey"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          hideWhenDetached
          onKeyDown={(event) => event.stopPropagation()}
          onKeyUp={(event) => event.stopPropagation()}
        >
          {columns.map(({ id, name }) => {
            const checked = selectedIds.has(id);
            return (
              <DropdownMenu.CheckboxItem
                key={id}
                className="menu-item board-y-column-option"
                checked={checked}
                disabled={
                  disabled || (!checked && value.length >= CHART_METRIC_LIMIT)
                }
                textValue={name}
                title={name}
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={(nextChecked) =>
                  onChange(
                    nextChecked
                      ? [...value, id]
                      : value.filter((key) => key !== id),
                  )
                }
              >
                <span className="board-y-column-check" aria-hidden="true">
                  <DropdownMenu.ItemIndicator asChild>
                    <Check size={11} weight="bold" />
                  </DropdownMenu.ItemIndicator>
                </span>
                <span className="board-y-column-summary">{name}</span>
              </DropdownMenu.CheckboxItem>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
