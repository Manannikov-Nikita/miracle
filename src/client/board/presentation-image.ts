import { presentationSize } from "../../shared/presentation";
import type { BoardNode } from "../../shared/types";
import { imageFrame, imageLayout } from "./image-layout";

// Rasterize the displayed pixels only. The original bitmap belongs to the project.
export function presentationImageCanvas(node: BoardNode, source: HTMLImageElement, size = presentationSize()) {
  const image = node.data.image;
  if (!image) throw new Error("Отсутствует изображение.");
  const width = node.width ?? 480;
  const height = node.height ?? 300;
  const natural = { width: source.naturalWidth, height: source.naturalHeight };
  const { original, visible } = imageLayout({ width, height }, natural, image);
  const { radius, border, color } = imageFrame(visible, image);
  const resolution = Math.min(1, size.width / width, size.height / height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * resolution);
  canvas.height = Math.ceil(height * resolution);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Браузер не смог подготовить изображение.");
  ctx.scale(canvas.width / width, canvas.height / height);
  const { x, y, width: w, height: h } = visible;
  if (radius || border) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.clip();
  }
  const sourceScale = natural.width / original.width;
  ctx.drawImage(
    source,
    (x - original.x) * sourceScale,
    (y - original.y) * sourceScale,
    w * sourceScale,
    h * sourceScale,
    x, y, w, h,
  );
  if (border) {
    // The clip removes the outer half of the stroke.
    ctx.lineWidth = border * 2;
    ctx.strokeStyle = color;
    ctx.stroke();
  }
  return canvas;
}
