import { isBoardTableCard } from "../../shared/board-card-heading";
import type { BoardDocument } from "../../shared/types";
import {
  checkSlideCapacity,
  copyPresentationSlide,
  validateCanvasInsertion,
} from "./presentation-model";

/** Ranges refer to the displayed order after filtering, sorting and reshaping.
 * Keep the original table data intact, including formulas and snapshot edits. */
export function splitSlideTable(
  document: BoardDocument,
  nodeId: string,
  pages: Array<{ offset: number; limit: number }>,
): BoardDocument {
  const node = document.nodes.find((item) => item.id === nodeId);
  const slides = document.slides ?? [];
  const slide = slides.find((item) => item.id === node?.slideId);
  if (!node || !slide || !isBoardTableCard(node.data))
    throw new Error("На слайде нет выбранной таблицы.");
  if (pages.length < 2)
    throw new Error("Для разбивки нужны как минимум две части таблицы.");
  checkSlideCapacity(document, pages.length - 1);

  const { offset = 0, limit } = node.data.slideTable ?? {};
  let cursor = offset;
  for (const page of pages) {
    if (
      page?.offset !== cursor ||
      !Number.isSafeInteger(page.limit) ||
      page.limit < 1 ||
      !Number.isSafeInteger(cursor + page.limit) ||
      (limit !== undefined && cursor + page.limit > offset + limit)
    )
      throw new Error("Проверьте диапазоны строк для разбивки таблицы.");
    cursor += page.limit;
  }

  const next = {
    ...document,
    slides: [...slides],
    edges: [...document.edges],
    nodes: document.nodes.map((item) =>
      item === node
        ? {
            ...node,
            data: {
              ...node.data,
              slideTable: {
                ...node.data.slideTable,
                offset,
                limit: pages[0].limit,
              },
            },
          }
        : item,
    ),
  };
  const index = slides.indexOf(slide);
  let checkpoint = 2;
  for (let i = 1; i < pages.length; i++) {
    const copy = copyPresentationSlide(
      document,
      slide,
      ` · ${i + 1}/${pages.length}`,
    );
    const target = copy.nodes.find((item) => item.id === copy.ids.get(nodeId))!;
    // Future rows should still reach the last page up to the original limit.
    const start = pages[i].offset;
    target.data.slideTable = { ...target.data.slideTable, offset: start };
    if (i < pages.length - 1) target.data.slideTable.limit = pages[i].limit;
    else if (limit !== undefined)
      target.data.slideTable.limit = offset + limit - start;
    next.slides.splice(index + i, 0, copy.slide);
    next.nodes.push(...copy.nodes);
    next.edges.push(...copy.edges);
    // Check growth before a large source can be copied dozens of times.
    // Doubling the interval keeps validation linear in the final deck size.
    if (i + 1 === checkpoint || i + 1 === pages.length) {
      validateCanvasInsertion(next);
      checkpoint *= 2;
    }
  }
  return next;
}
