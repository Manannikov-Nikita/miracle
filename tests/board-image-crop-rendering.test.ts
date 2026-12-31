// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { boardImageSchema, type BoardImage } from "../src/shared/board-images";
import type { BoardNode } from "../src/shared/types";
import ImageContent from "../src/client/board/ImageContent";
import { imageFrame, imageLayout } from "../src/client/board/image-layout";
import { PresentationImages } from "../src/client/board/presentation-assets";
import { embedCroppedImages } from "../src/client/board/presentation-export";

const size = { width: 200, height: 200 };
const natural = { width: 800, height: 400 };
const original: BoardImage = {
  id: "a".repeat(64),
  name: "view.gif",
  size: 125,
  mimeType: "image/gif",
};
const image: BoardImage = {
  ...original,
  crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
  borderWidth: 4,
  cornerRadius: 80,
  alt: "Лес",
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps image references backward compatible and validates crop and frame bounds", () => {
  expect(boardImageSchema.parse(original)).toEqual(original);
  expect(boardImageSchema.parse(image)).toEqual(image);
  const circle = { ...image, cornerRadius: { percent: 50 } };
  expect(boardImageSchema.parse(circle)).toEqual(circle);
  for (const patch of [
    { crop: { ...image.crop, width: 0 } },
    { crop: { ...image.crop, height: 1e-12 } },
    { crop: { ...image.crop, x: -0.1 } },
    { crop: { ...image.crop, x: 0.51 } },
    { crop: { ...image.crop, y: 0.51 } },
    { borderWidth: 41 },
    { borderColor: "red" },
    { cornerRadius: -1 },
    { cornerRadius: { percent: -1 } },
    { cornerRadius: { percent: 50.1 } },
  ]) {
    expect(boardImageSchema.safeParse({ ...image, ...patch }).success).toBe(false);
  }
});

it("scales percentage corners with the short visible side and keeps pixel radii fixed", () => {
  const rounded = { ...image, cornerRadius: { percent: 25 } };
  const small = imageLayout(size, natural, rounded).visible;
  const large = imageLayout({ width: 400, height: 400 }, natural, rounded).visible;
  expect(imageFrame(small, rounded).radius).toBe(25);
  expect(imageFrame(large, rounded).radius).toBe(50);
  for (const visible of [small, large]) {
    expect(imageFrame(visible, { ...image, cornerRadius: 25 }).radius).toBe(25);
  }
});

it("inscribes a circular mask in either orientation, preserving fit and crop", () => {
  const circle = { ...image, cornerRadius: { percent: 50 } };
  for (const source of [natural, { width: 400, height: 800 }]) {
    const masked = imageLayout(size, source, circle);
    expect(masked.original).toEqual(imageLayout(size, source, image).original);
    expect(masked.visible).toEqual({ x: 50, y: 50, width: 100, height: 100 });
    expect(imageFrame(masked.visible, circle)).toMatchObject({ radius: 50, border: 4 });
  }
  const wide = { width: 300, height: 200 };
  const cover = { ...circle, fit: "cover" as const };
  expect(imageLayout(wide, natural, cover)).toEqual({
    original: { x: -250, y: -100, ...natural },
    visible: { x: 50, y: 0, width: 200, height: 200 },
  });
  expect(imageLayout(wide, natural, { ...cover, cornerRadius: { percent: 49 } }).visible)
    .toEqual({ x: 0, y: 0, ...wide });
});

it("fits the cropped rectangle and keeps the original available outside it", () => {
  const contain = imageLayout(size, natural, image);
  expect(contain).toEqual({
    original: { x: -100, y: 0, width: 400, height: 200 },
    visible: { x: 0, y: 50, width: 200, height: 100 },
  });
  expect(imageFrame(contain.visible, image)).toEqual({
    radius: 50, border: 4, color: "#64748b",
  });
  expect(imageLayout(size, natural, { ...image, fit: "cover" })).toEqual({
    original: { x: -300, y: -100, width: 800, height: 400 },
    visible: { x: 0, y: 0, ...size },
  });
  expect(imageLayout(size, natural, { crop: { x: 0.75, y: 0, width: 0.25, height: 0.5 } }))
    .toEqual({
      original: { x: -600, y: 0, ...natural },
      visible: { x: 0, y: 0, ...size },
    });
});

it("frames only visible pixels and drops the crop without reloading the image", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = (value: BoardImage) => act(async () => {
    root.render(createElement(ImageContent, { image: value, title: "", size, lazy: true }));
  });
  try {
    await render(image);
    const source = host.querySelector("img")!;
    expect(source.getAttribute("loading")).toBe("lazy");
    expect(source.alt).toBe("Лес");
    Object.defineProperties(source, {
      naturalWidth: { value: natural.width },
      naturalHeight: { value: natural.height },
    });
    await act(async () => {
      source.dispatchEvent(new Event("load"));
    });
    const frame = source.parentElement!;
    expect(frame.style.top).toBe("50px");
    expect(frame.style.height).toBe("100px");
    expect(frame.style.borderRadius).toBe("50px");
    expect(frame.querySelector("span")?.style.borderWidth).toBe("4px");
    expect(source.style.transform).toBe("translate(-100px, -50px) scale(0.5)");
    await render({ ...image, cornerRadius: { percent: 50 } });
    expect(frame.style.left).toBe("50px");
    expect(frame.style.width).toBe("100px");
    expect(frame.style.height).toBe("100px");
    expect(frame.style.borderRadius).toBe("50px");
    expect(frame.querySelector("span")?.style.borderWidth).toBe("4px");
    expect(source.style.transform).toBe("translate(-150px, -50px) scale(0.5)");
    await render({ ...image, fit: "cover" });
    expect(frame.style.height).toBe("200px");
    await render(original);
    expect(host.querySelector("img")).toBe(source);
    expect(source.style.transform).toBe("");
    expect(source.style.objectFit).toBe("contain");
    expect(frame.querySelector("span")).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

it("exports only the visible pixels of a crop and leaves an uncropped GIF intact", async () => {
  const node: BoardNode = {
    id: "n", type: "artifact", position: { x: 10, y: 20 }, ...size,
    data: { kind: "image", title: "", image, rotation: 30 },
  };
  const scene = document.createElement("div");
  scene.innerHTML = `
    <div class="react-flow__node" data-id="n">
      <article style="transform: rotate(30deg)">
        <div class="board-image-content"><img data-cropped="true" src="/picture" alt="Лес"></div>
      </article>
    </div>
    <div class="board-image-content"><img src="/animated.gif"></div>`;
  const source = scene.querySelector("img")!;
  Object.defineProperties(source, {
    naturalWidth: { value: natural.width },
    naturalHeight: { value: natural.height },
  });
  const ctx = {
    scale: vi.fn(), beginPath: vi.fn(), clip: vi.fn(), roundRect: vi.fn(),
    stroke: vi.fn(), drawImage: vi.fn(), lineWidth: 0, strokeStyle: "",
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => {
    done(new Blob(["pixels"], { type: "image/png" }));
  });
  const copy = scene.cloneNode(true) as HTMLElement;
  const images = new PresentationImages();
  await embedCroppedImages(scene, copy, [node], images);
  expect(ctx.drawImage).toHaveBeenCalledWith(source, 200, 100, 400, 200, 0, 50, 200, 100);
  expect(ctx.roundRect).toHaveBeenCalledWith(0, 50, 200, 100, 50);
  expect(ctx.strokeStyle).toBe("#64748b");
  expect(ctx.lineWidth).toBe(8);
  expect(images.parts).toHaveLength(1);
  expect(copy.innerHTML).not.toContain("/picture");
  expect(copy.querySelector("article")?.style.transform).toBe("rotate(30deg)");
  expect(copy.querySelector("img[data-deck-id]")?.getAttribute("alt")).toBe("Лес");
  expect(copy.querySelector("img[src]")?.getAttribute("src")).toBe("/animated.gif");

  const circle = { ...image, cornerRadius: { percent: 50 } };
  const roundCopy = scene.cloneNode(true) as HTMLElement;
  await embedCroppedImages(scene, roundCopy, [
    { ...node, data: { ...node.data, image: circle } },
  ], images);
  expect(ctx.drawImage).toHaveBeenLastCalledWith(source, 300, 100, 200, 200, 50, 50, 100, 100);
  expect(ctx.roundRect).toHaveBeenLastCalledWith(50, 50, 100, 100, 50);
  expect(ctx.lineWidth).toBe(8);
  expect(images.parts).toHaveLength(2);
});
