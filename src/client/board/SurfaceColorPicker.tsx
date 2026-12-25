import type { ChartSpec } from "../../shared/types";
import ColorPicker from "../colors/ColorPicker";

type SurfaceColor = Pick<NonNullable<ChartSpec["surface"]>, "mode" | "color">;

/** Charts and slide tables distinguish automatic contrast from an unpainted surface. */
export default function SurfaceColorPicker({
  surface,
  automatic,
  disabled,
  onChange,
}: {
  surface: SurfaceColor;
  automatic: string;
  disabled: boolean;
  onChange: (patch: SurfaceColor) => void;
}) {
  const auto = surface.mode === "auto";
  return (
    <ColorPicker
      label="Цвет подложки"
      disabled={disabled}
      allowTransparent
      transparentLabel="Без подложки"
      value={auto ? automatic : surface.mode === "transparent" ? "transparent" : surface.color ?? "#ffffff"}
      defaultOption={{
        label: "Авто",
        color: automatic,
        selected: auto,
        onSelect: () => onChange({ mode: "auto" }),
      }}
      onChange={(color) =>
        onChange(color === "transparent" ? { mode: "transparent" } : { mode: "solid", color })
      }
    />
  );
}
