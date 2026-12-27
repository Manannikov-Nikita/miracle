import { useState } from "react";
import {
  commonCornerRadius,
  expandCornerRadii,
  type ShapeCornerRadii,
} from "../../shared/shapes";
import { NumberField, SurfaceIcon } from "./ShapeSettings";
import ShapeFieldMenu from "./ShapeFieldMenu";

const corners = [
  ["topLeft", "Верхний левый угол"],
  ["topRight", "Верхний правый угол"],
  ["bottomLeft", "Нижний левый угол"],
  ["bottomRight", "Нижний правый угол"],
] as const;

type Radius = number | ShapeCornerRadii;

export default function ShapeCornerMenu({
  value, shortSide, onChange, onReturnToEditor,
}: {
  value: Radius;
  shortSide: number;
  onChange: (value: Radius) => void;
  onReturnToEditor?: () => void;
}) {
  const [separate, setSeparate] = useState(false);
  const common = commonCornerRadius(value);
  const radii = expandCornerRadii(value);
  // Use document pixels independent of zoom, keeping the stored proportions on resize.
  const pixels = (percent: number) => Number((shortSide * percent / 100).toFixed(2));
  const max = pixels(50);
  const description = common === undefined ? "Разные радиусы" : pixels(common) + " px";

  function field(name: string, key?: keyof ShapeCornerRadii) {
    const current = key ? radii[key] : common;
    return (
      <NumberField
        key={key ?? "all"}
        label={`${name}, от 0 до ${max} px`}
        ariaLabel={name + ", px"}
        inlineUnit="px"
        min={0}
        max={max}
        disabled={false}
        value={current === undefined ? undefined : pixels(current)}
        onChange={size => {
          if (current !== undefined && size === pixels(current)) return;
          const percent = size === max ? 50 : Math.min(50, size * 100 / shortSide);
          if (!key) return onChange(percent);
          const next = { ...radii, [key]: percent };
          onChange(commonCornerRadius(next) ?? next);
        }}
      />
    );
  }

  return (
    <ShapeFieldMenu
      label="Скругление углов"
      description={description}
      trigger={<SurfaceIcon field="radius" size={17} />}
      // Keep all four fields mounted if the values happen to match mid-edit.
      onOpen={() => setSeparate(common === undefined)}
      onReturnToEditor={onReturnToEditor}
    >
      <div className="shape-corner-fields" data-separate={separate || undefined}>
        {separate ? corners.map(([key, name]) => field(name, key)) : field("Скругление углов")}
      </div>
      <button
        type="button"
        aria-label="Настроить углы по отдельности"
        aria-pressed={separate}
        title={separate ? "Общий радиус" : "Настроить углы по отдельности"}
        onClick={() => setSeparate(!separate)}
      >
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor"
          strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
          <path d="M3 7V5a2 2 0 0 1 2-2h2M13 3h2a2 2 0 0 1 2 2v2M17 13v2a2 2 0 0 1-2 2h-2M7 17H5a2 2 0 0 1-2-2v-2" />
        </svg>
      </button>
    </ShapeFieldMenu>
  );
}
