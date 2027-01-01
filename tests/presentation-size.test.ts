import { expect, it } from "vitest";
import { presentationSlideSchema } from "../src/shared/board-schema";
import { firstChartFrame, DEFAULT_RESULT_SIZE } from "../src/shared/chart-size";
import type { PresentationSlide } from "../src/shared/types";
import {
  DEFAULT_PRESENTATION_GRID,
  emptyPresentationDocument,
  presentationColumnWidth,
  presentationGridLines,
  presentationInsertionOffset,
  presentationInsertionScale,
  presentationSize,
  presentationSlideDefaults,
} from "../src/shared/presentation";

const legacy: PresentationSlide = { id: "original", title: "Слайд", background: "#ffffff" };

it("keeps implicit legacy dimensions distinct from the default for new decks", () => {
  expect(presentationSlideSchema.parse(legacy)).toEqual(legacy);
  expect(presentationSize(legacy)).toEqual({ width: 1600, height: 900 });
  expect(presentationSlideDefaults(legacy)).toEqual({ width: 1600, height: 900 });
  expect(emptyPresentationDocument().slides?.[0]).toMatchObject({ width: 1280, height: 720 });
  const portrait = { width: 595.25, height: 841.9, lockAspectRatio: true };
  const slide = presentationSlideSchema.parse({ ...legacy, ...portrait });
  expect(presentationSlideDefaults(slide)).toEqual(portrait);
  expect(presentationSlideSchema.safeParse({ ...legacy, width: 160, height: 8192 }).success).toBe(true);
  for (const invalid of [{ width: 159.99 }, { height: 8192.01 }, { lockAspectRatio: 1 }])
    expect(presentationSlideSchema.safeParse({ ...legacy, ...invalid }).success).toBe(false);
});

it("fits an inherited grid into a tiny slide without changing its saved settings", () => {
  const size = { width: 160, height: 160 };
  const grid = { ...DEFAULT_PRESENTATION_GRID, columns: 24, marginX: 400, marginY: 400 };
  const initial = presentationGridLines(grid);
  const { columns, x, y } = presentationGridLines(grid, size);
  expect(columns).toHaveLength(24);
  expect(presentationColumnWidth(grid, size)).toBeCloseTo(160 / 24);
  for (const lines of [x, y]) {
    expect(lines[0]).toBeGreaterThanOrEqual(0);
    expect(lines.at(-1)).toBeLessThanOrEqual(160);
    expect(lines.slice(1).every((value, i) => value > lines[i])).toBe(true);
  }
  expect(presentationGridLines(grid)).toEqual(initial);
});

it("fits insertions and chart conversions against the actual slide boundaries", () => {
  const size = { width: 600, height: 800 };
  const grid = DEFAULT_PRESENTATION_GRID;
  expect(presentationInsertionScale({ x: 0, y: 0, right: 880, bottom: 800 }, grid, size)).toBe(0.5);
  expect(presentationInsertionOffset({ x: 600, y: 730, right: 700, bottom: 800 }, grid, false, size))
    .toEqual({ x: -180, y: -60 });
  expect(firstChartFrame({
    id: "chart", type: "artifact", slideId: "portrait",
    data: { kind: "table", title: "Таблица" },
    ...DEFAULT_RESULT_SIZE, position: { x: 60, y: 450 },
  }, size)).toEqual({ width: 600, height: 455, position: { x: 0, y: 345 } });
});
