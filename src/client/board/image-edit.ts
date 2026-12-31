import { getNodeRotation, rotatePoint } from "../../shared/board-geometry";
import { BOARD_IMAGE_MIN_CROP, type BoardImage, type ImageCrop } from "../../shared/board-images";
import type { BoardNode } from "../../shared/types";

type Size = Pick<ImageCrop, "width" | "height">;

export function imageSize(node: BoardNode): Size {
  return { width: node.width ?? 480, height: node.height ?? 300 };
}

export function replaceImage(node: BoardNode, image: BoardImage): BoardNode {
  const previous = node.data.image!;
  const { fit, cornerRadius, borderWidth, borderColor } = previous;
  return {
    ...node,
    data: {
      ...node.data,
      title: node.data.title === previous.name ? image.name : node.data.title,
      image: { ...image, fit, cornerRadius, borderWidth, borderColor },
    },
  };
}

// A crop or resize moves the rotation pivot. Place the new centre where
// the same local point was painted before the change.
export function reframeImage(node: BoardNode, frame: ImageCrop): BoardNode {
  const { width, height } = frame;
  const size = imageSize(node);
  const center = rotatePoint(
    { x: frame.x + width / 2, y: frame.y + height / 2 },
    { x: size.width / 2, y: size.height / 2 },
    getNodeRotation(node),
  );
  return {
    ...node, width, height,
    position: {
      x: node.position.x + (center.x - width / 2),
      y: node.position.y + (center.y - height / 2),
    },
  };
}

// Keep the chosen pixels in place. The frame and original are local to the
// old block, so moving a left/top grip also moves the node's origin.
export function cropImage(
  node: BoardNode,
  original: ImageCrop,
  frame: ImageCrop,
): BoardNode {
  const image = node.data.image!;
  const fraction = (v: number) => Math.min(1, Math.max(BOARD_IMAGE_MIN_CROP, v));
  const width = fraction(frame.width / original.width);
  const height = fraction(frame.height / original.height);
  const crop = width === 1 && height === 1 ? undefined : {
    x: Math.max(0, Math.min(1 - width, (frame.x - original.x) / original.width)),
    y: Math.max(0, Math.min(1 - height, (frame.y - original.y) / original.height)),
    width,
    height,
  };
  // Resetting after a large enlargement may reveal more than a whole block.
  const scale = Math.min(1, 10000 / frame.width, 10000 / frame.height);
  const size = imageSize(node);
  const bounded = scale < 1 ? {
    x: (size.width - frame.width * scale) / 2,
    y: (size.height - frame.height * scale) / 2,
    width: Math.min(10000, frame.width * scale),
    height: Math.min(10000, frame.height * scale),
  } : frame;
  return {
    ...reframeImage(node, bounded),
    data: { ...node.data, image: { ...image, crop } },
  };
}
