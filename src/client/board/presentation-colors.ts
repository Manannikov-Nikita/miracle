import { presentationUsesDarkInk } from "../../shared/presentation";

/** Content ink follows the slide background; saved series colors stay intact. */
export function presentationColors(background: string) {
  return presentationUsesDarkInk(background)
    ? {
        text: "#20252b",
        muted: "#475569",
        grid: "#cbd5e1",
        raised: "#00000008",
        accent: "#315aaa",
      }
    : {
        text: "#eeeff0",
        muted: "#a9adb1",
        grid: "#3b3e43",
        raised: "#ffffff0a",
        accent: "#a8b9e9",
      };
}
