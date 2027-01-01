import { expect, it } from "vitest";
import type { BoardNode, BoardNodeData } from "../src/shared/types";
import { resolveShape } from "../src/shared/shapes";
import { defaultTableHeight } from "../src/client/board/canvas-tools";
import { applySelectionStyle, commonValues, selectionText } from "../src/client/board/selection-style";

const node = (data: BoardNodeData): BoardNode => ({
  id: "n",
  type: "artifact",
  groupId: "group",
  position: { x: 10, y: 30 },
  data,
});
const ink = "#eeeff0";
const fonts = { shape: "mono", text: "serif" } as const;
const shape = node({
  kind: "shape",
  title: "",
  shape: {
    type: "ellipse",
    fill: "#112233",
    textColor: "#990099",
    strokeWidth: 3,
    rotation: 90,
  },
});
const line = node({ kind: "shape", title: "", shape: { type: "line", lineEnd: "arrow" } });
const text = node({
  kind: "text",
  title: "",
  text: "abc",
  textStyle: { fontSize: 24, sizing: "fixed" },
  textRuns: [{ start: 0, end: 2, textColor: "#cc1122", underline: true }],
});

it("shows only shared text values and treats inline overrides as different", () => {
  const values = [text, shape].map((n) => selectionText(n, ink, fonts)!);
  expect(values[0].textColor).toBeUndefined();
  expect(values[0].fontFamily).toBe("serif");
  expect(values[1].fontFamily).toBe("mono");
  expect(commonValues(values)).toMatchObject({ fontSize: 24, italic: false });
  expect(commonValues(values).fontFamily).toBeUndefined();
  expect(selectionText(line, ink, fonts)).toBeUndefined();
});

it("applies only the requested text attribute across kinds, including formatted spans", () => {
  const textColor = "#334455";
  const paint = (n: BoardNode) => applySelectionStyle(n, { kind: "text", patch: { textColor } }, ink);
  expect(paint(shape)).toEqual({
    ...shape,
    data: { ...shape.data, shape: { ...shape.data.shape, textColor } },
  });
  expect(paint(text).data).toEqual({
    ...text.data,
    textStyle: { ...text.data.textStyle, textColor },
    textRuns: [{ start: 0, end: 2, underline: true }],
  });
  const note = node({ ...text.data, kind: "note", textStyle: undefined });
  expect(paint(note).data.textRuns).toEqual([
    { start: 0, end: 2, underline: true, textColor },
    { start: 2, end: 3, textColor },
  ]);
  expect(paint(line)).toBe(line);
  const md = node({ kind: "markdown", title: "md" });
  expect(paint(md).data.textStyle).toEqual({ textColor });
  expect(applySelectionStyle(md, { kind: "text", patch: { bold: true } }, ink)).toBe(md);
});

it("edits line and shape strokes without changing other settings or non-shape blocks", () => {
  const stroke = (n: BoardNode) =>
    applySelectionStyle(n, { kind: "shape", patch: { stroke: "#000000" } }, ink);
  for (const n of [line, shape])
    expect(stroke(n)).toEqual({ ...n, data: { ...n.data, shape: { ...n.data.shape, stroke: "#000000" } } });
  expect(stroke(text)).toBe(text);
  const fill = (n: BoardNode) =>
    applySelectionStyle(n, { kind: "shape", patch: { fill: "transparent" } }, ink);
  expect(fill(line)).toBe(line);
  expect(resolveShape(fill(shape).data.shape, ink).stroke).toBe(resolveShape(shape.data.shape, ink).stroke);
  expect(applySelectionStyle(shape, { kind: "shape", patch: { cornerRadius: 3 } }, ink)).toBe(shape);
});

it("edits fill and stroke opacity independently and skips fill edits on lines", () => {
  const legacy = node({ ...shape.data, text: "Сводка", shape: { ...shape.data.shape!, opacity: 0.7 } });
  const fill = (n: BoardNode) => applySelectionStyle(n, { kind: "shape", patch: { fillOpacity: 0 } }, ink);
  const stroke = (n: BoardNode) => applySelectionStyle(n, { kind: "shape", patch: { strokeOpacity: 0.2 } }, ink);
  expect(fill(line)).toBe(line);
  expect(stroke(line).data.shape).toEqual({ ...line.data.shape, strokeOpacity: 0.2 });
  expect(resolveShape(fill(legacy).data.shape)).toMatchObject({ fillOpacity: 0, strokeOpacity: 0.7 });
  expect(stroke(fill(legacy)).data).toEqual({
    ...legacy.data,
    shape: { ...legacy.data.shape, fillOpacity: 0, strokeOpacity: 0.2 },
  });
  expect(stroke(text)).toBe(text);
});

it("restores inherited ink for selected text without losing other inline marks", () => {
  const painted = { ...text, data: { ...text.data, textStyle: { ...text.data.textStyle, textColor: "#112233" } } };
  const reset = applySelectionStyle(painted, { kind: "text", patch: { textColor: undefined } }, ink);
  expect(reset.data.textStyle).not.toHaveProperty("textColor");
  expect(reset.data.textRuns).toEqual([{ start: 0, end: 2, underline: true }]);
  expect(selectionText(reset, ink, fonts)?.textColor).toBe(ink);
});

it("applies a shared pixel radius to differently sized objects without overwriting other corners", () => {
  const round = (n: BoardNode) => applySelectionStyle(n, { kind: "radius", pixels: 10 }, ink);
  const box = { ...node({ kind: "shape", title: "", shape: { type: "rectangle" } }), width: 120, height: 100 };
  expect(round(box).data.shape?.cornerRadius).toBe(10);
  expect(round({ ...box, height: 50 }).data.shape?.cornerRadius).toBe(20);
  const single = applySelectionStyle(round(box), { kind: "radius", pixels: 15, corner: "topLeft" }, ink);
  expect(single.data.shape?.cornerRadius).toEqual({ topLeft: 15, topRight: 10, bottomLeft: 10, bottomRight: 10 });
  expect(round(line)).toBe(line);
  expect(round(shape)).toBe(shape);
});

it("keeps image crops and individual border widths across shared appearance edits", () => {
  const image = {
    id: "c".repeat(64), name: "sea.png", mimeType: "image/png" as const, size: 130,
    crop: { x: 0.1, y: 0, width: 0.9, height: 1 }, cornerRadius: { percent: 40 },
  };
  const photo = node({ kind: "image", title: "Sea", image, rotation: 30 });
  const paint = (n: BoardNode) => applySelectionStyle(n, { kind: "border", color: "#224466" }, ink);
  expect(paint(photo).data).toEqual({
    ...photo.data, image: { ...image, borderColor: "#224466", borderWidth: 1 },
  });
  const wide = applySelectionStyle(photo, { kind: "image", patch: { borderWidth: 4 } }, ink);
  expect(paint(wide).data.image?.borderWidth).toBe(4);
  expect(paint(shape).data.shape).toEqual({ ...shape.data.shape, stroke: "#224466" });
  expect(applySelectionStyle(photo, { kind: "radius", pixels: 8 }, ink).data.image)
    .toEqual({ ...image, cornerRadius: 8 });
});

it("changes shape presets while keeping custom titles and unrelated properties", () => {
  const box = node({
    kind: "shape", title: "Прямоугольник", shape: { type: "rectangle", rotation: 20, cornerRadius: 3 },
  });
  const rounded = (source: BoardNode) =>
    applySelectionStyle(source, { kind: "shape", patch: { type: "rounded-rectangle" } }, ink);
  expect(rounded(box).data.title).toBe("Скруглённый прямоугольник");
  expect(rounded(box).data.shape).toEqual({ type: "rounded-rectangle", rotation: 20 });
  expect(rounded(node({ ...box.data, title: "План" })).data.title).toBe("План");
  expect(rounded(line)).toBe(line);
});

it("keeps the contents, layout and membership of frames when changing their background", () => {
  const frame = { background: "#ffffff", layout: "row" as const, padding: 5, gap: 7, childIds: ["child"] };
  const n = node({ kind: "frame", title: "Фрейм", frame });
  const update = { kind: "frame" as const, patch: { background: "#ff0000" } };
  expect(applySelectionStyle(n, update, ink)).toEqual({
    ...n,
    data: { ...n.data, frame: { ...frame, ...update.patch } },
  });
  expect(applySelectionStyle(shape, update, ink)).toBe(shape);
});

it("adjusts only auto-sized tables when editing shared heading styles", () => {
  const table = node({ kind: "table", title: "Заголовок", subtitle: "Подзаголовок", titleColor: "#234567" });
  table.height = defaultTableHeight(table.data);
  const heading = { kind: "heading" as const, patch: { titleFontSize: 64 } };
  const resized = applySelectionStyle(table, heading, ink);
  expect(resized.height).toBeGreaterThan(table.height);
  expect(resized.height).toBe(defaultTableHeight(resized.data));
  expect(resized.data).toEqual({ ...table.data, titleFontSize: 64 });
  expect(applySelectionStyle({ ...table, height: 600 }, heading, ink).height).toBe(600);
  expect(applySelectionStyle(text, heading, ink)).toBe(text);
  const slideTable = { ...table, slideId: "slide" };
  expect(applySelectionStyle(slideTable, heading, ink)).toBe(slideTable);
});
