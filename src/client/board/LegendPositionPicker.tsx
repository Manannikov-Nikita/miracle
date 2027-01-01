import { useId } from "react";
import { ChartBar } from "@phosphor-icons/react";
import type { ChartSpec } from "../../shared/types";

const placements = [
  { position: "top", align: "start", label: "Сверху слева" },
  { position: "top", align: "center", label: "Сверху по центру" },
  { position: "top", align: "end", label: "Сверху справа" },
  { position: "left", align: "center", label: "Слева по центру" },
  {
    position: "right",
    align: "center",
    label: "Справа по центру",
  },
  { position: "bottom", align: "start", label: "Снизу слева" },
  {
    position: "bottom",
    align: "center",
    label: "Снизу по центру",
  },
  { position: "bottom", align: "end", label: "Снизу справа" },
] as const;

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
  const name = useId();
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
  return (
    <div
      className="board-legend-positions"
      role="radiogroup"
      aria-label="Положение легенды"
    >
      <ChartBar size={15} aria-hidden="true" />
      {placements.map((placement, index) => {
        const checked =
          placement.position === selectedPosition &&
          placement.align === selectedAlign;
        const select = () =>
          onChange({
            legendPosition: placement.position,
            legendAlign: placement.align,
          });
        return (
          <label
            className="board-legend-option"
            key={placement.label}
            data-tooltip={placement.label}
          >
            <input
              type="radio"
              name={name}
              value={index}
              aria-label={placement.label}
              checked={checked}
              disabled={disabled}
              onChange={select}
              onClick={() => {
                if (checked && sideCorner) select();
              }}
            />
          </label>
        );
      })}
    </div>
  );
}
