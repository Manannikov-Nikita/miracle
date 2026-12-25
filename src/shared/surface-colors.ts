import { presentationUsesDarkInk } from "./presentation.js";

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

export function rgb(color: string) {
  return [1, 3, 5].map((offset) =>
    parseInt(color.slice(offset, offset + 2), 16),
  );
}
export function luminance(channels: number[]) {
  const [r, g, b] = channels.map((value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export const ratio = (a: number, b: number) =>
  (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

export function contrastRatio(first: string, second: string) {
  return ratio(luminance(rgb(first)), luminance(rgb(second)));
}

export function readableText(themed: string, l: number) {
  if (ratio(luminance(rgb(themed)), l) >= 4.5) return themed;
  return ratio(0, l) >= ratio(1, l) ? "#000000" : "#ffffff";
}

// The slide's preferred light or dark text can still be too close to a
// mid-tone fill. Keep legend and card titles readable on custom colors.
export function chartSurfaceColors(background: string) {
  const colors = presentationColors(background);
  return {
    ...colors,
    text: readableText(colors.text, luminance(rgb(background))),
  };
}
