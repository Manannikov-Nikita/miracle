// @vitest-environment jsdom
import { ReactFlowProvider } from "@xyflow/react";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import ImageTools, { type ImagePreview } from "../src/client/board/ImageTools";
import { cropImage, imageSize, replaceImage } from "../src/client/board/image-edit";
import { imageLayout } from "../src/client/board/image-layout";
import { uploadBoardImage } from "../src/client/board/image-upload";
import { BOARD_IMAGE_MIME_TYPES, boardImageSchema, type BoardImage } from "../src/shared/board-images";
import type { BoardNode } from "../src/shared/types";

vi.mock("../src/client/board/image-upload", () => ({ uploadBoardImage: vi.fn() }));

const image: BoardImage = {
  id: "c".repeat(64), name: "view.png", size: 125, mimeType: "image/png",
};
const node: BoardNode = {
  id: "picture", type: "artifact", position: { x: 45, y: 120 },
  width: 400, height: 200, data: { kind: "image", image, title: "Лес" },
};

it("keeps the selected pixels fixed across re-cropping and reset", () => {
  const natural = { width: 800, height: 400 };
  const full = imageLayout(imageSize(node), natural, image);
  const once = cropImage(node, full.original, { x: 100, y: 50, width: 100, height: 100 });
  expect(once.position).toEqual({ x: 145, y: 170 });
  const first = imageLayout(imageSize(once), natural, once.data.image!);
  expect(first.original).toEqual({ x: -100, y: -50, width: 400, height: 200 });
  const twice = cropImage(once, first.original, { x: -50, y: 0, width: 200, height: 100 });
  expect(twice.data.image?.crop).toEqual({ x: 0.125, y: 0.25, width: 0.5, height: 0.5 });
  expect(boardImageSchema.safeParse(twice.data.image).success).toBe(true);
  const next = imageLayout(imageSize(twice), natural, twice.data.image!);
  expect(cropImage(twice, next.original, next.original)).toEqual(node);
});

it("updates a title generated from the original filename on replacement", () => {
  const source = { ...node, data: { ...node.data, title: image.name } };
  const replacement = { ...image, id: "e".repeat(64), name: "lake.png" };
  expect(replaceImage(source, replacement).data.title).toBe(replacement.name);
});

let dispose: () => void;
afterEach(async () => {
  if (dispose) await act(async () => dispose());
  vi.mocked(uploadBoardImage).mockReset();
  vi.unstubAllGlobals();
});

async function mount(source = node) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  dispose = () => { root.unmount(); host.remove(); };
  const commit = vi.fn<(edit: ImagePreview) => void>();
  const preview = vi.fn<(edit: ImagePreview | null) => void>();
  const onError = vi.fn<(message: string) => void>();
  function Editor() {
    const [current, setCurrent] = useState(source);
    return createElement(ImageTools, {
      node: current, image: current.data.image!, preview, onError,
      commit(edit) {
        commit(edit);
        setCurrent(edit.next);
      },
    });
  }
  await act(async () => root.render(createElement(ReactFlowProvider, {
    initialWidth: 800, initialHeight: 600,
    children: createElement(Editor),
  })));
  const click = async (label: string) => act(async () => {
    document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click();
  });
  const key = async (key: string, selector = ".image-tools") => act(async () => {
    document.querySelector(selector)!.dispatchEvent(new KeyboardEvent("keydown", {
      key, bubbles: true, cancelable: true,
    }));
  });
  const openMenu = async (label: string) => {
    const trigger = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    });
    const menu = document.getElementById(trigger.getAttribute("aria-controls")!)!;
    expect(menu?.getAttribute("role")).toBe("menu");
    expect(host.contains(menu)).toBe(false);
    return menu;
  };
  const input = async (label: string, value: string) => act(async () => {
    const field = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const choose = async (file?: File) => act(async () => {
    const picker = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(picker, "files", { configurable: true, value: file ? [file] : [] });
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  return { host, click, key, openMenu, input, choose, commit, preview, onError };
}

it("replaces the image from its thumbnail and retains the frame and manual title", async () => {
  const appearance = { fit: "cover" as const, cornerRadius: { percent: 50 }, borderWidth: 3, borderColor: "#234567" };
  const previous = {
    ...image, ...appearance, alt: "Лес утром", crop: { x: 0.1, y: 0, width: 0.5, height: 1 },
  };
  const source = { ...node, data: { ...node.data, image: previous, rotation: 45 } };
  const { host, click, choose, commit, onError } = await mount(source);
  const picker = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const open = vi.spyOn(picker, "click").mockImplementation(() => {});
  await click("Заменить изображение");
  expect(open).toHaveBeenCalledOnce();
  expect(picker.accept.split(",").map(type => type.trim())).toEqual([...BOARD_IMAGE_MIME_TYPES]);
  const file = new File(["lake"], "lake.webp", { type: "image/webp" });
  const next = { id: "d".repeat(64), name: file.name, size: file.size, mimeType: "image/webp" as const };
  vi.mocked(uploadBoardImage).mockResolvedValueOnce({ image: next, width: 100, height: 250 });
  await choose(file);
  expect(uploadBoardImage).toHaveBeenCalledWith(file);
  expect(onError).not.toHaveBeenCalled();
  expect(commit).toHaveBeenCalledOnce();
  expect(commit.mock.calls[0][0]).toEqual({
    source,
    next: { ...source, data: { ...source.data, image: { ...next, ...appearance } } },
  });
});

it("ignores empty and identical replacements and surfaces upload errors without editing", async () => {
  const { choose, commit, onError } = await mount();
  await choose();
  expect(uploadBoardImage).not.toHaveBeenCalled();
  const file = new File(["forest"], "renamed.png", { type: "image/png" });
  vi.mocked(uploadBoardImage)
    .mockResolvedValueOnce({ image: { ...image, name: file.name }, width: 50, height: 25 })
    .mockRejectedValueOnce(new Error("Не удалось загрузить изображение"));
  await choose(file);
  expect(onError).not.toHaveBeenCalled();
  await choose(file);
  expect(onError).toHaveBeenCalledWith("Не удалось загрузить изображение");
  expect(commit).not.toHaveBeenCalled();
});

it("keeps the border color on the toolbar and opens its color control in the menu", async () => {
  const picture = { ...image, borderWidth: 3, borderColor: "#234567" };
  const { host, key } = await mount({ ...node, data: { ...node.data, image: picture } });
  const toolbar = host.querySelector('[role="toolbar"][aria-label="Форматирование изображения"]')!;
  const trigger = toolbar.querySelector('button[aria-label="Граница"]')!;
  const color = (button: Element) => button.querySelector<HTMLElement>(".miracle-color-chip")?.style.backgroundColor;
  await key("ArrowDown", 'button[aria-label="Граница"]');
  const menu = document.getElementById(trigger.getAttribute("aria-controls")!)!;
  const picker = menu.querySelector('button[aria-label="Цвет границы"]')!;
  expect(picker.getAttribute("aria-haspopup")).toBe("dialog");
  expect(color(trigger)).toBe("rgb(35, 69, 103)");
  expect(color(picker)).toBe(color(trigger));
});

it("keeps the toolbar in place and discards the corner preview on Escape", async () => {
  const { host, openMenu, click, key, commit, preview } = await mount();
  const toolbar = host.querySelector(".image-tools")!;
  const menu = await openMenu("Скругление углов");
  await click("Круг (50 %)");
  expect(toolbar.isConnected).toBe(true);
  expect(Array.from(toolbar.querySelectorAll("button"), button => button.getAttribute("aria-label")))
    .toEqual(["Заменить изображение", "Обрезать изображение", "Скругление углов", "Граница"]);
  expect(toolbar.querySelector('input:not([type="file"])')).toBeNull();
  expect(preview).toHaveBeenLastCalledWith({
    source: node, next: { ...node, data: { ...node.data, image: { ...image, cornerRadius: { percent: 50 } } } },
  });
  await key("Escape", 'input[aria-label="Радиус скругления"]');
  expect(menu.isConnected).toBe(false);
  expect(preview).toHaveBeenLastCalledWith(null);
  expect(commit).not.toHaveBeenCalled();
});

it("finishes each preview once when switching menus and clicking outside", async () => {
  const { host, openMenu, input, commit } = await mount();
  const corners = await openMenu("Скругление углов");
  await input("Радиус скругления", "18");
  const border = await openMenu("Граница");
  expect(corners.isConnected).toBe(false);
  expect(commit.mock.calls[0][0].next.data.image?.cornerRadius).toBe(18);
  expect(host.querySelector('.image-tools input:not([type="file"])')).toBeNull();
  await input("Толщина границы", "2");
  await input("Толщина границы", "5");
  expect(commit).toHaveBeenCalledOnce();
  await act(async () => {
    // Radix starts listening for outside pointer presses on the next task.
    await new Promise(resolve => window.setTimeout(resolve, 0));
    host.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    host.click();
  });
  expect(border.isConnected).toBe(false);
  expect(commit).toHaveBeenCalledTimes(2);
  expect(commit.mock.calls[1][0].next.data.image).toMatchObject({ cornerRadius: 18, borderWidth: 5 });
});

it("converts pixel corners to a percentage and keeps the selected unit after applying", async () => {
  const { openMenu, click, input, key, commit } = await mount();
  const menu = await openMenu("Скругление углов");
  const field = () => menu.querySelector<HTMLInputElement>('input[type="number"]')!;
  await input("Радиус скругления, пикс.", "20");
  await click("Проценты");
  expect(field().value).toBe("10");
  expect(field().max).toBe("50");
  await input("Радиус скругления, %", "25");
  await click("Пиксели");
  expect(field().value).toBe("50");
  await click("Проценты");
  await input("Радиус скругления", "50");
  await key("Enter", 'input[aria-label="Радиус скругления, %"]');
  expect(menu.isConnected).toBe(false);
  expect(commit).toHaveBeenCalledOnce();
  expect(commit.mock.calls[0][0].next.data.image?.cornerRadius).toEqual({ percent: 50 });
});

async function beginCrop(source = node) {
  const tools = await mount(source);
  const { host, click } = tools;
  const thumb = host.querySelector("img")!;
  Object.defineProperties(thumb, {
    naturalWidth: { value: 800 }, naturalHeight: { value: 400 },
  });
  await act(async () => { thumb.dispatchEvent(new Event("load")); });
  const buttons = Array.from(host.querySelectorAll(".image-tools button"));
  await click("Обрезать изображение");
  const active = host.querySelectorAll(".image-tools button");
  expect(Array.from(active, button => button.getAttribute("aria-label")))
    .toEqual(["Заменить изображение", "Обрезать изображение", "Скругление углов", "Граница"]);
  buttons.forEach((button, index) => expect(active[index]).toBe(button));
  expect(buttons[1].getAttribute("aria-pressed")).toBe("true");
  return { ...tools, crop: buttons[1] };
}

it.each(["Enter", "click", "Escape"])("ends inline cropping via %s without replacing the toolbar", async end => {
  const { host, click, key, commit, crop } = await beginCrop();
  expect(host.querySelectorAll(".image-crop-grip")).toHaveLength(8);
  await key("ArrowRight", '[data-crop-handle="w"]');
  expect(commit).not.toHaveBeenCalled();
  if (end === "click") await click("Обрезать изображение");
  else await key(end);
  expect(host.querySelector(".image-crop-overlay")).toBeNull();
  expect(crop.isConnected).toBe(true);
  expect(crop.getAttribute("aria-pressed")).not.toBe("true");
  if (end === "Escape") {
    expect(commit).not.toHaveBeenCalled();
    return;
  }
  expect(commit).toHaveBeenCalledOnce();
  expect(commit.mock.calls[0][0].next).toMatchObject({
    position: { x: 46, y: 120 }, width: 399, height: 200,
    data: { image: { id: image.id, crop: { x: expect.closeTo(1 / 400, 12), y: 0, width: 399 / 400, height: 1 } } },
  });
});

it("applies the crop before opening the border menu and preserves it when editing", async () => {
  const { openMenu, input, key, commit, crop } = await beginCrop();
  await key("ArrowRight", '[data-crop-handle="w"]');
  await openMenu("Граница");
  expect(crop.getAttribute("aria-pressed")).not.toBe("true");
  expect(commit).toHaveBeenCalledOnce();
  const cropped = commit.mock.calls[0][0].next;
  expect(cropped.width).toBe(399);
  await input("Толщина границы", "3");
  await key("Enter", 'input[aria-label="Толщина границы, пикс."]');
  expect(commit).toHaveBeenCalledTimes(2);
  expect(commit.mock.calls[1][0]).toEqual({
    source: cropped,
    next: { ...cropped, data: { ...cropped.data, image: { ...cropped.data.image, borderWidth: 3 } } },
  });
});

it.each(["Home", "double click"])("resets a cropped frame via %s without leaving crop mode", async reset => {
  const { original } = imageLayout(imageSize(node), { width: 800, height: 400 }, image);
  const cropped = cropImage(node, original, { x: 100, y: 50, width: 200, height: 100 });
  const { host, crop, key, commit } = await beginCrop(cropped);
  if (reset === "Home") await key("Home");
  else await act(async () => {
    host.querySelector(".image-crop-move")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(crop.getAttribute("aria-pressed")).toBe("true");
  expect(commit).not.toHaveBeenCalled();
  await key("Enter");
  expect(commit).toHaveBeenCalledOnce();
  expect(commit.mock.calls[0][0].next).toEqual(node);
});

it("crops a rotated image at its screen top and restores the original position on reset", async () => {
  const source = { ...node, data: { ...node.data, rotation: 90 } };
  const { host, key, commit } = await beginCrop(source);
  const overlay = host.querySelector<HTMLElement>(".image-crop-overlay")!;
  expect(overlay.style.transform).toBe("rotate(90deg)");
  expect(overlay.style.transformOrigin).toBe("245px 220px");
  const grip = '[data-crop-handle="w"]';
  expect(overlay.querySelector(grip)?.getAttribute("aria-label")).toBe("Обрезать сверху");
  await key("ArrowDown", grip);
  await key("Enter");
  const cropped = commit.mock.calls[0][0].next;
  expect(cropped).toMatchObject({
    position: { x: 45.5, y: 120.5 }, width: 399, height: 200,
    data: { rotation: 90, image: { crop: { x: expect.closeTo(1 / 400, 12), y: 0, width: 399 / 400, height: 1 } } },
  });
  const { original } = imageLayout(imageSize(cropped), { width: 800, height: 400 }, cropped.data.image!);
  expect(cropImage(cropped, original, original)).toEqual({
    ...source,
    position: { x: source.position.x, y: expect.closeTo(source.position.y, 12) },
  });
});
