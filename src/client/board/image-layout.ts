import {
  BOARD_IMAGE_BORDER_COLOR,
  type BoardImage,
  type ImageCrop,
} from "../../shared/board-images";

type Size = Pick<ImageCrop, "width" | "height">;

// Fit the chosen part of the image, keeping its centre at the block centre.
// Both rectangles are local to the block and use unzoomed canvas coordinates.
export function imageLayout(
  size: Size,
  natural: Size,
  image: Pick<BoardImage, "fit" | "crop" | "cornerRadius">,
): { original: ImageCrop; visible: ImageCrop } {
  const crop = image.crop ?? { x: 0, y: 0, width: 1, height: 1 };
  const scale = (image.fit === "cover" ? Math.max : Math.min)(
    size.width / (natural.width * crop.width),
    size.height / (natural.height * crop.height),
  );
  const width = natural.width * scale;
  const height = natural.height * scale;
  const x = (size.width - width * crop.width) / 2;
  const y = (size.height - height * crop.height) / 2;
  let visibleWidth = Math.min(size.width, width * crop.width);
  let visibleHeight = Math.min(size.height, height * crop.height);
  if (typeof image.cornerRadius === "object" && image.cornerRadius.percent === 50) {
    // Inscribe a circle in the fitted region without zooming or moving the source.
    const diameter = Math.min(visibleWidth, visibleHeight);
    visibleWidth = diameter;
    visibleHeight = diameter;
  }
  return {
    original: {
      x: x - crop.x * width,
      y: y - crop.y * height,
      width,
      height,
    },
    visible: {
      x: (size.width - visibleWidth) / 2,
      y: (size.height - visibleHeight) / 2,
      width: visibleWidth,
      height: visibleHeight,
    },
  };
}

export function imageFrame(visible: Size, image: BoardImage) {
  const shortSide = Math.min(visible.width, visible.height);
  const limit = shortSide / 2;
  const radius = image.cornerRadius ?? 0;
  return {
    radius: typeof radius === "number"
      ? Math.min(radius, limit)
      : shortSide * (radius.percent / 100),
    border: Math.min(image.borderWidth ?? 0, limit),
    color: image.borderColor ?? BOARD_IMAGE_BORDER_COLOR,
  };
}
