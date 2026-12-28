import type { CSSProperties } from "react";
import { getNodeVisualBounds, rotatePoint } from "../../shared/board-geometry";
import { paddingCss, paddingSides, type BoardPadding } from "../../shared/board-padding";
import {
  PRESENTATION_HEIGHT,
  PRESENTATION_WIDTH,
} from "../../shared/presentation";
import { expandCornerRadii, isRectangularShape, resolveShape } from "../../shared/shapes";
import { textSegments } from "../../shared/text-runs";
import {
  resolveTextStyle,
  textRunStyleKeys,
  type TextStyleRun,
} from "../../shared/text-style";
import type { BoardNode } from "../../shared/types";
import { readFonts } from "../font-preferences";
import type { ResizeSides } from "./resize-snapping";
import { fontStack } from "./text-fonts";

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
    fontFamily: fontStack(spec.fontFamily),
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
    ...(run.fontFamily && { fontFamily: fontStack(run.fontFamily) }),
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

// A line box always reserves room for the container font, even if every
// character is smaller. Lower that minimum and explicitly size inherited
// text. Keep the saved runs intact for selection, reset and further edits.
export function textLineLayout(
  segments: ReturnType<typeof textSegments>,
  baseSize: number,
) {
  const fontSize = segments.reduce(
    (size, run) => Math.min(size, run.fontSize ?? baseSize),
    baseSize,
  );
  const runs: typeof segments = [];
  for (const segment of segments) {
    let run = segment;
    const previousSize = runs.at(-1)?.fontSize;
    // Selecting a line with the mouse often leaves its newline unselected.
    // The break belongs to the preceding line, not the next paragraph.
    if (
      run.text.startsWith("\n") && run.fontSize === undefined &&
      previousSize !== undefined && previousSize !== baseSize
    ) {
      runs.push({ ...run, end: run.start + 1, text: "\n", fontSize: previousSize });
      if (run.text.length === 1) continue;
      run = { ...run, start: run.start + 1, text: run.text.slice(1) };
    }
    runs.push(fontSize !== baseSize && run.fontSize === undefined
      ? { ...run, fontSize: baseSize }
      : run);
  }
  const last = runs.at(-1);
  const trailingSize = last?.text.endsWith("\n")
    ? last.fontSize ?? baseSize
    : undefined;
  return { runs, fontSize, trailingSize };
}

export function renderTextSegments(
  editor: HTMLElement,
  { runs, trailingSize }: ReturnType<typeof textLineLayout>,
  underline: boolean,
) {
  const owner = editor.ownerDocument;
  const contents = owner.createDocumentFragment();
  for (const segment of runs) {
    if (underline || styled(segment)) {
      const span = owner.createElement("span");
      span.textContent = segment.text;
      Object.assign(span.style, runAppearance(segment, underline));
      contents.append(span);
    } else {
      contents.append(owner.createTextNode(segment.text));
    }
  }
  if (trailingSize !== undefined) {
    const br = owner.createElement("br");
    br.style.fontSize = `${trailingSize}px`;
    contents.append(br);
  }
  editor.replaceChildren(contents);
}

function measuredText(node: BoardNode, fontSize: number, padding?: BoardPadding) {
  const { text = "", textRuns } = node.data;
  const value = document.createElement("div");
  value.className = "board-text-value";
  const layout = textLineLayout(textSegments(text, textRuns), fontSize);
  Object.assign(value.style, textInsets(padding), { fontSize: `${layout.fontSize}px` });
  renderTextSegments(value, layout, false);
  return value;
}

// A 45° corner crosses the arc at (1 − 1/√2) of its radius. Leave a
// little extra for the caret, keeping the usual 5% inset up to 16% rounding.
export function shapeTextInset({ type, cornerRadius }: ReturnType<typeof resolveShape>) {
  if (!isRectangularShape(type)) return;
  const { topLeft, topRight, bottomRight, bottomLeft } = expandCornerRadii(cornerRadius);
  if (Math.max(topLeft, topRight, bottomRight, bottomLeft) <= 16) return;
  const inset = (a: number, b: number) => `${Math.max(16, a, b) * 5 / 16}%`;
  return [
    inset(topLeft, topRight), inset(topRight, bottomRight),
    inset(bottomRight, bottomLeft), inset(bottomLeft, topLeft),
  ].join(" ");
}

export function fitShapeText(node: BoardNode, sides?: ResizeSides): BoardNode {
  const { kind, text, shape } = node.data;
  if (kind !== "shape" || !text || shape?.type === "line") return node;
  const spec = resolveShape(shape);
  const width = node.width ?? 480;
  const height = node.height ?? 300;
  // The text area has different percentage insets for each silhouette.
  // A 100px reference height lets the same CSS supply the usable percentage.
  const mirror = document.createElement("div");
  mirror.className = `board-shape-content board-shape-${spec.type}`;
  mirror.setAttribute("aria-hidden", "true");
  Object.assign(mirror.style, {
    position: "fixed", top: "0", left: "0", visibility: "hidden",
    pointerEvents: "none", width: `${width}px`, height: "100px",
  });
  const area = document.createElement("div");
  area.className = "board-text-content board-shape-text-area";
  area.style.inset = shapeTextInset(spec) ?? "";
  Object.assign(area.style, blockFont({ ...spec, fontFamily: shape?.fontFamily ?? readFonts().shape }));
  const value = measuredText(node, spec.fontSize);
  // With overflow-wrap:anywhere only a single unbreakable glyph can force
  // more width. Normal words still wrap at the user-defined width.
  value.style.minWidth = "min-content";
  area.append(value);
  mirror.append(area);
  document.body.append(mirror);
  const available = area.getBoundingClientRect();
  const required = value.getBoundingClientRect();
  mirror.remove();
  if (!available.height || !required.height) return node;
  const fittedHeight = Math.max(height, Math.min(10000, Math.ceil(required.height * 100 / available.height)));
  const fittedWidth = available.width && required.width > available.width
    ? Math.min(10000, Math.ceil(width * required.width / available.width))
    : width;
  if (fittedHeight === height && fittedWidth === width) return node;

  // Keep the opposite edge fixed even for rotated shapes.
  const dx = (fittedWidth - width) / 2;
  const dy = (fittedHeight - height) / 2;
  const shift = rotatePoint(
    { x: sides?.left ? -dx : dx, y: sides?.top ? -dy : dy },
    { x: 0, y: 0 },
    spec.rotation,
  );
  const position = { x: node.position.x + shift.x - dx, y: node.position.y + shift.y - dy };
  const next = { ...node, width: fittedWidth, height: fittedHeight, position };
  if (node.slideId) {
    const bounds = getNodeVisualBounds(next);
    position.x += Math.max(-bounds.x, Math.min(0, PRESENTATION_WIDTH - bounds.right));
    position.y += Math.max(-bounds.y, Math.min(0, PRESENTATION_HEIGHT - bounds.bottom));
  }
  return next;
}

// Keep a line-sized target for the caret and resize handles. The old 40px
// minimum was one line at 32px, but would reserve two lines at Body 16.
export function textBlockMinimum({ textStyle, textRuns }: BoardNode["data"]) {
  let size = textStyle?.fontSize ?? 32;
  for (const run of textRuns ?? []) size = Math.min(size, run.fontSize ?? size);
  return Math.min(40, Math.ceil(size * 1.25));
}

// Measure only on local edits, outside the zoomed viewport. The dimensions
// and text then enter history, frame layout and persistence in one change.
export function fitTextBlock(
  node: BoardNode,
  center?: BoardNode["position"],
): BoardNode {
  const { textStyle, kind } = node.data;
  if (kind === "shape") return fitShapeText(node);
  if (kind !== "text" || textStyle?.sizing === "fixed") return node;
  const autoWidth = textStyle?.sizing === "auto";
  const spec = resolveTextStyle({
    ...textStyle,
    fontFamily: textStyle?.fontFamily ?? readFonts().text,
  });
  const minimum = textBlockMinimum(node.data);
  const maxWidth = node.slideId
    ? Math.max(minimum, PRESENTATION_WIDTH - node.position.x)
    : 10000;
  const maxHeight = node.slideId
    ? Math.max(minimum, PRESENTATION_HEIGHT - node.position.y)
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
  mirror.append(measuredText(node, spec.fontSize, textStyle?.padding));
  document.body.append(mirror);
  const bounds = mirror.getBoundingClientRect();
  mirror.remove();
  if (!bounds.height) return node;
  const width = autoWidth ? Math.max(minimum, Math.ceil(bounds.width)) : node.width;
  const height = Math.min(maxHeight, 10000, Math.ceil(bounds.height));
  if (width === node.width && height === node.height) return node;
  // Growing a rotated line must keep its local start anchored on the canvas.
  let position = node.position;
  if (center) {
    position = { x: center.x - (width ?? 480) / 2, y: center.y - height / 2 };
  } else if (node.data.rotation) {
    const dx = ((width ?? 480) - (node.width ?? 480)) / 2;
    const dy = (height - (node.height ?? 300)) / 2;
    const shift = rotatePoint({ x: dx, y: dy }, { x: 0, y: 0 }, node.data.rotation);
    position = { x: node.position.x + shift.x - dx, y: node.position.y + shift.y - dy };
  }
  return {
    ...node,
    width,
    height,
    position,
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
