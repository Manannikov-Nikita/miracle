import type { CSSProperties } from "react";
import { paddingCss, paddingSides, type BoardPadding } from "../../shared/board-padding";
import {
  PRESENTATION_HEIGHT,
  PRESENTATION_WIDTH,
} from "../../shared/presentation";
import { textSegments } from "../../shared/text-runs";
import {
  resolveTextStyle,
  textRunStyleKeys,
  type TextStyleRun,
} from "../../shared/text-style";
import type { BoardNode } from "../../shared/types";
import { readFonts } from "../font-preferences";
import { fontFamilies } from "./text-fonts";

type InlineStyle = Omit<TextStyleRun, "start" | "end">;

// Older Markdown cards include the 14px toolbar gap in a shared inset.
// In independent mode all four values describe the actual editor padding.
export function markdownInsets(padding: BoardPadding = 18) {
  if (typeof padding !== "number") return padding;
  return { ...paddingSides(padding), top: Math.max(0, padding - 14) };
}

// Keep the inset on the measured text, so slide overflow checks include it.
export function textInsets(padding: BoardPadding = 0) {
  const { top, bottom } = paddingSides(padding);
  return {
    padding: paddingCss(padding),
    minHeight: `calc(1.25em + ${top + bottom}px)`,
  };
}

export function blockFont(spec: ReturnType<typeof resolveTextStyle>) {
  return {
    fontSize: `${spec.fontSize}px`,
    fontFamily: fontFamilies[spec.fontFamily],
    fontWeight: spec.bold ? 700 : 400,
    fontStyle: spec.italic ? "italic" : "normal",
  };
}

export function runAppearance(
  run: InlineStyle,
  underline: boolean,
): CSSProperties {
  const lines = [
    (run.underline ?? underline) && "underline",
    run.strikethrough && "line-through",
  ].filter(Boolean);
  // Unlike React, assigning undefined to span.style.fontFamily can select a
  // literal family named "undefined", losing the block font in the editor.
  return {
    ...(run.textColor && { color: run.textColor }),
    ...(run.fontSize !== undefined && { fontSize: `${run.fontSize}px` }),
    ...(run.fontFamily && { fontFamily: fontFamilies[run.fontFamily] }),
    ...(run.bold !== undefined && { fontWeight: run.bold ? 700 : 400 }),
    ...(run.italic !== undefined && {
      fontStyle: run.italic ? "italic" : "normal",
    }),
    ...(lines.length && { textDecoration: lines.join(" ") }),
  };
}

export function styled(run: InlineStyle) {
  return textRunStyleKeys.some((key) => run[key] !== undefined);
}

export function renderTextSegments(
  editor: HTMLElement,
  segments: ReturnType<typeof textSegments>,
  endsInNewline: boolean,
  underline: boolean,
) {
  const owner = editor.ownerDocument;
  const contents = owner.createDocumentFragment();
  for (const segment of segments) {
    if (underline || styled(segment)) {
      const span = owner.createElement("span");
      span.textContent = segment.text;
      Object.assign(span.style, runAppearance(segment, underline));
      contents.append(span);
    } else {
      contents.append(owner.createTextNode(segment.text));
    }
  }
  if (endsInNewline) contents.append(owner.createElement("br"));
  editor.replaceChildren(contents);
}

// Measure only on local edits, outside the zoomed viewport. The dimensions
// and text then enter history, frame layout and persistence in one change.
export function fitTextBlock(
  node: BoardNode,
  center?: BoardNode["position"],
): BoardNode {
  const { text = "", textStyle, textRuns, kind } = node.data;
  if (kind !== "text" || textStyle?.sizing === "fixed") return node;
  const autoWidth = textStyle?.sizing === "auto";
  const spec = resolveTextStyle({
    ...textStyle,
    fontFamily: textStyle?.fontFamily ?? readFonts().text,
  });
  const maxWidth = node.slideId
    ? Math.max(40, PRESENTATION_WIDTH - node.position.x)
    : 10000;
  const maxHeight = node.slideId
    ? Math.max(40, PRESENTATION_HEIGHT - node.position.y)
    : 10000;
  const mirror = document.createElement("div");
  mirror.className = "board-text-content";
  mirror.setAttribute("aria-hidden", "true");
  Object.assign(mirror.style, blockFont(spec), {
    position: "fixed",
    top: "0",
    left: "0",
    visibility: "hidden",
    pointerEvents: "none",
    width: autoWidth ? "max-content" : `${node.width ?? 480}px`,
    maxWidth: autoWidth ? `${Math.min(maxWidth, 10000)}px` : "none",
    height: "auto",
  });
  const value = document.createElement("div");
  value.className = "board-text-value";
  Object.assign(value.style, textInsets(textStyle?.padding));
  renderTextSegments(
    value,
    textSegments(text, textRuns),
    text.endsWith("\n"),
    false,
  );
  mirror.append(value);
  document.body.append(mirror);
  const bounds = mirror.getBoundingClientRect();
  mirror.remove();
  if (!bounds.height) return node;
  const width = autoWidth ? Math.max(40, Math.ceil(bounds.width)) : node.width;
  const height = Math.min(
    maxHeight,
    10000,
    Math.max(40, Math.ceil(bounds.height)),
  );
  if (width === node.width && height === node.height) return node;
  return {
    ...node,
    width,
    height,
    position: center
      ? { x: center.x - (width ?? 480) / 2, y: center.y - height / 2 }
      : node.position,
  };
}

export function resizeTextBlock(node: BoardNode, vertical: boolean): BoardNode {
  if (node.data.kind !== "text" || node.data.textStyle?.sizing === "fixed")
    return node;
  const textStyle = {
    ...node.data.textStyle,
    sizing: vertical ? ("fixed" as const) : ("height" as const),
  };
  return fitTextBlock({ ...node, data: { ...node.data, textStyle } });
}
