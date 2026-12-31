import { useState } from "react";
import {
  commonCornerRadius,
  rectangleCornerRadii,
  type ShapeCornerRadii,
} from "../../shared/shapes";
import { commonValues } from "./selection-style";
import { NumberField, SurfaceIcon } from "./ShapeSettings";
import ShapeFieldMenu from "./ShapeFieldMenu";

const corners = [
  ["topLeft", "Верхний левый угол"],
  ["topRight", "Верхний правый угол"],
  ["bottomLeft", "Нижний левый угол"],
  ["bottomRight", "Нижний правый угол"],
] as const;

type CornerItem = { value: number | ShapeCornerRadii; shortSide: number };

// Compare the visible radii in document pixels, even for differently sized shapes.
function pixelRadii({ value, shortSide }: CornerItem) {
  const radii = rectangleCornerRadii(shortSide, shortSide, value);
  for (const [key] of corners) radii[key] = Number(radii[key].toFixed(2));
  return radii;
}

export default function ShapeCornerMenu({
  items, onChange, onReturnToEditor,
}: {
  items: CornerItem[];
  onChange: (pixels: number, corner?: keyof ShapeCornerRadii) => void;
  onReturnToEditor?: () => void;
}) {
  const [separate, setSeparate] = useState(false);
  const values = items.map(pixelRadii);
  const radii = commonValues(values);
  const common = corners.every(([key]) => radii[key] === radii.topLeft) ? radii.topLeft : undefined;
  const max = Number((Math.min(...items.map(item => item.shortSide)) / 2).toFixed(2));
  const description = common === undefined ? "Разные радиусы" : common + " px";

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
        value={current}
        onChange={size => {
          if (size !== current) onChange(size, key);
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
      onOpen={() => setSeparate(values.some(value => commonCornerRadius(value) === undefined))}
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
