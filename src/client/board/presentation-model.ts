import { copyFrameNode } from "../../shared/board-frames";
import type { CoordinateExtent, Viewport } from "@xyflow/react";
import { copyGroupEdge } from "./board-groups";
import type { BoardDocument, PresentationSlide } from "../../shared/types";
import {
  DEFAULT_PRESENTATION_GRID,
  PRESENTATION_BACKGROUND,
  PRESENTATION_MAX_SLIDES,
  presentationSize,
  presentationSlideDefaults,
} from "../../shared/presentation";
import { boardDocumentSchema } from "../../shared/board-schema";
import { BOARD_EDGE_LIMIT, BOARD_NODE_LIMIT } from "../../shared/board-limits";
import { CUSTOM_CHART_LIMITS } from "../../shared/custom-charts";

export function presentationSlideContent(
  document: BoardDocument,
  slideId: string,
) {
  return {
    nodes: document.nodes.filter((node) => node.slideId === slideId),
    edges: document.edges.filter((edge) => edge.slideId === slideId),
  };
}

export function validateCanvasCapacity(document: BoardDocument, additionalNodes = 0) {
  if (document.nodes.length + additionalNodes > BOARD_NODE_LIMIT)
    throw new Error(`В документе может быть не больше ${BOARD_NODE_LIMIT} блоков.`);
  if (document.edges.length > BOARD_EDGE_LIMIT)
    throw new Error(`В документе может быть не больше ${BOARD_EDGE_LIMIT} связей.`);
}

export function validateCanvasInsertion(document: BoardDocument) {
  validateCanvasCapacity(document);
  if (!boardDocumentSchema.safeParse(document).success)
    throw new Error("Не удалось разместить блоки в этой области.");
  const bytes = new TextEncoder().encode(JSON.stringify(document)).byteLength;
  if (
    bytes > 2 * 1024 * 1024 - 1024 ||
    (document.nodes.some((node) => node.data.customChart) &&
      bytes > CUSTOM_CHART_LIMITS.boardBytes)
  )
    throw new Error(
      "В документе слишком много данных для вставки этих блоков.",
    );
}

export function checkSlideCapacity(document: BoardDocument, additional = 1) {
  if ((document.slides?.length ?? 0) + additional > PRESENTATION_MAX_SLIDES)
    throw new Error(
      `В презентации может быть не больше ${PRESENTATION_MAX_SLIDES} слайдов.`,
    );
}

export function addPresentationSlide(
  document: BoardDocument,
  grid = DEFAULT_PRESENTATION_GRID,
  afterId?: string,
) {
  checkSlideCapacity(document);
  const slides = document.slides ?? [];
  const index = afterId ? slides.findIndex(item => item.id === afterId) : slides.length - 1;
  if (afterId && index < 0) throw new Error("Слайд удалён.");
  const titles = new Set(slides.map((slide) => slide.title));
  let number = slides.length + 1;
  while (titles.has(`Слайд ${number}`)) number++;
  const slide: PresentationSlide = {
    id: crypto.randomUUID(),
    title: `Слайд ${number}`,
    ...presentationSlideDefaults(slides[index]),
    background: PRESENTATION_BACKGROUND,
    grid: { ...grid },
  };
  const next = { ...document, slides: [...slides.slice(0, index + 1), slide, ...slides.slice(index + 1)] };
  return { slide, document: next };
}

/** Clone just the slide and its contents. Callers validate the assembled deck
 * once all pages and any page-specific changes have been applied. */
export function copyPresentationSlide(
  document: BoardDocument,
  source: PresentationSlide,
  suffix: string,
) {
  const title = suffix
    ? source.title.slice(0, 200 - suffix.length).replace(/[\uD800-\uDBFF]$/, "")
    : source.title;
  const slide: PresentationSlide = {
    ...structuredClone(source),
    id: crypto.randomUUID(),
    title: title + suffix,
  };
  const content = presentationSlideContent(document, source.id);
  const ids = new Map(
    content.nodes.map((node) => [node.id, crypto.randomUUID()]),
  );
  const groupIds = new Map<string, string>();
  // A group of free arrows can have no node to allocate its new group ID.
  for (const { groupId } of content.edges)
    if (groupId && !groupIds.has(groupId))
      groupIds.set(groupId, crypto.randomUUID());
  return {
    slide,
    ids,
    nodes: content.nodes.map((node) => ({
      ...copyFrameNode(node, ids, groupIds),
      slideId: slide.id,
    })),
    edges: content.edges.map((edge) => ({
      ...copyGroupEdge(edge, ids, groupIds),
      slideId: slide.id,
    })),
  };
}

function insertSlideCopy(
  document: BoardDocument,
  afterId: string,
  source: BoardDocument,
  slideId: string,
  suffix: string,
) {
  const slides = document.slides ?? [];
  const index = slides.findIndex((slide) => slide.id === afterId);
  if (index < 0) throw new Error("Слайд удалён.");
  const original = source.slides?.find((slide) => slide.id === slideId);
  if (!original) throw new Error("Слайд шаблона больше недоступен.");
  checkSlideCapacity(document);
  const { slide, nodes, edges } = copyPresentationSlide(source, original, suffix);
  const next: BoardDocument = {
    ...document,
    slides: [...slides.slice(0, index + 1), slide, ...slides.slice(index + 1)],
    nodes: [...document.nodes, ...nodes],
    edges: [...document.edges, ...edges],
  };
  validateCanvasInsertion(next);
  return { slide, document: next };
}

export function duplicatePresentationSlide(
  document: BoardDocument,
  slideId: string,
) {
  return insertSlideCopy(document, slideId, document, slideId, " — копия");
}

export function insertTemplateSlide(
  document: BoardDocument,
  afterId: string,
  template: BoardDocument,
  slideId: string,
): { document: BoardDocument; slide: PresentationSlide } {
  if (template.kind !== "presentation" || !template.isTemplate)
    throw new Error("Шаблон презентации больше недоступен.");
  return insertSlideCopy(document, afterId, template, slideId, "");
}

export function removePresentationSlide(
  document: BoardDocument,
  slideId: string,
): BoardDocument {
  const slides = (document.slides ?? []).filter(
    (slide) => slide.id !== slideId,
  );
  if (!slides.length)
    throw new Error("В презентации должен остаться хотя бы один слайд.");
  return {
    ...document,
    slides,
    nodes: document.nodes.filter((node) => node.slideId !== slideId),
    edges: document.edges.filter((edge) => edge.slideId !== slideId),
  };
}

export const slideSideGutter = 24;
const slideToolbarGutter = 78;
// React Flow constrains wheel, drag and pinch gestures in slide coordinates.
type SlideSize = Pick<PresentationSlide, "width" | "height">;
export function presentationPanExtent(slide?: SlideSize): CoordinateExtent {
  const { width, height } = presentationSize(slide);
  return [
    [-slideSideGutter, -slideToolbarGutter],
    [width + slideSideGutter, height + slideToolbarGutter],
  ];
}
export const slidePanExtent = presentationPanExtent();

// Programmatic viewport restoration and container resizes bypass translateExtent.
export function constrainSlideViewport(view: Viewport, width: number, height: number, slide?: SlideSize): Viewport {
  const extent = presentationPanExtent(slide);
  function constrainAxis(axis: 0 | 1, position: number, size: number) {
    const min = size - extent[1][axis] * view.zoom;
    const max = -extent[0][axis] * view.zoom;
    return min > max ? (min + max) / 2 : Math.max(min, Math.min(max, position));
  }
  return {
    x: constrainAxis(0, view.x, width),
    y: constrainAxis(1, view.y, height),
    zoom: view.zoom,
  };
}

export function fitPresentationSlide(width: number, height: number, gutter = slideSideGutter, slide?: SlideSize) {
  const size = presentationSize(slide);
  const verticalGutter = gutter ? Math.min(slideToolbarGutter, height / 4) : 0;
  const zoom = Math.max(
    0.01,
    Math.min(
      (width - gutter * 2) / size.width,
      (height - verticalGutter * 2) / size.height,
      // Above 100% the pan margins scale too. Keep a fitted slide stationary.
      width / (size.width + gutter * 2),
      height / (size.height + verticalGutter * 2),
    ),
  );
  return {
    x: (width - size.width * zoom) / 2,
    y: (height - size.height * zoom) / 2,
    zoom,
  };
}
