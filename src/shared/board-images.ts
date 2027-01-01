import { z } from "zod";

export const BOARD_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const BOARD_IMAGE_MAX_COUNT = 10;
export const BOARD_IMAGE_MIN_CROP = 1 / 100_000;
export const BOARD_IMAGE_BORDER_COLOR = "#64748b";
export const BOARD_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;

// Coordinates are fractions of the original image, independent of canvas size.
const imageCropSchema = z
  .strictObject({
    x: z.number().min(0).lt(1),
    y: z.number().min(0).lt(1),
    width: z.number().min(BOARD_IMAGE_MIN_CROP).max(1),
    height: z.number().min(BOARD_IMAGE_MIN_CROP).max(1),
  })
  .refine(({ x, y, width, height }) =>
    x + width <= 1 + Number.EPSILON && y + height <= 1 + Number.EPSILON,
  );
export type ImageCrop = z.infer<typeof imageCropSchema>;

export const boardImageSchema = z
  .object({
    id: z.string().regex(/^[a-f0-9]{64}$/),
    name: z.string().trim().min(1).max(255),
    mimeType: z.enum(BOARD_IMAGE_MIME_TYPES),
    size: z.number().int().positive().max(BOARD_IMAGE_MAX_BYTES),
    alt: z.string().max(2000).optional(),
    fit: z.enum(["contain", "cover"]).optional(),
    crop: imageCropSchema.optional(),
    // Numbers are pixels. A percentage follows the shorter visible side.
    cornerRadius: z.union([
      z.number().min(0).max(5000),
      z.strictObject({ percent: z.number().min(0).max(50) }),
    ]).optional(),
    borderWidth: z.number().min(0).max(40).optional(),
    borderColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  })
  .strict();
export type BoardImage = z.infer<typeof boardImageSchema>;
export const boardImageUrl = (id: string) =>
  `/api/board-images/${encodeURIComponent(id)}`;
