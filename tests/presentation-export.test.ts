// @vitest-environment jsdom
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
import { PresentationImages, processPresentationAssets } from "../src/client/board/presentation-assets";
import {
  embedPresentationCssUrls,
  renderedPresentationHtml,
} from "../src/client/board/presentation-export";

it("shares an image dictionary across slides and limits concurrent encoders", async () => {
  const images = new PresentationImages();
  const ids: number[] = [];
  let running = 0, peak = 0, loaded = 0;
  await processPresentationAssets(["a", "a", "b", "c", "a", "d"], async (name, index) => {
    peak = Math.max(peak, ++running);
    ids[index] = await images.add(name, async () => {
      loaded++;
      return "data:image/png;base64,AAAA";
    });
    running--;
  });
  expect(peak).toBe(3);
  expect(loaded).toBe(4);
  expect(images.parts).toHaveLength(4);
  expect(ids[0]).toBe(ids[1]);
  expect(ids[0]).toBe(ids[4]);
});

it("keeps all rendered frames in one offline HTML document and navigates them by keyboard", () => {
  const html = renderedPresentationHtml({
    title: "Тест <презентации>",
    styles: "",
    theme: "dark",
    frames: [
      {
        title: "Первый",
        html: '<div style="background: #183a32"><span>Первая фигура</span><img src="data:image/png;base64,AA==" alt="Схема"></div>',
      },
      {
        title: "Второй",
        html: '<div style="background: #f5f2e7"><span>Вторая фигура</span></div>',
      },
    ],
  });
  const { window } = new JSDOM(html, { runScripts: "dangerously" });
  try {
    expect(window.document.title).toBe("Тест <презентации>");
    const frames = Array.from(
      window.document.querySelectorAll("main > section"),
    );
    expect(frames.map((frame) => frame.getAttribute("aria-label"))).toEqual([
      "Первый",
      "Второй",
    ]);
    expect(frames.map((frame) => frame.hasAttribute("hidden"))).toEqual([
      false,
      true,
    ]);
    const stage = window.document.querySelector("main")!;
    expect(stage.style.backgroundColor).toBe("rgb(24, 58, 50)");
    window.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "ArrowRight" }),
    );
    expect(frames.map((frame) => frame.hasAttribute("hidden"))).toEqual([
      true,
      false,
    ]);
    expect(stage.style.backgroundColor).toBe("rgb(245, 242, 231)");
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Home" }));
    expect(frames.map((frame) => frame.hasAttribute("hidden"))).toEqual([
      false,
      true,
    ]);
    expect(window.document.characterSet).toBe("UTF-8");
    expect(window.document.querySelector("main")?.textContent).toContain(
      "Первая фигура",
    );
    expect(
      window.document.querySelector("[src]:not([src^='data:']), link[href]"),
    ).toBeNull();
  } finally {
    window.close();
  }
});

it("fits the active HTML slide and prints one named page size per distinct aspect", () => {
  const html = renderedPresentationHtml({
    title: "Слайды", styles: "", theme: "dark",
    frames: [
      { title: "Старый", html: "<div></div>" },
      { title: "Портрет", html: "<div></div>", width: 720, height: 1280 },
      { title: "Ещё один", html: "<div></div>", width: 720, height: 1280 },
    ],
  });
  expect(html).toContain("@page slide0{size:1600px 900px;margin:0}");
  expect(html).toContain("@page slide1{size:720px 1280px;margin:0}");
  expect(html.match(/@page slide/g)).toHaveLength(2);
  const { window } = new JSDOM(html, { runScripts: "dangerously" });
  try {
    const scale = () => Number(window.document.documentElement.style.getPropertyValue("--deck-scale"));
    expect(scale()).toBeCloseTo(Math.min(window.innerWidth / 1600, window.innerHeight / 900));
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(scale()).toBeCloseTo(Math.min(window.innerWidth / 720, window.innerHeight / 1280));
    const frame = window.document.querySelector<HTMLElement>("main > section:not([hidden])")!;
    expect(frame.style.width).toBe("720px");
    expect(frame.style.height).toBe("1280px");
    expect(frame.getAttribute("style")).toContain("page:slide1");
  } finally {
    window.close();
  }
});

it("embeds Cyrillic font URLs while preserving the font’s unicode range and SVG fragments", async () => {
  const resolved: string[] = [];
  const styles = await embedPresentationCssUrls(
    '@font-face{font-family:"PT Sans";src:url("../fonts/pt-sans-cyrillic.woff2") format("woff2");unicode-range:U+0400-045F}.plot{clip-path:url(#clip)}',
    "https://miracle.test/assets/app.css",
    async (url, base) => {
      if (url.startsWith("#")) return url;
      resolved.push(new URL(url, base).href);
      return "data:font/woff2;base64,d09GMg==";
    },
  );
  expect(resolved).toEqual([
    "https://miracle.test/fonts/pt-sans-cyrillic.woff2",
  ]);
  expect(styles).toContain('url("data:font/woff2;base64,d09GMg==")');
  expect(styles).toContain("unicode-range:U+0400-045F");
  expect(styles).toContain('url("#clip")');
});
