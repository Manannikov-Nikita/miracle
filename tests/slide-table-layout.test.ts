import { expect, it } from "vitest";
import { PRESENTATION_HEIGHT } from "../src/shared/presentation";
import {
  slideTableFontFit,
  slideTableLayout,
} from "../src/client/board/slide-table-layout";

const metrics = { header: 42, row: 38, summary: 0 };

it.each([true, false])("uses the full frame for the grid without reserving a page footer (scrollable=%s)", scrollable => {
  const result = slideTableLayout(160, { ...metrics, scrollable }, 6);
  expect(result).toMatchObject({ visible: 3, overflow: true, pageHeight: 156 });
  expect(slideTableLayout(160, metrics, 6).visible).toBe(2);
});

it("can split an auto-expanded table at the bottom of the slide", () => {
  const result = slideTableLayout(270, { ...metrics, scrollable: false }, 6, {}, 0, PRESENTATION_HEIGHT - 160);
  expect(result).toMatchObject({
    visible: 3,
    overflow: true,
    fullHeight: 270,
    pages: [{ offset: 0, limit: 3 }, { offset: 3, limit: 3 }],
  });
});

it.each([false, true, undefined])("uses the current slide edge for page splits (scrollable=%s)", scrollable => {
  const report = { ...metrics, scrollable };
  const short = slideTableLayout(270, report, 6, {}, 0, 560, 720);
  expect(short).toMatchObject({
    visible: scrollable === undefined ? 2 : 3,
    fullHeight: 270,
    pages: [{ offset: 0, limit: 3 }, { offset: 3, limit: 3 }],
  });
  expect(slideTableLayout(270, report, 6, {}, 0, 1000, 1280))
    .toMatchObject({ visible: 6, overflow: false, pages: [] });
});

it("keeps all complete rows at the exact fit and reserves navigation only for overflow", () => {
  expect(slideTableLayout(270, metrics, 6)).toMatchObject({
    visible: 6,
    overflow: false,
    fullHeight: 270,
    pages: [],
    pageHeight: 270,
  });
  const result = slideTableLayout(269, metrics, 6);
  expect(result).toMatchObject({
    visible: 5,
    overflow: true,
    pageHeight: 232,
    pages: [
      { offset: 0, limit: 5 },
      { offset: 5, limit: 1 },
    ],
  });
  expect(slideTableLayout(269, metrics, 6, {}, 5)).toMatchObject({
    visible: 1,
    overflow: true,
    pageHeight: 80,
    pages: [],
  });
});

it("reserves both padding edges for pagination, splitting and resizing", () => {
  const range = { surface: { mode: "auto", padding: 10 } } as const;
  expect(slideTableLayout(289, metrics, 6, range)).toMatchObject({
    innerHeight: 269,
    fullHeight: 290,
    pageHeight: 232,
    visible: 5,
    overflow: true,
    pages: [
      { offset: 0, limit: 5 },
      { offset: 5, limit: 1 },
    ],
  });
  expect(slideTableLayout(290, metrics, 6, range)).toMatchObject({
    visible: 6,
    overflow: false,
    fullHeight: 290,
  });
  const sides = { top: 15, right: 40, bottom: 5, left: 8 };
  expect(slideTableLayout(289, metrics, 6, { surface: { mode: "auto", padding: sides } }))
    .toEqual(slideTableLayout(289, metrics, 6, range));
});

it("respects the authored range and does not invent rows past a refreshed result", () => {
  const range = { offset: 6, limit: 8 };
  expect(slideTableLayout(270, metrics, 40, range)).toMatchObject({
    count: 8,
    end: 14,
    visible: 5,
    pages: [
      { offset: 6, limit: 6 },
      { offset: 12, limit: 2 },
    ],
  });
  expect(slideTableLayout(270, metrics, 12, range)).toMatchObject({
    count: 6,
    overflow: false,
  });
  expect(slideTableLayout(270, metrics, 3, range)).toMatchObject({
    count: 0,
    visible: 0,
    overflow: false,
  });
});

it("keeps wrapped cells intact, reserves totals and estimates unmeasured virtual rows", () => {
  const heights: number[] = [];
  heights[1] = 65;
  heights[3] = 72;
  const result = slideTableLayout(240, { ...metrics, heights, summary: 38 }, 5);
  expect(result).toMatchObject({
    fullHeight: 331,
    visible: 2,
    pageHeight: 183,
    overflow: true,
    pages: [
      { offset: 0, limit: 3 },
      { offset: 3, limit: 2 },
    ],
  });
});

it("does not offer partial splits for impossible or oversized decks", () => {
  expect(slideTableLayout(40, metrics, 10)).toMatchObject({
    pages: [],
    visible: 0,
    overflow: true,
  });
  expect(slideTableLayout(270, metrics, 1_000_000).pages).toEqual([]);
  expect(
    slideTableLayout(165, { ...metrics, heights: [38, 38, 190] }, 3).pages,
  ).toEqual([]);
});

it("keeps text legible and honours density, pinned totals and minimum heights", () => {
  expect(slideTableFontFit(235, metrics, 6)).toEqual({
    rowFontSize: 16,
    headerFontSize: 18,
  });
  expect(slideTableFontFit(210, metrics, 6)).toBeUndefined();
  expect(
    slideTableFontFit(234, { ...metrics, summary: 38 }, 6),
  ).toBeUndefined();
  expect(slideTableFontFit(234, metrics, 6, {}, true)).toBeUndefined();
  expect(
    slideTableFontFit(230, metrics, 6, { headerFontSize: 12, rowFontSize: 12 }),
  ).toBeUndefined();
});
