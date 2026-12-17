import { z } from "zod";

// Keep the single number for linked sides and for existing documents.
export function paddingSchema(value: z.ZodNumber) {
  return z.union([
    value,
    z.strictObject({ top: value, right: value, bottom: value, left: value }),
  ]);
}

export const surfacePaddingSchema = paddingSchema(z.number().int().min(0).max(64));
export type BoardPadding = z.infer<typeof surfacePaddingSchema>;

export function paddingSides(padding: BoardPadding = 0) {
  return typeof padding === "number"
    ? { top: padding, right: padding, bottom: padding, left: padding }
    : padding;
}

export function mapPadding(padding: BoardPadding, map: (value: number) => number) {
  if (typeof padding === "number") return map(padding);
  return {
    top: map(padding.top),
    right: map(padding.right),
    bottom: map(padding.bottom),
    left: map(padding.left),
  };
}

export function paddingCss(padding: BoardPadding) {
  if (typeof padding === "number") return padding + "px";
  const { top, right, bottom, left } = padding;
  return `${top}px ${right}px ${bottom}px ${left}px`;
}
