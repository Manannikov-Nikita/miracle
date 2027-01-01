export const FRAME_MIN_SIZE = 40;
export const FRAME_MAX_SIZE = 10_000;
export const FRAME_SIZE_LIMITS = { min: FRAME_MIN_SIZE, max: FRAME_MAX_SIZE };

export const FRAME_PRESETS = [
  { id: "custom", label: "Свой", ratio: null },
  { id: "a4", label: "A4", ratio: 210 / 297 },
  { id: "letter", label: "Letter", ratio: 17 / 22 },
  { id: "16:9", label: "16:9", ratio: 16 / 9 },
  { id: "4:3", label: "4:3", ratio: 4 / 3 },
  { id: "1:1", label: "1:1", ratio: 1 },
  { id: "phone", label: "Телефон", ratio: 9 / 16 },
  { id: "tablet", label: "Планшет", ratio: 3 / 4 },
  { id: "browser", label: "Браузер", ratio: 16 / 10 },
] as const;

export type FramePreset = (typeof FRAME_PRESETS)[number];
export type FrameSize = { width: number; height: number };

export function currentFramePreset({ width, height }: FrameSize): FramePreset {
  // Either side may have been rounded to the nearest pixel.
  return FRAME_PRESETS.find(({ ratio }) => ratio !== null && Math.min(
    Math.abs(width - height * ratio),
    Math.abs(height - width / ratio),
  ) <= 0.5 + 1e-9) ?? FRAME_PRESETS[0];
}

type SizeLimits = { min: number; max: number };
const clamp = (value: number, { min, max }: SizeLimits) => Math.max(min, Math.min(max, value));

// Keep fractional pixels in the document so successive edits do not change
// the aspect ratio. Only move the requested side if the other reaches a limit.
function proportionalSize(field: keyof FrameSize, value: number, ratio: number, limits: SizeLimits): FrameSize {
  const primary = clamp(value, limits);
  const secondary = field === "width" ? primary / ratio : primary * ratio;
  const bounded = clamp(secondary, limits);
  return field === "width"
    ? { width: secondary === bounded ? primary : clamp(bounded * ratio, limits), height: bounded }
    : { width: bounded, height: secondary === bounded ? primary : clamp(bounded / ratio, limits) };
}

export function framePresetSize(size: FrameSize, preset: FramePreset, limits = FRAME_SIZE_LIMITS): FrameSize {
  return preset.ratio === null ? size : proportionalSize("width", size.width, preset.ratio, limits);
}

export function editFrameSize(
  size: FrameSize, field: keyof FrameSize, value: number, locked: boolean, limits = FRAME_SIZE_LIMITS,
): FrameSize {
  if (!Number.isFinite(value)) return size;
  if (!locked) return { ...size, [field]: clamp(value, limits) };
  return proportionalSize(field, value, size.width / size.height, limits);
}
