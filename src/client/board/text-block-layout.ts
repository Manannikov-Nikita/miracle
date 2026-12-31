import type { CSSProperties } from "react";
import { getNodeVisualBounds, rotatePoint } from "../../shared/board-geometry";
import { paddingCss, paddingSides, type BoardPadding } from "../../shared/board-padding";
import { presentationSize } from "../../shared/presentation";
import { expandCornerRadii, isRectangularShape, resolveShape } from "../../shared/shapes";
import { textSegments } from "../../shared/text-runs";
import {
  resolveTextStyle,
  textRunStyleKeys,
  type TextFont,
  type TextStyleRun,
  type TextStyleSpec,
} from "../../shared/text-style";
import type { BoardNode } from "../../shared/types";
import { readFonts } from "../font-preferences";
import type { ResizeSides } from "./resize-snapping";
import { fontStack } from "./text-fonts";
import { formattedListText, textListMarkers, type ListKind } from "./text-list";

type InlineStyle = Omit<TextStyleRun, "start" | "end">;

// The editor and its offscreen measurement must reserve the same inset.
export function textInsets(padding: BoardPadding = 0, lineHeight = 1.25) {
  const { top, bottom } = paddingSides(padding);
  return {
    padding: paddingCss(padding),
    minHeight: `calc(${lineHeight}em + ${top + bottom}px)`,
  };
}

export function blockFont(spec: ReturnType<typeof resolveTextStyle>) {
  return {
    fontSize: `${spec.fontSize}px`,
    ...(spec.lineHeight && { lineHeight: spec.lineHeight }),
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
    ...(run.lineHeight && {
      lineHeight: run.lineHeight === "auto" ? "var(--board-auto-line-height, 1.25)" : run.lineHeight,
    }),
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

type Segments = ReturnType<typeof textSegments>;
type TextGroup = { runs: Segments; marker?: Segments; indent?: string; markerWidth?: string };

export function markerStyle(width: string) {
  return { width, marginInlineStart: `calc(-1 * ${width})` };
}

// Wrap only list paragraphs. Keep the line breaks as text nodes so DOM ranges,
// clipboard text and saved style offsets use the same UTF-16 positions.
function groupListItems(runs: Segments, fontSize: number, family: TextFont): TextGroup[] {
  const text = runs.length === 1 ? runs[0].text : runs.map(run => run.text).join("");
  const markers = textListMarkers(text);
  if (!markers.size) return [{ runs }];
  const groups: TextGroup[] = [];
  let index = 0, start = 0;
  function take(end: number) {
    const parts: Segments = [];
    if (start >= end) return parts;
    while (index < runs.length && runs[index].start < end) {
      const run = runs[index];
      const left = Math.max(run.start, start), right = Math.min(run.end, end);
      parts.push(left === run.start && right === run.end ? run :
        { ...run, start: left, end: right, text: text.slice(left, right) });
      if (run.end > end) break;
      index++;
    }
    start = end;
    return parts;
  }
  // Keep the parent column open across sublists so 9 and 10 still align.
  type Column = { depth: number; kind: ListKind; items: TextGroup[]; width: number; parent?: Column };
  const columns: Column[] = [];
  let level: Column | undefined;
  for (let from = 0; from < text.length;) {
    const marker = markers.get(from);
    const newline = text.indexOf("\n", from);
    if (!marker) level = undefined;
    else {
      while (level && level.depth > marker.depth) level = level.parent;
      if (level?.depth === marker.depth && (level.kind !== marker.kind || marker.number === 1))
        level = level.parent;
      if (level?.depth !== marker.depth) {
        level = { depth: marker.depth, kind: marker.kind, width: 0, items: [], parent: level };
        columns.push(level);
      }
      if (from > start) groups.push({ runs: take(from) });
      const prefix = take(marker.end);
      const item = { marker: prefix, runs: take(newline < 0 ? text.length : newline) };
      groups.push(item);
      level.items.push(item);
      // In fixed-width fonts the period and space each occupy a full cell.
      const markerWidth = prefix.reduce((sum, run) => {
        const font = run.fontFamily ?? family;
        const cell = font === "mono" ? 0.6 : font === "pressStart" ? 1 : 0;
        const scale = (run.fontSize ?? fontSize) / fontSize;
        for (const char of run.text) {
          if (char === "\t") continue;
          // All bullet glyphs share the same reserve. Count every digit
          // and separator of a compound number, including the final space.
          const glyph = /[. \u00a0]/.test(char) ? 0.3 : 0.65;
          sum += scale * (cell || glyph);
        }
        return sum;
      }, 0);
      level.width = Math.max(level.width, Math.ceil(markerWidth * 100) / 100);
    }
    if (newline < 0) break;
    from = newline + 1;
  }
  // Once sibling widths are known, resolve parents before their children.
  // A short bullet beneath "1.10" must still move the text to the right.
  for (const column of columns) {
    column.width = Math.max(column.width, column.parent?.width ?? 0);
    const indent = `${column.depth * 1.5 + column.width}em`;
    const markerWidth = `${column.width}em`;
    for (const item of column.items) {
      item.indent = indent;
      item.markerWidth = markerWidth;
    }
  }
  if (start < text.length) groups.push({ runs: take(text.length) });
  return groups;
}

// A line box always reserves room for the container font, even if every
// character is smaller. Lower that minimum and explicitly size inherited
// text. Keep the saved runs intact for selection, reset and further edits.
export function textLineLayout(
  segments: ReturnType<typeof textSegments>,
  baseSize: number,
  { lineHeight, fontFamily = "sans" }: Pick<TextStyleSpec, "lineHeight" | "fontFamily"> = {},
) {
  const fontSize = segments.reduce(
    (size, run) => Math.min(size, run.fontSize ?? baseSize),
    baseSize,
  );
  const runs: typeof segments = [];
  // A larger inherited line box would prevent a selected paragraph from
  // shrinking. Size every span explicitly when paragraph spacing varies.
  const hasSpacing = segments.some(run => run.lineHeight !== undefined);
  for (const segment of segments) {
    let run: typeof segment = hasSpacing && !segment.lineHeight
      ? { ...segment, lineHeight: lineHeight ?? "auto" }
      : segment;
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
  return { groups: groupListItems(runs, fontSize, fontFamily), fontSize, trailingSize, lineHeight: hasSpacing ? 1 : undefined };
}

export function renderTextSegments(
  editor: HTMLElement,
  { groups, trailingSize }: ReturnType<typeof textLineLayout>,
  underline: boolean,
) {
  const owner = editor.ownerDocument;
  const contents = owner.createDocumentFragment();
  function append(parent: HTMLElement | DocumentFragment, runs: Segments) {
    for (const segment of runs) {
      if (underline || styled(segment)) {
        const span = owner.createElement("span");
        span.textContent = segment.text;
        Object.assign(span.style, runAppearance(segment, underline));
        parent.append(span);
      } else {
        parent.append(owner.createTextNode(segment.text));
      }
    }
  }
  for (const { runs, marker, indent, markerWidth } of groups) {
    if (!marker || !indent) {
      append(contents, runs);
      continue;
    }
    const item = owner.createElement("span");
    item.className = "board-text-list-item";
    item.style.paddingInlineStart = indent;
    const prefix = owner.createElement("span");
    prefix.className = "board-text-list-marker";
    Object.assign(prefix.style, markerStyle(markerWidth ?? indent));
    append(prefix, marker);
    item.append(prefix);
    append(item, runs);
    contents.append(item);
  }
  if (trailingSize !== undefined) {
    const br = owner.createElement("br");
    br.style.fontSize = `${trailingSize}px`;
    contents.append(br);
  }
  editor.replaceChildren(contents);
}

function measuredText(node: BoardNode, spec: ReturnType<typeof resolveTextStyle>, padding?: BoardPadding) {
  const { text, textRuns } = formattedListText(node.data.text ?? "", node.data.textRuns);
  const value = document.createElement("div");
  value.className = "board-text-value";
  const layout = textLineLayout(textSegments(text, textRuns), spec.fontSize, spec);
  Object.assign(value.style, textInsets(padding, layout.lineHeight ?? spec.lineHeight), { fontSize: `${layout.fontSize}px` });
  if (layout.lineHeight) value.style.lineHeight = String(layout.lineHeight);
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

export function fitShapeText(node: BoardNode, sides?: ResizeSides, slideSize?: ReturnType<typeof presentationSize>): BoardNode {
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
  const style = { ...spec, fontFamily: shape?.fontFamily ?? readFonts().shape };
  Object.assign(area.style, blockFont(style));
  const value = measuredText(node, style);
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
  return keepTextOnSlide({ ...node, width: fittedWidth, height: fittedHeight, position }, slideSize);
}

function keepTextOnSlide(node: BoardNode, size = presentationSize()): BoardNode {
  if (!node.slideId) return node;
  const bounds = getNodeVisualBounds(node);
  const dx = Math.max(-bounds.x, Math.min(0, size.width - bounds.right));
  const dy = Math.max(-bounds.y, Math.min(0, size.height - bounds.bottom));
  if (!dx && !dy) return node;
  return { ...node, position: { x: node.position.x + dx, y: node.position.y + dy } };
}

// Keep a line-sized target for the caret and resize handles. The old 40px
// minimum was one line at 32px, but would reserve two lines at Body 16.
export function textBlockMinimum({ textStyle, textRuns }: BoardNode["data"]) {
  let size = textStyle?.fontSize ?? 32;
  for (const run of textRuns ?? []) size = Math.min(size, run.fontSize ?? size);
  return Math.min(40, Math.ceil(size * (textStyle?.lineHeight ?? 1.25)));
}

// Measure only on local edits, outside the zoomed viewport. The dimensions
// and text then enter history, frame layout and persistence in one change.
export function fitTextBlock(
  node: BoardNode,
  { center, anchorBottom, slideSize }: {
    center?: BoardNode["position"]; anchorBottom?: boolean; slideSize?: ReturnType<typeof presentationSize>;
  } = {},
): BoardNode {
  const { textStyle, kind } = node.data;
  if (kind === "shape") return fitShapeText(node, undefined, slideSize);
  if (kind !== "text") return node;
  const autoWidth = textStyle?.sizing === "auto";
  const spec = resolveTextStyle({
    ...textStyle,
    fontFamily: textStyle?.fontFamily ?? readFonts().text,
  });
  const minimum = textBlockMinimum(node.data);
  const maxWidth = node.slideId
    ? Math.max(minimum, (slideSize ?? presentationSize()).width - node.position.x)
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
  mirror.append(measuredText(node, spec, textStyle?.padding));
  document.body.append(mirror);
  const bounds = mirror.getBoundingClientRect();
  mirror.remove();
  if (!bounds.height) return node;
  const width = autoWidth ? Math.max(minimum, Math.ceil(bounds.width)) : node.width;
  const height = Math.min(10000, Math.ceil(bounds.height));
  // A manual height leaves room for more text, but cannot clip a line.
  if (textStyle?.sizing === "fixed" && height <= (node.height ?? 300)) return node;
  if (width === node.width && height === node.height) return node;
  // Growing a rotated line must keep its local start anchored on the canvas.
  let position = node.position;
  if (center) {
    position = { x: center.x - (width ?? 480) / 2, y: center.y - height / 2 };
  } else if (node.data.rotation || anchorBottom) {
    const dx = ((width ?? 480) - (node.width ?? 480)) / 2;
    const dy = (height - (node.height ?? 300)) / 2;
    const shift = rotatePoint({ x: dx, y: anchorBottom ? -dy : dy }, { x: 0, y: 0 }, node.data.rotation ?? 0);
    position = { x: node.position.x + shift.x - dx, y: node.position.y + shift.y - dy };
  }
  const fitted = { ...node, width, height, position };
  // An insertion preview is still relative to the pointer, before placement.
  return center ? fitted : keepTextOnSlide(fitted, slideSize);
}

export function resizeTextBlock(node: BoardNode, sides: ResizeSides = {}, slideSize?: ReturnType<typeof presentationSize>): BoardNode {
  if (node.data.kind !== "text") return node;
  const sizing = sides.top || sides.bottom || node.data.textStyle?.sizing === "fixed"
    ? "fixed" : "height";
  if (sizing !== node.data.textStyle?.sizing) {
    const textStyle = { ...node.data.textStyle, sizing } as const;
    node = { ...node, data: { ...node.data, textStyle } };
  }
  return fitTextBlock(node, { anchorBottom: sides.top, slideSize });
}
