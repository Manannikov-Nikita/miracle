import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  presentationBackground,
  presentationSize,
} from "../../shared/presentation";
import type { Board, BoardNode, PresentationSlide } from "../../shared/types";
import { flushBoardTableRendering } from "./table-content-size";
import PresentationScene from "./PresentationScene";
import { PresentationImages, processPresentationAssets } from "./presentation-assets";
import { PresentationFonts } from "./presentation-fonts";
import { presentationImageCanvas } from "./presentation-image";

export type RenderedPresentationFormat = "html" | "pdf" | "png";

type RenderedFrame<Content = string> = Pick<PresentationSlide, "title" | "width" | "height"> & {
  html: Content;
};

const paint = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const staticSceneStyles = `
.presentation-export-scene {
  display:block;position:relative;width:100%;height:100%;
  min-height:0;overflow:hidden;
}
.presentation-export-scene * { animation:none !important; transition:none !important; }
`;

function escapeHtml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

interface PresentationOptions {
  title: string;
  theme: string;
  appearance?: string;
  styles: string;
  initial?: number;
}

export function renderedPresentationHtml(options: PresentationOptions & { frames: RenderedFrame[] }) {
  return renderedPresentationParts(options).join("");
}

function renderedPresentationParts({
  title,
  theme,
  appearance = "miracle",
  styles,
  frames,
  images,
  initial = 0,
}: PresentationOptions & {
  frames: RenderedFrame<string | Blob>[];
  images?: PresentationImages;
}): BlobPart[] {
  const first = presentationSize(frames[0]);
  // Named pages let a single print job preserve a mix of slide formats.
  const pages = new Map<string, string>();
  const sections = frames.flatMap((frame, index) => {
    const { width, height } = presentationSize(frame);
    const size = `${width}px ${height}px`;
    const page = pages.get(size) ?? `slide${pages.size}`;
    pages.set(size, page);
    return [
      `<section class="frame" aria-label="${escapeHtml(frame.title)}" style="width:${width}px;height:${height}px;page:${page}"${index === initial ? "" : " hidden"}>`,
      frame.html,
      "</section>",
    ];
  });
  return [`<!doctype html>
<html lang="ru" data-theme="${escapeHtml(theme)}" data-appearance="${escapeHtml(appearance)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'">
<title>${escapeHtml(title)}</title>
<style>${styles.replace(/<\/style/gi, "<\\/style")}${staticSceneStyles}
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#000}
main{position:fixed;inset:0;display:grid;place-items:center}
.frame{position:absolute;transform:scale(var(--deck-scale));transform-origin:center}
.frame[hidden]{display:none}
nav{position:fixed;z-index:1;bottom:0;left:0;display:flex;gap:4px;padding:12px;opacity:0}
nav:hover,nav:focus-within{opacity:1}
nav button{min-height:36px;border:1px solid #ffffff3d;border-radius:6px;padding:0 12px;color:#fff;background:#151617}
@page{size:${first.width}px ${first.height}px;margin:0}
${Array.from(pages, ([size, page]) => `@page ${page}{size:${size};margin:0}`).join("\n")}
@media print{
  :root{print-color-adjust:exact;-webkit-print-color-adjust:exact}
  html,body{width:auto;height:auto;overflow:visible;background:#fff}
  main{position:static;display:block}
  .frame,.frame[hidden]{display:block;position:relative;transform:none;break-inside:avoid;break-after:page}
  .frame:last-child{break-after:auto}
  nav{display:none}
}
</style>
</head>
<body>
<main>`, ...sections, `</main>
<template id="deck-images">`, ...(images?.parts ?? []), `</template>
<nav aria-label="Управление показом">
<button type="button" id="previous" aria-label="Предыдущий слайд">←</button>
<button type="button" id="next" aria-label="Следующий слайд">→</button>
<button type="button" id="print">Печать / PDF</button>
</nav>
<script>
(() => {
  const stage = document.querySelector("main");
  const frames = Array.from(stage.children);
  const images = document.querySelector("body > template#deck-images");
  for (const image of stage.querySelectorAll("img[data-deck-id], image[data-deck-id]")) {
    const url = images.content.children[Number(image.dataset.deckId)]?.dataset.url;
    if (!url) continue;
    if (image.localName === "img") image.src = url;
    else if (image.hasAttribute("data-deck-xlink"))
      image.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", url);
    else image.setAttribute("href", url);
  }
  images.remove();
  let index = ${initial};
  const fit = () => {
    const frame = frames[index];
    document.documentElement.style.setProperty("--deck-scale",
      Math.min(window.innerWidth / parseFloat(frame.style.width), window.innerHeight / parseFloat(frame.style.height)));
  };
  const go = (target) => {
    frames[index].hidden = true;
    index = Math.max(0, Math.min(frames.length - 1, target));
    frames[index].hidden = false;
    fit();
    stage.style.background = frames[index].firstElementChild?.style.background || "";
  };
  go(index);
  window.addEventListener("resize", fit);
  window.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (["ArrowRight", "ArrowDown", "PageDown"].includes(event.key)) go(index + 1);
    else if (["ArrowLeft", "ArrowUp", "PageUp"].includes(event.key)) go(index - 1);
    else if (event.key === " " && !(event.target instanceof Element && event.target.closest("button"))) go(index + (event.shiftKey ? -1 : 1));
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(frames.length - 1);
    else return;
    event.preventDefault();
  });
  document.getElementById("previous").addEventListener("click", () => go(index - 1));
  document.getElementById("next").addEventListener("click", () => go(index + 1));
  document.getElementById("print").addEventListener("click", () => window.print());
  stage.addEventListener("click", () => go(index + 1));
})();
</script>
</body></html>`];
}

function blobDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(String(reader.result)), {
      once: true,
    });
    reader.addEventListener("error", () => reject(reader.error), {
      once: true,
    });
    reader.readAsDataURL(blob);
  });
}

function exportAssetLoader(cache = true) {
  const assets = new Map<string, Promise<string>>();
  return (source: string, base: string) => {
    if (source.startsWith("data:") || source.startsWith("#"))
      return Promise.resolve(source);
    const url = new URL(source, base);
    if (url.origin !== location.origin) {
      return Promise.reject(
        new Error("Внешний ресурс нельзя включить в автономный файл."),
      );
    }
    const previous = assets.get(url.href);
    if (previous) return previous;
    const pending = fetch(url)
      .then((response) => {
        if (!response.ok)
          throw new Error("Не удалось загрузить ресурс презентации.");
        return response.blob();
      })
      .then(blobDataUrl);
    if (cache) assets.set(url.href, pending);
    return pending;
  };
}

type AssetLoader = ReturnType<typeof exportAssetLoader>;

export async function embedPresentationCssUrls(
  css: string,
  base: string,
  asset: AssetLoader,
) {
  const pattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))\s*\)/gi;
  const urls = Array.from(css.matchAll(pattern));
  if (!urls.length) return css;
  const embedded: string[] = [];
  await processPresentationAssets(urls, async ([raw, doubleQuoted, singleQuoted, bare], i) => {
    const path = doubleQuoted ?? singleQuoted ?? bare;
    embedded[i] = path ? 'url("' + (await asset(path, base)) + '")' : raw;
  });
  let index = 0;
  return css.replace(pattern, () => embedded[index++]);
}

async function collectSceneStyles(
  asset: AssetLoader,
  collected: Set<string>,
  loaded: WeakSet<CSSStyleSheet>,
  fonts: PresentationFonts,
) {
  async function stylesheet(sheet: CSSStyleSheet): Promise<string> {
    const rules: string[] = [];
    const base = sheet.href ?? document.baseURI;
    for (const rule of Array.from(sheet.cssRules)) {
      if (rule instanceof CSSImportRule) {
        if (!rule.styleSheet)
          throw new Error("Не удалось загрузить стили презентации.");
        rules.push(await stylesheet(rule.styleSheet));
      } else if (rule.type === CSSRule.FONT_FACE_RULE) {
        fonts.collectFace(rule as CSSFontFaceRule, base);
      } else {
        // Bundled faces are top-level. Nested third-party declarations must
        // not bypass the font allowlist via the generic CSS asset loader.
        rules.push(rule.cssText.replace(/@font-face\s*\{[^{}]*\}/gi, ""));
      }
    }
    return embedPresentationCssUrls(rules.join("\n"), base, asset);
  }
  const sheets = [
    ...Array.from(document.styleSheets),
    ...(document.adoptedStyleSheets ?? []),
  ];
  // Data grids attach their theme while mounted and remove it on unmount.
  for (const sheet of sheets) {
    if (sheet.href && loaded.has(sheet)) continue;
    collected.add(await stylesheet(sheet));
    loaded.add(sheet);
  }
}

async function waitForScene(scene: HTMLElement, slide: PresentationSlide) {
  await paint();
  // ReactFlow measures nodes before drawing connections and data blocks may
  // have to load a saved result. Capture only after those blocks settle.
  const failureSelector = '.board-error, .board-image-error, .sql-table-error';
  const loading =
    '[data-board-table-size-pending], [aria-busy="true"], .board-loading[role="status"], .ag-overlay-loading-center';
  const deadline = Date.now() + 15_000;
  while (scene.querySelector(loading) && !scene.querySelector(failureSelector)) {
    if (Date.now() >= deadline)
      throw new Error(`Слайд «${slide.title}» ещё загружается.`);
    await new Promise((resolve) => window.setTimeout(resolve, 50));
  }
  await Promise.all([
    document.fonts.ready,
    processPresentationAssets(scene.querySelectorAll("img"), (image) => image.decode()),
  ]);
  await paint();
  flushBoardTableRendering(scene);
  if (scene.querySelector(failureSelector))
    throw new Error(`На слайде «${slide.title}» есть блок с ошибкой загрузки.`);
}

function pngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((result) =>
      result
        ? resolve(result)
        : reject(new Error("Не удалось сформировать PNG.")),
      "image/png",
    );
  });
}

// Never embed hidden pixels from a cropped screenshot in the HTML dictionary.
// Keep uncropped images on the normal asset path so animated GIFs stay animated.
export async function embedCroppedImages(
  scene: HTMLElement,
  copy: HTMLElement,
  blocks: BoardNode[],
  images: PresentationImages,
  size = presentationSize(),
) {
  const selector = ".board-image-content img[data-cropped]";
  const originals = scene.querySelectorAll<HTMLImageElement>(selector);
  if (!originals.length) return;
  const nodes = new Map(blocks.map((node) => [node.id, node]));
  await processPresentationAssets(copy.querySelectorAll<HTMLImageElement>(selector), async (image, i) => {
    const id = image.closest<HTMLElement>(".react-flow__node")?.dataset.id;
    const node = id && nodes.get(id);
    if (!node || !node.data.image?.crop)
      throw new Error("Не удалось определить область обрезки изображения.");
    const key = JSON.stringify([node.data.image, node.width, node.height, size.width, size.height]);
    const asset = await images.add(key, async () => {
      const canvas = presentationImageCanvas(node, originals[i], size);
      try {
        return blobDataUrl(await pngBlob(canvas));
      } finally {
        canvas.width = canvas.height = 0;
      }
    });
    const cropped = document.createElement("img");
    cropped.alt = image.alt;
    cropped.dataset.deckId = String(asset);
    image.closest(".board-image-content")!.replaceChildren(cropped);
  });
}

async function captureFrames<T>(
  board: Board,
  slides: PresentationSlide[],
  store: (frame: RenderedFrame) => T,
  images?: PresentationImages,
) {
  const styleAsset = exportAssetLoader();
  const imageAsset = exportAssetLoader(!images);
  const scene = document.createElement("div");
  scene.className = "board-workspace presentation-export-scene";
  scene.inert = true;
  scene.style.cssText = "position:fixed;right:100%;top:0;min-height:0;";
  document.body.append(scene);
  const root = createRoot(scene);
  const collected = new Set<string>();
  const loaded = new WeakSet<CSSStyleSheet>();
  const fonts = new PresentationFonts();
  try {
    const frames: T[] = [];
    for (const slide of slides) {
      const size = presentationSize(slide);
      scene.style.width = `${size.width}px`;
      scene.style.height = `${size.height}px`;
      const blocks = board.document.nodes.filter(
        (node) => node.slideId === slide.id,
      );
      if (blocks.some((node) => node.data.view === "custom"))
        throw new Error(
          `Автономный экспорт слайда «${slide.title}» с кастомным графиком пока не поддерживается.`,
        );
      scene.style.background = presentationBackground(slide);
      flushSync(() =>
        root.render(
          <PresentationScene
            key={slide.id}
            boardId={board.id}
            document={board.document}
            slide={slide}
          />,
        ),
      );
      await waitForScene(scene, slide);
      fonts.collectText(scene);
      await collectSceneStyles(styleAsset, collected, loaded, fonts);
      const copy = scene.cloneNode(true) as HTMLDivElement;
      copy.inert = false;
      if (images) await embedCroppedImages(scene, copy, blocks, images, size);
      if (copy.querySelector("iframe, object, embed"))
        throw new Error(
          `На слайде «${slide.title}» есть встроенный блок, который нельзя перенести в автономный файл.`,
        );
      const originals = Array.from(scene.querySelectorAll("canvas"));
      await processPresentationAssets(copy.querySelectorAll("canvas"), async (canvas, index) => {
        const image = document.createElement("img");
        image.src = await blobDataUrl(await pngBlob(originals[index]));
        image.style.cssText = canvas.style.cssText;
        image.className = canvas.className;
        image.width = canvas.width;
        image.height = canvas.height;
        canvas.replaceWith(image);
        canvas.width = canvas.height = 0;
      });
      copy.style.cssText = `background:${presentationBackground(slide)};`;
      // The standalone slide no longer inherits the application's root styles.
      copy.style.fontFamily = getComputedStyle(scene).fontFamily;
      for (const name of ["--font-sans", "--font-mono", "--font-table"]) {
        copy.style.setProperty(name, document.documentElement.style.getPropertyValue(name));
      }
      copy
        .querySelectorAll("script, style, link")
        .forEach((element) => element.remove());
      for (const element of copy.querySelectorAll("*")) {
        for (const attribute of Array.from(element.attributes)) {
          if (
            attribute.name.startsWith("on") ||
            attribute.name === "srcset" ||
            attribute.name === "autofocus"
          )
            element.removeAttribute(attribute.name);
        }
      }
      copy
        .querySelectorAll("a[href]")
        .forEach((anchor) => anchor.removeAttribute("href"));
      await processPresentationAssets(
        copy.querySelectorAll("img[src], image[href], image[xlink\\:href]"),
        async (image) => {
          const attr = image.hasAttribute("src")
            ? "src"
            : image.hasAttribute("href")
              ? "href"
              : "xlink:href";
          const source = image.getAttribute(attr);
          if (!source || source.startsWith("#")) return;
          const load = () => imageAsset(source, document.baseURI);
          if (!images || source.startsWith("data:")) {
            image.setAttribute(attr, await load());
            return;
          }
          const id = await images.add(new URL(source, document.baseURI).href, load);
          image.removeAttribute(attr);
          image.setAttribute("data-deck-id", String(id));
          if (attr === "xlink:href") image.setAttribute("data-deck-xlink", "");
        },
      );
      frames.push(store({ ...size, title: slide.title, html: copy.outerHTML }));
      copy.replaceChildren();
      flushSync(() => root.render(null));
    }
    collected.add(await fonts.css(styleAsset));
    return {
      frames,
      styles: Array.from(collected).join("\n"),
    };
  } finally {
    root.unmount();
    scene.remove();
  }
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export async function captureSlide(
  board: Board,
  slide: PresentationSlide,
  mode: "slide" | "transparent-plot" = "slide",
): Promise<HTMLCanvasElement> {
  const { width, height } = presentationSize(slide);
  const {
    frames: [frame],
    styles,
  } = await captureFrames(board, [slide], frame => frame);
  const wrapper = document.createElement("div");
  wrapper.dataset.appearance = document.documentElement.dataset.appearance ?? "miracle";
  wrapper.dataset.theme = document.documentElement.dataset.theme ?? "dark";
  wrapper.style.cssText = `width:${width}px;height:${height}px;`;
  const rootStyle = getComputedStyle(document.documentElement);
  wrapper.style.fontFamily = rootStyle.fontFamily;
  wrapper.style.fontSize = rootStyle.fontSize;
  const style = document.createElement("style");
  style.textContent = styles + staticSceneStyles;
  wrapper.append(style);
  wrapper.insertAdjacentHTML("beforeend", frame.html);
  if (mode === "transparent-plot") {
    // Ink was resolved against the parent frames when the scene was rendered.
    // PowerPoint draws those frames separately, below the transparent curves.
    const scene = wrapper.querySelector<HTMLElement>(".presentation-export-scene")!;
    if (!scene.querySelector(".function-plot svg, svg.board-drawing"))
      throw new Error("Не удалось отобразить рисунок или график функций.");
    scene.style.background = "transparent";
    scene.querySelectorAll(".board-artifact-frame").forEach(frame => frame.remove());
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${new XMLSerializer().serializeToString(wrapper)}</foreignObject></svg>`;
  const image = new Image();
  image.src = await blobDataUrl(
    new Blob([svg], { type: "image/svg+xml;charset=utf-8" }),
  );
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Браузер не смог подготовить PNG.");
  context.drawImage(image, 0, 0);
  // A browser may decode the SVG but omit the foreignObject when rasterizing.
  if (mode === "slide" && !context.getImageData(0, 0, 1, 1).data[3])
    throw new Error("Браузер не отобразил содержимое слайда в PNG.");
  return canvas;
}

export async function exportRenderedPresentation(
  board: Board,
  currentSlideId: string,
  format: RenderedPresentationFormat,
  printWindow?: Window,
) {
  const allSlides = board.document.slides ?? [];
  const file = (name: string) =>
    name.replace(/[\\/:*?"<>|]+/g, "_").trim() || "presentation";
  if (format === "png") {
    const slide = allSlides.find((item) => item.id === currentSlideId);
    if (!slide) throw new Error("Слайд для экспорта не найден.");
    const canvas = await captureSlide(board, slide);
    try {
      download(await pngBlob(canvas), file(slide.title) + ".png");
    } finally {
      canvas.width = canvas.height = 0;
    }
    return;
  }
  const slides = allSlides.filter((slide) => !slide.skipped);
  if (!slides.length) throw new Error("Нет слайдов для показа.");
  const images = new PresentationImages();
  const { frames, styles } = await captureFrames(board, slides, ({ html, ...frame }) => (
    { ...frame, html: new Blob([html]) }
  ), images);
  const parts = renderedPresentationParts({
    title: board.name,
    appearance: document.documentElement.dataset.appearance,
    theme: document.documentElement.dataset.theme ?? "dark",
    frames,
    images,
    styles,
    initial: Math.max(
      0,
      slides.findIndex((slide) => slide.id === currentSlideId),
    ),
  });
  const blob = new Blob(parts, { type: "text/html;charset=utf-8" });
  if (format === "html") {
    download(blob, file(board.name) + ".html");
    return;
  }
  if (!printWindow || printWindow.closed)
    throw new Error("Окно печати закрыто.");
  const url = URL.createObjectURL(blob);
  const closed = () => URL.revokeObjectURL(url);
  printWindow.location.replace(url);
  // Wait for the newly navigated document and its embedded assets.
  await new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + 15_000;
    const interval = window.setInterval(() => {
      if (printWindow.closed || Date.now() >= deadline) {
        window.clearInterval(interval);
        reject(new Error("Не удалось открыть слайды для печати."));
      } else if (
        printWindow.location.href === url &&
        printWindow.document.readyState === "complete"
      ) {
        window.clearInterval(interval);
        resolve();
      }
    }, 50);
  }).catch((error) => {
    closed();
    throw error;
  });
  printWindow.addEventListener("pagehide", closed, { once: true });
  await printWindow.document.fonts.ready;
  printWindow.print();
}
