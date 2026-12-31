import { describe, expect, it } from "vitest";
import { boardDocumentSchema } from "../src/shared/board-schema";
import {
  DEFAULT_PRESENTATION_GRID,
  emptyPresentationDocument,
  presentationGridLines,
} from "../src/shared/presentation";
import {
  createPresentationLayout,
  type PresentationLayout,
} from "../src/shared/presentation-layouts";

function luminance(color: string) {
  const values = color
    .slice(1)
    .match(/.{2}/g)!
    .map((channel) => {
      const value = Number.parseInt(channel, 16) / 255;
      return value <= 0.04045
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4;
    });
  return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
}

const expectedFrames = [
  ["cover", 1, 2],
  ["comparison", 2, 5],
  ["metric", 1, 3],
] as const satisfies readonly [PresentationLayout, number, number][];

describe("presentation layout templates", () => {
  it.each(expectedFrames)(
    "creates editable, bounded and legible %s content for any slide",
    (layout, frameCount, textCount) => {
      for (const background of ["#ffffff", "#182038"]) {
        const document = emptyPresentationDocument();
        const slide = { ...document.slides![0], background };
        const nodes = createPresentationLayout(layout, slide);
        const frames = nodes.filter(({ data }) => data.kind === "frame");
        expect(frames).toHaveLength(frameCount);
        expect(nodes.filter(({ data }) => data.kind === "text")).toHaveLength(
          textCount,
        );
        expect(
          boardDocumentSchema.parse({
            ...document,
            slides: [slide],
            nodes,
          }).nodes,
        ).toEqual(nodes);
        expect([...new Set(nodes.map(({ slideId }) => slideId))]).toEqual([
          slide.id,
        ]);
        expect(new Set(nodes.map(({ id }) => id)).size).toBe(nodes.length);
        const next = createPresentationLayout(layout, slide);
        expect(
          next.some(({ id }) => nodes.some((node) => node.id === id)),
        ).toBe(false);

        const byId = new Map(nodes.map((node) => [node.id, node]));
        const contained = new Set(
          frames.flatMap(({ data }) => data.frame!.childIds),
        );
        const titles = nodes.filter(
          ({ id, data }) => data.kind === "text" && !contained.has(id),
        );
        expect(titles).toHaveLength(layout === "comparison" ? 1 : 0);
        for (const title of titles) {
          const ink = luminance(title.data.textStyle!.textColor!);
          const surface = luminance(background);
          expect(
            (Math.max(surface, ink) + 0.05) / (Math.min(surface, ink) + 0.05),
          ).toBeGreaterThan(4.5);
          expect(title.data.text?.trim()).toBeTruthy();
        }
        for (const frame of frames) {
          expect(frame.position.x).toBeGreaterThanOrEqual(80);
          expect(frame.position.y).toBeGreaterThanOrEqual(60);
          const right = frame.position.x + frame.width!;
          const bottom = frame.position.y + frame.height!;
          expect(right).toBeLessThanOrEqual(slide.width! - 80);
          expect(bottom).toBeLessThanOrEqual(slide.height! - 60);
          expect(frame.data.frame?.layout).toBe("free");
          const surface = luminance(frame.data.frame!.background);
          for (const childId of frame.data.frame!.childIds) {
            const child = byId.get(childId)!;
            expect(child.data.kind).toBe("text");
            expect(child.data.text?.trim()).toBeTruthy();
            expect(child.position.x).toBeGreaterThan(frame.position.x);
            expect(child.position.y).toBeGreaterThan(frame.position.y);
            expect(child.position.x + child.width!).toBeLessThan(right);
            expect(child.position.y + child.height!).toBeLessThan(bottom);
            const ink = luminance(child.data.textStyle!.textColor!);
            expect(
              (Math.max(surface, ink) + 0.05) / (Math.min(surface, ink) + 0.05),
            ).toBeGreaterThan(4.5);
          }
        }
      }
    },
  );

  it("starts a chart slide with editable source data and slide-local frame membership", () => {
    const doc = emptyPresentationDocument();
    const nodes = createPresentationLayout("chart", doc.slides![0]);
    expect(boardDocumentSchema.safeParse({ ...doc, nodes }).success).toBe(true);
    const chart = nodes.find((node) => node.data.view === "chart")!;
    expect(chart.data.visualTable?.rows).toHaveLength(4);
    expect(
      nodes.find((node) => node.data.kind === "frame")?.data.frame?.childIds,
    ).toContain(chart.id);
  });

  it("uses a standalone comparison heading with enough size separation", () => {
    const slide = emptyPresentationDocument().slides![0];
    const nodes = createPresentationLayout("comparison", slide);
    const frames = nodes.filter(({ data }) => data.kind === "frame");
    const text = nodes.filter(({ data }) => data.kind === "text");
    const childIds = new Set(
      frames.flatMap(({ data }) => data.frame!.childIds),
    );
    const title = text.find(({ id }) => !childIds.has(id))!;
    const childSizes = text
      .filter(({ id }) => childIds.has(id))
      .map(({ data }) => data.textStyle!.fontSize!);
    expect(title.data.textStyle!.fontSize!).toBeGreaterThan(
      Math.max(...childSizes) * 1.5,
    );
    expect(title.position.y + title.height!).toBeLessThan(frames[0].position.y);
  });

  it.each([
    {
      columns: 4,
      marginX: 120,
      marginY: 100,
      gutter: 40,
      edges: [120, 620, 660, 1160],
    },
    {
      columns: 5,
      marginX: 160,
      marginY: 90,
      gutter: 20,
      edges: [160, 532, 748, 1120],
    },
  ])(
    "aligns comparable cards to a $columns-column grid",
    ({ edges, ...grid }) => {
      const slide = {
        ...emptyPresentationDocument().slides![0],
        grid: { ...DEFAULT_PRESENTATION_GRID, ...grid },
      };
      const nodes = createPresentationLayout("comparison", slide);
      const frames = nodes.filter(({ data }) => data.kind === "frame");
      const actual = frames.flatMap(frame => [frame.position.x, frame.position.x + frame.width!]);
      expect(actual).toHaveLength(edges.length);
      actual.forEach((value, i) => expect(value).toBeCloseTo(edges[i]));
      expect(frames[0].width).toBe(frames[1].width);
      expect(frames[0].height).toBe(frames[1].height);
      for (const node of nodes) {
        expect(node.position.y).toBeGreaterThanOrEqual(grid.marginY);
        expect(node.position.y + node.height!).toBeLessThanOrEqual(
          slide.height! - grid.marginY,
        );
      }
    },
  );

  it.each([
    { columns: 1, marginX: 400, marginY: 160, gutter: 0 },
    { columns: 2, marginX: 760, marginY: 410, gutter: 64 },
  ])(
    "keeps all templates within a $columns-column grid with limited room",
    (grid) => {
      const document = emptyPresentationDocument();
      const slide = {
        ...document.slides![0],
        width: 360.5,
        height: 640,
        grid: { ...DEFAULT_PRESENTATION_GRID, ...grid },
      };
      const { frame } = presentationGridLines(slide.grid, slide);
      expect(frame.x).toBeGreaterThanOrEqual(0);
      expect(frame.y).toBeGreaterThanOrEqual(0);
      expect(frame.right).toBeLessThanOrEqual(slide.width);
      expect(frame.bottom).toBeLessThanOrEqual(slide.height);
      for (const [layout] of expectedFrames) {
        const nodes = createPresentationLayout(layout, slide);
        expect(
          boardDocumentSchema.safeParse({ ...document, slides: [slide], nodes })
            .success,
        ).toBe(true);
        for (const node of nodes) {
          expect(node.position.x).toBeGreaterThanOrEqual(frame.x);
          expect(node.position.y).toBeGreaterThanOrEqual(frame.y);
          expect(node.position.x + node.width!).toBeLessThanOrEqual(
            frame.right + 1e-8,
          );
          expect(node.position.y + node.height!).toBeLessThanOrEqual(
            frame.bottom + 1e-8,
          );
        }
      }
    },
  );
});
