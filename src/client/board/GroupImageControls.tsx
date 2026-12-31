import type { BoardNode } from "../../shared/types";
import ImageAppearance, { imageAppearanceValues } from "./ImageAppearance";
import { imageSize } from "./image-edit";
import { commonValues, type SelectionStyle } from "./selection-style";

export default function GroupImageControls({ nodes, change }: {
  nodes: BoardNode[];
  change: (edit: SelectionStyle) => void;
}) {
  const images = nodes.flatMap(node => {
    if (node.data.kind !== "image" || !node.data.image) return [];
    const { width, height } = imageSize(node);
    const values = imageAppearanceValues(node.data.image);
    values.borderColor = values.borderColor.toLowerCase();
    return [{ values, limit: Math.min(width, height) / 2 }];
  });
  if (!images.length) return null;
  return (
    <ImageAppearance values={commonValues(images.map(image => image.values))}
      limit={Math.min(...images.map(image => image.limit))}
      patch={patch => change({ kind: "image", patch })} />
  );
}
