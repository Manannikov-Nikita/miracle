import { useState, type ReactNode } from "react";
import * as SelectPrimitive from "@radix-ui/react-select";
import { CaretDown, CaretUp, Check } from "@phosphor-icons/react";

interface SelectOption {
  value: string;
  label: string;
  group?: string;
  content?: ReactNode;
  icon?: ReactNode;
  fontFamily?: string;
  disabled?: boolean;
}

interface SelectProps {
  options: SelectOption[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  id?: string;
  "aria-label"?: string;
  className?: string;
  side?: SelectPrimitive.SelectContentProps["side"];
  align?: SelectPrimitive.SelectContentProps["align"];
}

export function Select({
  options,
  value,
  defaultValue,
  onValueChange,
  placeholder = "Выберите значение",
  autoFocus,
  disabled = false,
  required,
  name,
  id,
  "aria-label": ariaLabel,
  className = "",
  side = "bottom",
  align,
}: SelectProps) {
  const [localValue, setLocalValue] = useState(
    defaultValue ?? options.find((option) => !option.disabled)?.value ?? "",
  );
  const selectedValue =
    value ??
    (options.some((option) => option.value === localValue)
      ? localValue
      : (options.find((option) => !option.disabled)?.value ?? ""));
  const hasSelection = options.some((option) => option.value === selectedValue);
  // Radix reserves the empty string for its placeholder. Prefixing every item
  // also supports an explicit "none" option without colliding with real IDs.
  const encode = (optionValue: string) => `option:${optionValue}`;
  // Radix also mounts its items in a detached tree while closed. Keep long
  // font catalogs out of that tree until the user opens the list.
  const [open, setOpen] = useState(false);
  const grouped = options.some((option) => option.group);
  const large = grouped && options.length > 40;
  const item = (option: SelectOption) => (
    <SelectPrimitive.Item
      key={option.value}
      value={encode(option.value)}
      disabled={option.disabled}
      textValue={option.label}
      style={option.fontFamily ? { fontFamily: option.fontFamily } : undefined}
      className="select-item menu-item"
    >
      <SelectPrimitive.ItemIndicator className="select-indicator">
        <Check size={13} weight="bold" />
      </SelectPrimitive.ItemIndicator>
      {option.icon}
      <SelectPrimitive.ItemText>
        {option.content ?? option.label}
      </SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  );
  function renderOptions() {
    if (!grouped) return options.map(item);
    if (large && !open)
      return options.filter((o) => o.value === selectedValue).map(item);
    const groups = new Map<string | undefined, SelectOption[]>();
    for (const option of options) {
      const group = groups.get(option.group);
      if (group) group.push(option);
      else groups.set(option.group, [option]);
    }
    return Array.from(groups, ([label, items]) =>
      label ? (
        <SelectPrimitive.Group key={label}>
          <SelectPrimitive.Label className="select-group-label">
            {label}
          </SelectPrimitive.Label>
          {items.map(item)}
        </SelectPrimitive.Group>
      ) : (
        items.map(item)
      ),
    );
  }

  return (
    <>
      <SelectPrimitive.Root
        onOpenChange={large ? setOpen : undefined}
        value={hasSelection ? encode(selectedValue) : ""}
        onValueChange={(next) => {
          const decoded = next.slice("option:".length);
          setLocalValue(decoded);
          onValueChange?.(decoded);
        }}
        disabled={disabled}
        required={required}
      >
        <SelectPrimitive.Trigger
          id={id}
          autoFocus={autoFocus}
          aria-label={ariaLabel}
          className={`select-trigger ${className}`}
        >
          <SelectPrimitive.Value placeholder={placeholder} />
          <SelectPrimitive.Icon className="select-chevron">
            <CaretDown size={13} />
          </SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>
        <SelectPrimitive.Portal>
          <SelectPrimitive.Content
            className="select-content menu-surface nodrag nopan nowheel nokey"
            data-grouped={grouped || undefined}
            position="popper"
            side={side}
            align={align}
            sideOffset={6}
            collisionPadding={8}
            onKeyDown={(event) => event.stopPropagation()}
            onKeyUp={(event) => event.stopPropagation()}
          >
            <SelectPrimitive.ScrollUpButton className="select-scroll-button">
              <CaretUp size={13} />
            </SelectPrimitive.ScrollUpButton>
            <SelectPrimitive.Viewport className="select-viewport">
              {renderOptions()}
            </SelectPrimitive.Viewport>
            <SelectPrimitive.ScrollDownButton className="select-scroll-button">
              <CaretDown size={13} />
            </SelectPrimitive.ScrollDownButton>
          </SelectPrimitive.Content>
        </SelectPrimitive.Portal>
      </SelectPrimitive.Root>
      {name && (
        <input
          type="hidden"
          name={name}
          value={selectedValue}
          disabled={disabled}
        />
      )}
    </>
  );
}
