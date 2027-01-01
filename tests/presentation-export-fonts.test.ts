// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import onest from "@fontsource-variable/onest/files/onest-cyrillic-wght-normal.woff2?url";
import latin from "@fontsource-variable/onest/files/onest-latin-wght-normal.woff2?url";
import inter from "@fontsource-variable/inter/files/inter-cyrillic-wght-normal.woff2?url";
import caveat from "@fontsource-variable/caveat/files/caveat-cyrillic-wght-normal.woff2?url";
import type { Board, PresentationSlide } from "../src/shared/types";
import {
  captureSlide,
  exportRenderedPresentation,
} from "../src/client/board/presentation-export";

vi.mock("../src/client/board/PresentationScene", () => ({
  default: ({ slide }: { slide: PresentationSlide }) =>
    createElement("span", { style: { fontFamily: slide.title } }, "Слайд"),
}));

const slides: PresentationSlide[] = [
  {
    id: "local",
    title: 'Arial, "Inter Variable", sans-serif',
    background: "#ffffff",
  },
  {
    id: "onest",
    title: '"Onest Variable", "Inter Variable", sans-serif',
    background: "#ffffff",
  },
  {
    id: "skipped",
    title: '"Caveat Variable", cursive',
    skipped: true,
    background: "#ffffff",
  },
];
const board: Board = {
  id: "deck",
  name: "Шрифты",
  revision: 1,
  updatedAt: "",
  document: {
    schemaVersion: 1,
    kind: "presentation",
    nodes: [],
    edges: [],
    slides,
  },
};

// jsdom parses font-face descriptors as ordinary element properties, dropping
// src and unicode-range. Supply the CSSOM descriptors exposed by a browser.
function face(family: string, src: string, range = "") {
  const properties: Record<string, string> = {
    "font-family": family,
    "font-weight": "100 900",
    "unicode-range": range,
    src,
  };
  return {
    type: CSSRule.FONT_FACE_RULE,
    cssText: JSON.stringify(properties),
    style: { getPropertyValue: (key: string) => properties[key] ?? "" },
  };
}
const onestFace = face(
  '"Onest Variable"',
  `url("${onest}") format("woff2-variations")`,
  "U+0400-045F",
);
const sheet = {
  cssRules: [
    face(
      "Inter Variable",
      `url("${inter}") format("woff2"), url("inter.woff") format("woff")`,
    ),
    face("Caveat Variable", `url("${caveat}") format("woff2")`),
    face("Arial", 'local("Arial"), url("local-copy.woff2")'),
    face("Arial", 'url("data:font/woff2;base64,ZW1iZWRkZWQ=")'),
    face("Onest Variable", 'url("https://third-party.invalid/onest.woff2")'),
    face("Onest Variable", `url("${latin}")`, "U+0000-00FF"),
    onestFace,
    onestFace,
  ],
};

const fetchAsset = vi.fn(async (_url: URL) => ({
  ok: true,
  blob: async () => new Blob(["font"], { type: "font/woff2" }),
}));
const objectUrl = vi.fn((_blob: Blob) => "blob:deck");
const fonts = Object.getOwnPropertyDescriptor(document, "fonts");
const adopted = Object.getOwnPropertyDescriptor(document, "adoptedStyleSheets");
let svg: Blob | undefined;

beforeEach(() => {
  Object.defineProperty(document, "adoptedStyleSheets", {
    configurable: true,
    value: [sheet],
  });
  document.documentElement.style.setProperty(
    "--font-table",
    '"Onest Variable"',
  );
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { ready: Promise.resolve() },
  });
  vi.stubGlobal("fetch", fetchAsset);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = objectUrl;
      static revokeObjectURL = vi.fn();
    },
  );
  vi.stubGlobal(
    "FileReader",
    class extends EventTarget {
      result = "";
      readAsDataURL(file: Blob) {
        if (file.type.startsWith("image/svg+xml")) svg = file;
        this.result = "data:" + file.type + ";base64,Zm9udA==";
        this.dispatchEvent(new Event("load"));
      }
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});

afterEach(() => {
  svg = undefined;
  if (adopted) Object.defineProperty(document, "adoptedStyleSheets", adopted);
  else Reflect.deleteProperty(document, "adoptedStyleSheets");
  document.documentElement.style.removeProperty("--font-table");
  if (fonts) Object.defineProperty(document, "fonts", fonts);
  else Reflect.deleteProperty(document, "fonts");
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["html", "pdf"] as const)(
  "embeds only bundled WOFF2 families used on shown slides in %s, including local fallbacks",
  async (format) => {
    const print = vi.fn();
    const popup = {
      closed: false,
      location: { href: "blob:deck", replace: vi.fn() },
      document: { readyState: "complete", fonts: document.fonts },
      addEventListener: vi.fn(),
      print,
    };
    await exportRenderedPresentation(
      board,
      "local",
      format,
      popup as unknown as Window,
    );
    expect(print).toHaveBeenCalledTimes(format === "pdf" ? 1 : 0);
    expect(fetchAsset.mock.calls.map(([url]) => url.href).sort()).toEqual(
      [inter, onest].map((path) => new URL(path, document.baseURI).href).sort(),
    );
    const html = await objectUrl.mock.calls[0][0].text();
    expect(html.match(/@font-face/g)).toHaveLength(2);
    expect(html).toContain("The Onest Project Authors");
    expect(html).toContain("The Inter Project Authors");
    expect(html).toContain("SIL OPEN FONT LICENSE");
    expect(html).toContain("100 900");
    expect(html).toContain("U+0400-045F");
    expect(html).toContain("--font-table:");
    expect(html).toContain("Arial");
    expect(html).not.toMatch(
      /local\(|local-copy|third-party|ZW1iZWRkZWQ|inter\.woff|Caveat/,
    );
  },
);

it("rasterizes just the selected slide with its own fonts for PNG", async () => {
  vi.stubGlobal(
    "Image",
    class {
      async decode() {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
    getImageData: () => ({ data: [0, 0, 0, 255] }),
  } as unknown as CanvasRenderingContext2D);
  const canvas = await captureSlide(board, { ...slides[1], width: 720, height: 1280 });
  expect(canvas.width).toBe(720);
  expect(canvas.height).toBe(1280);
  expect(fetchAsset).toHaveBeenCalledTimes(1);
  expect(fetchAsset.mock.calls[0][0].href).toBe(
    new URL(onest, document.baseURI).href,
  );
  expect(await svg!.text()).toContain("The Onest Project Authors");
});
