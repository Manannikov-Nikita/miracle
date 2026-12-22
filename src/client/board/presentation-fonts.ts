import { processPresentationAssets } from "./presentation-assets";

function familyName(value: string) {
  return value
    .trim()
    .replace(/^["']|["']$/g, "")
    .toLowerCase();
}

// A missing or unfamiliar descriptor must never cause us to drop a font.
function unicodeRanges(value: string) {
  const ranges = [];
  for (const token of value.split(",")) {
    const match = /^U\+([\da-f?]{1,6})(?:-([\da-f]{1,6}))?$/i.exec(
      token.trim(),
    );
    if (!match) return;
    ranges.push({
      from: parseInt(match[1].replaceAll("?", "0"), 16),
      to: parseInt((match[2] ?? match[1]).replaceAll("?", "f"), 16),
    });
  }
  return ranges;
}

interface FontFace {
  family: string;
  descriptors: string;
  src: string;
  base: string;
  italic: boolean;
  ranges: ReturnType<typeof unicodeRanges>;
}

// Keep the individual copyright notices, but include a common OFL text once.
function fontNotices(licenses: Set<string>) {
  const notices = new Set<string>();
  const terms = new Set<string>();
  for (const license of licenses) {
    const ofl = license.indexOf(
      "This Font Software is licensed under the SIL Open Font License",
    );
    if (ofl > 0) {
      notices.add(license.slice(0, ofl).trim());
      terms.add(license.slice(ofl).trim());
    } else notices.add(license.trim());
  }
  const text = [...notices, ...terms].join("\n\n");
  return text ? "/*\n" + text.replaceAll("*/", "* /") + "\n*/" : "";
}

// Stylesheets can be removed between slides. Save descriptors while each
// slide is mounted, then fetch only faces needed by the complete deck.
export class PresentationFonts {
  private readonly used = new Map<string, Set<number>>();
  private readonly faces = new Map<string, FontFace>();

  collectText(scene: HTMLElement) {
    const texts = document.createTreeWalker(scene, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      const el = node.parentElement;
      if (!el || !node.nodeValue?.trim()) continue;
      if (el.closest("[hidden], script, style, title, desc")) continue;
      // Computed values include inherited CSS variables and per-run overrides.
      // Retain every fallback so the deck also works without the local font.
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const key = (style.fontStyle === "italic" ? "i" : "n") + style.fontFamily;
      const points = this.used.get(key) ?? new Set<number>();
      this.used.set(key, points);
      for (const char of node.nodeValue) points.add(char.codePointAt(0)!);
    }
  }

  collectFace(rule: CSSFontFaceRule, base: string) {
    const key = base + "\n" + rule.cssText;
    if (this.faces.has(key)) return;
    const style = rule.style;
    const family = familyName(style.getPropertyValue("font-family"));
    const src = style.getPropertyValue("src");
    // Rebuild src from the approved URL only. Never copy a local() source,
    // a user-provided data URL, or a redundant WOFF/TTF fallback.
    const descriptors = [
      "font-family",
      "font-weight",
      "font-style",
      "font-stretch",
      "font-display",
      "unicode-range",
    ]
      .map((key) => {
        const value = style.getPropertyValue(key);
        return value ? key + ":" + value + ";" : "";
      })
      .join("");
    this.faces.set(key, {
      family,
      descriptors,
      src,
      base,
      italic: style.getPropertyValue("font-style") === "italic",
      ranges: unicodeRanges(style.getPropertyValue("unicode-range")),
    });
  }

  async css(asset: (source: string, base: string) => Promise<string>) {
    if (!this.used.size || !this.faces.size) return "";
    const { presentationFontFiles } = await import("./presentation-font-files");
    const allowed = presentationFontFiles(document.baseURI);
    const licenses = new Set<string>();
    const selected = new Map<string, string>();
    const bundled = new Map<string, (FontFace & { url: string })[]>();
    for (const face of this.faces.values()) {
      for (const match of face.src.matchAll(
        /url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))\s*\)/gi,
      )) {
        const raw = match[1] ?? match[2] ?? match[3];
        if (!raw || !URL.canParse(raw, face.base)) continue;
        const url = new URL(raw, face.base).href;
        if (!allowed.has(url)) continue;
        const faces = bundled.get(face.family) ?? [];
        faces.push({ ...face, url });
        bundled.set(face.family, faces);
        break;
      }
    }
    for (const [key, points] of this.used) {
      const remaining = new Set(points);
      for (const name of key.slice(1).split(",")) {
        const faces = bundled.get(familyName(name));
        if (!faces) continue;
        const preferred = faces.filter(
          (face) => face.italic === (key[0] === "i"),
        );
        const covered = new Set<number>();
        for (const { ranges, url, descriptors } of preferred.length
          ? preferred
          : faces) {
          let needed = !ranges;
          if (ranges)
            for (const point of remaining) {
              if (ranges.some(({ from, to }) => point >= from && point <= to)) {
                covered.add(point);
                needed = true;
              }
            }
          if (!needed) continue;
          selected.set(url, descriptors);
          licenses.add(allowed.get(url)!);
        }
        // A system family consumes no characters. Its packaged fallback will
        // still be available when the deck is opened on a different machine.
        for (const point of covered) remaining.delete(point);
        if (!remaining.size) break;
      }
    }
    const css: string[] = [];
    await processPresentationAssets(
      [...selected],
      async ([url, descriptors], i) => {
        const data = await asset(url, document.baseURI);
        css[i] =
          `@font-face{${descriptors}src:url("${data}") format("woff2");}`;
      },
    );
    return [fontNotices(licenses), ...css].join("\n");
  }
}
