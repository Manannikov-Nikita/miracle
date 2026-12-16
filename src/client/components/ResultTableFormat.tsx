import { CaretDown, Check, SlidersHorizontal } from "@phosphor-icons/react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import type { TableFormat } from "../../shared/tableTypes";
import { IconButton } from "./UI";

type Option = [TableFormat, string];
const numbers: Option[] = [
  ["compact", "Компактно · 34.1k"],
  ["number", "Число · 34,100"],
  ["auto", "Исходное значение"],
  ["percent", "Процент · 0,12 → 12%"],
  ["percent100", "Процент · 12 → 12%"],
  ["currency", "Валюта · ₽"],
  ["duration", "Длительность · секунды"],
];
const dates: Option[] = [
  ["auto", "Исходное значение"],
  ["date", "Дата"],
  ["datetime", "Дата и время · UTC"],
];

function Choice({ value, label }: { value: string; label: string }) {
  return (
    <Menu.RadioItem value={value} className="workspace-menu-radio">
      {label}
      <Menu.ItemIndicator className="workspace-menu-item-indicator">
        <Check size={14} weight="bold" />
      </Menu.ItemIndicator>
    </Menu.RadioItem>
  );
}

type Target =
  | { column: string; date: boolean }
  | {
      compact: boolean;
      setCompact: (compact: boolean) => void;
      hasNumbers: boolean;
    };

export function ResultTableFormat({
  target,
  format,
  onChange,
}: {
  target: Target;
  format: TableFormat;
  onChange: (format: TableFormat) => void;
}) {
  const column = "column" in target;
  const label = column ? `Формат столбца «${target.column}»` : "Формат таблицы";
  const choices = column && target.date ? dates : numbers;
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <IconButton
          label={label}
          className={column ? "result-column-format" : ""}
        >
          {column ? <CaretDown size={12} /> : <SlidersHorizontal size={16} />}
        </IconButton>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="dropdown-menu workspace-menu"
          align="end"
          sideOffset={4}
          collisionPadding={8}
        >
          {(column || target.hasNumbers) && (
            <>
              <Menu.Label>
                {column ? "Формат столбца" : "Все числовые столбцы"}
              </Menu.Label>
              <Menu.RadioGroup
                value={format}
                onValueChange={(value) => onChange(value as TableFormat)}
              >
                {choices.map(([value, label]) => (
                  <Choice key={value} value={value} label={label} />
                ))}
              </Menu.RadioGroup>
            </>
          )}
          {!column && (
            <>
              {target.hasNumbers && <Menu.Separator />}
              <Menu.Label>Высота строк</Menu.Label>
              <Menu.RadioGroup
                value={target.compact ? "compact" : "comfortable"}
                onValueChange={(value) =>
                  target.setCompact(value === "compact")
                }
              >
                <Choice value="compact" label="Компактная" />
                <Choice value="comfortable" label="Обычная" />
              </Menu.RadioGroup>
            </>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
