import { CalendarBlank, CaretDown, Check, Clock, Hash, Percent, TextAa } from "@phosphor-icons/react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import type { TableColumnOptions, TableFormat } from "../../shared/tableTypes";
import ShapeFieldMenu from "./ShapeFieldMenu";
import { Choice, Draft } from "./TableSettingFields";
import "./table-settings.css";
import "./table-value-format-menu.css";

export const tableValueFormats = [
  { value: "auto", label: "Авто" },
  { value: "number", label: "Число" },
  { value: "compact", label: "Компактно · 34.1k" },
  { value: "percent", label: "Процент · 0,12 → 12%" },
  { value: "percent100", label: "Процент · 12 → 12%" },
  { value: "currency", label: "Валюта" },
  { value: "date", label: "Дата" },
  { value: "datetime", label: "Дата и время · UTC" },
  { value: "duration", label: "Длительность · секунды" },
  { value: "text", label: "Текст" },
] satisfies { value: TableFormat; label: string }[];

export function hasPrecision(format: TableFormat) {
  return !["auto", "text", "date", "datetime"].includes(format);
}

type Settings = {
  options: TableColumnOptions;
  set: (patch: Partial<TableColumnOptions>) => void;
};

export function TableNumberFields({
  options, set, disabled,
}: Settings & { disabled: boolean }) {
  return (
    <>
      <Draft
        label="Знаков после запятой"
        caption="Точность"
        value={options.decimals?.toString() ?? ""}
        placeholder="Авто"
        numeric
        integer
        min={0}
        max={12}
        disabled={disabled}
        change={(decimals) => set({ decimals: decimals === "" ? undefined : Number(decimals) })}
      />
      {options.format === "currency" && (
        <Choice
          label="Валюта"
          value={options.currency ?? "RUB"}
          disabled={disabled}
          options={[
            { value: "RUB", label: "₽ · RUB" },
            { value: "USD", label: "$ · USD" },
            { value: "EUR", label: "€ · EUR" },
          ]}
          change={(currency) => set({ currency: currency as TableColumnOptions["currency"] })}
        />
      )}
    </>
  );
}

export default function TableValueFormatMenu({
  grid, numeric, dateColumn, options, set,
}: Settings & { grid: HTMLElement; numeric: boolean; dateColumn?: boolean }) {
  const format = options.format ?? (numeric ? "compact" : "auto");
  const date = format === "date" || format === "datetime";
  const Icon = date || (format === "auto" && (dateColumn || options.dataType === "date")) ? CalendarBlank
    : format === "percent" || format === "percent100" ? Percent
    : format === "duration" ? Clock
    : hasPrecision(format) || (format === "auto" && numeric) ? Hash : TextAa;
  const original = "Исходное значение";
  return (
    <ShapeFieldMenu
      label="Формат значения"
      description={format === "auto" ? original : tableValueFormats.find(item => item.value === format)?.label ?? original}
      triggerClassName="table-format-type"
      trigger={<><Icon size={16} aria-hidden="true" /><CaretDown size={10} aria-hidden="true" /></>}
      container={grid.closest<HTMLElement>(".board-workspace")}
      controlsClassName="table-settings table-value-format-fields"
      onReturnToEditor={() => grid.focus({ preventScroll: true })}
    >
      <Menu.RadioGroup value={format} aria-label="Формат значения">
        {tableValueFormats.map(({ value, label }) => {
          if (value !== format && value !== "auto" && value !== "text" && hasPrecision(value) !== numeric)
            return null;
          return (
            <Menu.RadioItem key={value} value={value} asChild onSelect={event => {
              // Keep precision and currency within reach after picking a number format.
              if (hasPrecision(value)) event.preventDefault();
              if (format !== value) set({ format: value });
            }}>
              <button type="button">
                {value === "auto" ? original : label}
                <Menu.ItemIndicator><Check size={14} weight="bold" aria-hidden="true" /></Menu.ItemIndicator>
              </button>
            </Menu.RadioItem>
          );
        })}
      </Menu.RadioGroup>
      {hasPrecision(format) && <TableNumberFields options={options} set={set} disabled={false} />}
    </ShapeFieldMenu>
  );
}
