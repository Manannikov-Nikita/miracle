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
export const DEFAULT_PRESENTATION_SIZE = { width: 1280, height: 720 } as const;
export const PRESENTATION_MIN_SIZE = 160;
export const PRESENTATION_MAX_SIZE = 8192;
export const PRESENTATION_MAX_SLIDES = 100;
export const PRESENTATION_BACKGROUND = "#ffffff";
export const PRESENTATION_GRADIENT_ANGLE = 135;
export const PRESENTATION_GRADIENT_END_COLOR = "#e0e7ff";

type SlideSize = Pick<PresentationSlide, "width" | "height">;

/** Reading a legacy deck must not move any of its content. */
export function presentationSize(slide?: SlideSize) {
  return {
    width: slide?.width ?? PRESENTATION_WIDTH,
    height: slide?.height ?? PRESENTATION_HEIGHT,
  };
}

export function presentationSlideDefaults(previous?: PresentationSlide) {
  return {
    ...(previous ? presentationSize(previous) : DEFAULT_PRESENTATION_SIZE),
    ...(previous?.lockAspectRatio !== undefined && { lockAspectRatio: previous.lockAspectRatio }),
  };
}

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
  columns: 8,
  marginX: 80,
  marginY: 60,
  gutter: 20,
  rowStep: 78,
  visible: false,
  snap: false,
};

// A workspace grid can be wider than a resized slide. Compress its spacing
// locally so restoring the original size also restores the configured grid.
function gridMetrics(grid: PresentationGrid, size?: SlideSize) {
  const { width, height } = presentationSize(size);
  const gaps = grid.columns - 1;
  const minColumns = Math.min(width, grid.columns * PRESENTATION_GRID_LIMITS.columnWidth);
  const marginX = Math.min(grid.marginX, (width - Math.max(80, minColumns)) / 2);
  const marginY = Math.min(grid.marginY, (height - 80) / 2);
  const gutter = gaps ? Math.min(grid.gutter, (width - 2 * marginX - minColumns) / gaps) : 0;
  const column = (width - 2 * marginX - gaps * gutter) / grid.columns;
  return { width, height, marginX, marginY, gutter, column };
}

export function presentationColumnWidth(grid: PresentationGrid, size?: SlideSize): number {
  return gridMetrics(grid, size).column;
}

export function presentationGridLines(grid: PresentationGrid, size?: SlideSize) {
  const { width, height, marginX, marginY, gutter, column } = gridMetrics(grid, size);
  const frame = {
    x: marginX,
    y: marginY,
    right: width - marginX,
    bottom: height - marginY,
  };
  const columns = Array.from({ length: grid.columns }, (_, index) => {
    const start = marginX + index * (column + gutter);
    const end = index === grid.columns - 1 ? frame.right : start + column;
    return { start, end };
  });
  const x = columns.flatMap(({ start, end }, index) =>
    index > 0 && gutter === 0 ? [end] : [start, end],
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
  size?: SlideSize,
) {
  const { frame } = presentationGridLines(grid, size);
  return Math.min(
    1,
    (frame.right - frame.x) / (box.right - box.x),
    (frame.bottom - frame.y) / (box.bottom - box.y),
  );
}

export function presentationInsertionOffset(
  box: VisualBounds,
  grid: PresentationGrid,
  snapToGrid = grid.visible,
  size?: SlideSize,
) {
  const { frame, x, y } = presentationGridLines(grid, size);
  const shift = (axis: Axis, lines: number[], start: number, end: number) => {
    const limits = { start, end: Math.max(start, end) };
    const snap =
      snapToGrid && nearestPresentationGuide(box, axis, lines, Infinity, limits);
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
        ...DEFAULT_PRESENTATION_SIZE,
        background: PRESENTATION_BACKGROUND,
        grid: { ...grid },
      },
    ],
    nodes: [],
    edges: [],
  };
}
