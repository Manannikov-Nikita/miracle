import type { VisualBounds } from "./board-geometry.js";
import type { Axis } from "./board-layout.js";
import type {
  BoardDocument,
  BoardKind,
  PresentationGrid,
  PresentationSlide,
} from "./types.js";

export const PRESENTATION_WIDTH = 1600;
export const PRESENTATION_HEIGHT = 900;
export const PRESENTATION_MAX_SLIDES = 100;
export const PRESENTATION_BACKGROUND = "#ffffff";
export const PRESENTATION_GRADIENT_ANGLE = 135;

export function presentationBackground({
  background,
  backgroundGradient,
}: Pick<PresentationSlide, "background" | "backgroundGradient">): string {
  return backgroundGradient
    ? `linear-gradient(${backgroundGradient.angle ?? PRESENTATION_GRADIENT_ANGLE}deg, ${background}, ${backgroundGradient.endColor})`
    : background;
}

export function presentationUsesDarkInk(background: string): boolean {
  const [red, green, blue] = [1, 3, 5].map((start) => {
    const value = parseInt(background.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return red * 0.2126 + green * 0.7152 + blue * 0.0722 > 0.179;
}

export const PRESENTATION_GRID_LIMITS = {
  columns: { min: 1, max: 24 },
  marginX: { min: 0, max: 760 },
  marginY: { min: 0, max: 410 },
  gutter: { min: 0, max: 200 },
  rowStep: { min: 4, max: PRESENTATION_HEIGHT },
  columnWidth: 8,
} as const;
export const DEFAULT_PRESENTATION_GRID: Readonly<PresentationGrid> = {
  columns: 12,
  marginX: 80,
  marginY: 60,
  gutter: 20,
  rowStep: 40,
  visible: false,
  snap: true,
};

export function presentationColumnWidth(grid: PresentationGrid): number {
  return (
    (PRESENTATION_WIDTH - 2 * grid.marginX - (grid.columns - 1) * grid.gutter) /
    grid.columns
  );
}

export function presentationGridLines(grid: PresentationGrid) {
  const frame = {
    x: grid.marginX,
    y: grid.marginY,
    right: PRESENTATION_WIDTH - grid.marginX,
    bottom: PRESENTATION_HEIGHT - grid.marginY,
  };
  const column = presentationColumnWidth(grid);
  const columns = Array.from({ length: grid.columns }, (_, index) => {
    const start = grid.marginX + index * (column + grid.gutter);
    const end = index === grid.columns - 1 ? frame.right : start + column;
    return { start, end };
  });
  const x = columns.flatMap(({ start, end }, index) =>
    index > 0 && grid.gutter === 0 ? [end] : [start, end],
  );
  const y: number[] = [];
  for (let row = frame.y; row < frame.bottom; row += grid.rowStep) y.push(row);
  y.push(frame.bottom);
  return { frame, columns, x, y };
}

export const PRESENTATION_SNAP_RADIUS = 14;

export function nearestPresentationGuide(
  box: VisualBounds,
  axis: Axis,
  lines: readonly number[],
  maxDistance: number,
  limits?: { start: number; end: number },
) {
  const anchors = [box[axis], axis === "x" ? box.right : box.bottom];
  let nearest: { delta: number; coordinate: number } | undefined;
  for (const coordinate of lines) {
    for (const anchor of anchors) {
      const delta = coordinate - anchor;
      if (
        Math.abs(delta) > maxDistance ||
        (limits && (delta < limits.start - 1e-8 || delta > limits.end + 1e-8))
      )
        continue;
      if (!nearest || Math.abs(delta) < Math.abs(nearest.delta))
        nearest = { delta, coordinate };
    }
  }
  if (!nearest) return undefined;
  let radius = maxDistance;
  if (!limits && nearest.delta !== 0) {
    // Leave room between incompatible positions, including when two edges
    // of the same selection are close to different guides.
    const direction = -Math.sign(nearest.delta);
    for (const coordinate of lines) {
      for (const anchor of anchors) {
        const distance = (coordinate - anchor - nearest.delta) * direction;
        if (distance > 1e-8) radius = Math.min(radius, distance * 0.46);
      }
    }
  }
  return { ...nearest, radius };
}

export function presentationInsertionScale(
  box: VisualBounds,
  grid: PresentationGrid,
) {
  const { frame } = presentationGridLines(grid);
  return Math.min(
    1,
    (frame.right - frame.x) / (box.right - box.x),
    (frame.bottom - frame.y) / (box.bottom - box.y),
  );
}

export function presentationInsertionOffset(
  box: VisualBounds,
  grid: PresentationGrid,
) {
  const { frame, x, y } = presentationGridLines(grid);
  const shift = (axis: Axis, lines: number[], start: number, end: number) => {
    const limits = { start, end: Math.max(start, end) };
    const snap =
      grid.snap && nearestPresentationGuide(box, axis, lines, Infinity, limits);
    return snap ? snap.delta : Math.max(limits.start, Math.min(0, limits.end));
  };
  return {
    x: shift("x", x, frame.x - box.x, frame.right - box.right),
    y: shift("y", y, frame.y - box.y, frame.bottom - box.bottom),
  };
}

export function boardKind(document: Pick<BoardDocument, "kind">): BoardKind {
  return document.kind ?? "board";
}

export function emptyPresentationDocument(grid = DEFAULT_PRESENTATION_GRID): BoardDocument {
  return {
    schemaVersion: 1,
    kind: "presentation",
    slides: [
      {
        id: crypto.randomUUID(),
        title: "Слайд 1",
        background: PRESENTATION_BACKGROUND,
        grid: { ...grid },
      },
    ],
    nodes: [],
    edges: [],
  };
}
