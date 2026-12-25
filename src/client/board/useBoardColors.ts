import { useThemeInk } from "../appearance";
import { useRoleColors } from "../colors/role-colors";
import { boardSurface } from "./chart-surface";

/** Match the text and background inherited by cards on the canvas. */
export function useBoardColors(onSlide = false) {
  const themeInk = useThemeInk();
  const colors = useRoleColors();
  return onSlide ? { ...themeInk, background: boardSurface(themeInk.theme) } : colors;
}
