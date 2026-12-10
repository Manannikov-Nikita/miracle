import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { CaretDown } from "@phosphor-icons/react";
import type { ChartSpec } from "../../shared/types";

const placements = [
  { position: "top", align: "start", label: "Сверху слева", x: 5, y: 5 },
  { position: "top", align: "center", label: "Сверху по центру", x: 12, y: 5 },
  { position: "top", align: "end", label: "Сверху справа", x: 19, y: 5 },
  { position: "left", align: "center", label: "Слева по центру", x: 5, y: 12 },
  {
    position: "right",
    align: "center",
    label: "Справа по центру",
    x: 19,
    y: 12,
  },
  { position: "bottom", align: "start", label: "Снизу слева", x: 5, y: 19 },
  {
    position: "bottom",
    align: "center",
    label: "Снизу по центру",
    x: 12,
    y: 19,
  },
  { position: "bottom", align: "end", label: "Снизу справа", x: 19, y: 19 },
] as const;

function PlacementGlyph({ active }: { active: (typeof placements)[number] }) {
  return (
    <svg
      className="board-legend-glyph"
      width="23"
      height="23"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      {placements.map((placement) => (
        <circle
          key={placement.label}
          cx={placement.x}
          cy={placement.y}
          r={placement === active ? 2 : 1.4}
          className={
            placement === active
              ? "board-legend-dot-active"
              : "board-legend-dot"
          }
        />
      ))}
    </svg>
  );
}

export default function LegendPositionPicker({
  position = "top",
  align = "center",
  disabled,
  onChange,
}: {
  position?: ChartSpec["legendPosition"];
  align?: ChartSpec["legendAlign"];
  disabled: boolean;
  onChange: (patch: Pick<ChartSpec, "legendPosition" | "legendAlign">) => void;
}) {
  // Older boards can anchor a vertical legend to a corner. Show that location
  // without changing its orientation until the user explicitly picks a preset.
  const sideCorner =
    (position === "left" || position === "right") && align !== "center";
  const selectedPosition = sideCorner
    ? align === "start"
      ? "top"
      : "bottom"
    : position;
  const selectedAlign = sideCorner
    ? position === "left"
      ? "start"
      : "end"
    : align;
  const selected =
    placements.find(
      (placement) =>
        placement.position === selectedPosition &&
        placement.align === selectedAlign,
    ) ?? placements[1];
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        className="select-trigger board-legend-trigger"
        aria-label="Положение легенды"
        title={`Положение легенды: ${selected.label.toLowerCase()}`}
        disabled={disabled}
      >
        <PlacementGlyph active={selected} />
        <CaretDown className="select-chevron" size={11} aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="menu-surface board-legend-menu nodrag nopan nowheel nokey"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          onKeyDown={(event) => event.stopPropagation()}
          onKeyUp={(event) => event.stopPropagation()}
        >
          <DropdownMenu.RadioGroup value={selected.label}>
            {placements.map((placement) => (
              <DropdownMenu.RadioItem
                className="menu-item board-legend-option"
                key={placement.label}
                value={placement.label}
                onSelect={() => {
                  if (placement !== selected || sideCorner)
                    onChange({
                      legendPosition: placement.position,
                      legendAlign: placement.align,
                    });
                }}
              >
                <PlacementGlyph active={placement} />
                <span>{placement.label}</span>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
