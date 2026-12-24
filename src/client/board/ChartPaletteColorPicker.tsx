import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check } from "@phosphor-icons/react";
import type { ChartSpec } from "../../shared/types";
import { chartPalette } from "../../shared/chart-appearance";
import { barLabelInk } from "./chart-surface";
import { useColorEdit } from "../colors/color-edit";

type Props = {
  spec: ChartSpec;
  label: string;
  value: string;
  disabled: boolean;
  onChange: (color: string) => void;
};

// Build the swatches only for the open menu, even with many series.
function PaletteOptions({
  spec,
  value,
  onChange,
}: Pick<Props, "spec" | "value" | "onChange">) {
  const palette = chartPalette(spec);
  const colors = [...new Set(palette.colors.map((hex) => hex.toLowerCase()))];
  return (
    <Menu.RadioGroup
      aria-label={palette.name}
      value={value.toLowerCase()}
      onValueChange={onChange}
      style={{
        gridTemplateColumns: `repeat(${Math.min(colors.length, 6)}, 28px)`,
      }}
    >
      {colors.map((hex) => (
        <Menu.RadioItem
          key={hex}
          value={hex}
          onSelect={(event) => event.preventDefault()}
          aria-label={`${palette.name} · ${hex.toUpperCase()}`}
          title={hex.toUpperCase()}
          textValue={hex}
          style={{ backgroundColor: hex, color: barLabelInk(hex) }}
        >
          <Menu.ItemIndicator>
            <Check size={16} weight="bold" aria-hidden="true" />
          </Menu.ItemIndicator>
        </Menu.RadioItem>
      ))}
    </Menu.RadioGroup>
  );
}

export default function ChartPaletteColorPicker({
  label,
  disabled,
  ...options
}: Props) {
  const edit = useColorEdit();
  return (
    <Menu.Root onOpenChange={edit.onOpenChange}>
      <Menu.Trigger
        className="miracle-color-trigger is-compact"
        aria-label={label}
        title={options.value.toUpperCase()}
        disabled={disabled}
      >
        <span
          className="miracle-color-chip"
          style={{ backgroundColor: options.value }}
        />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="menu-surface chart-palette-menu nodrag nopan nowheel nokey"
          sideOffset={5}
          collisionPadding={8}
          aria-label={label}
          onKeyDown={(event) => event.stopPropagation()}
          onKeyUp={(event) => event.stopPropagation()}
        >
          <PaletteOptions {...options} onChange={(color) => edit.apply(() => options.onChange(color))} />
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
