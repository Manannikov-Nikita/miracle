import { z } from "zod";
import { instantiatePresentationTemplate } from "../../shared/presentation-template.js";
import { problem } from "../project-store.js";
import type { WorkspaceOperations } from "../workspace-operations.js";

const source = {
  sourceBoardId: z.uuid(),
  sourceRevision: z.int().nonnegative(),
  mutationId: z.uuid(),
};
const slideKey = z.string().min(1).max(200);
export const templateInput = z.discriminatedUnion("action", [
  z.strictObject({
    ...source,
    action: z.enum(["save", "create"]),
    name: z.string().trim().min(1).max(200),
  }),
  z.strictObject({
    ...source,
    action: z.literal("insert"),
    slideId: slideKey,
    id: z.uuid(),
    baseRevision: z.int().nonnegative(),
    afterSlideId: slideKey,
  }),
]);

/** Re-key the snapshot once, even if a client retries after a lost response. */
export function applyPresentationTemplate(ops: WorkspaceOperations, input: unknown) {
  const args = templateInput.parse(input);
  const { sourceBoardId, sourceRevision, mutationId } = args;
  return ops.store.once("board-template", mutationId, args, () => {
    const source = ops.board(sourceBoardId);
    if (source.revision !== sourceRevision)
      throw problem(409, "Прочитайте актуальную версию презентации.", "REVISION_CONFLICT");
    const doc = source.document;
    if (doc.kind !== "presentation" || !doc.slides?.length ||
        (args.action !== "save" && !doc.isTemplate))
      throw problem(400, "Проверьте вид исходной презентации или шаблона.", "INVALID_BOARD_KIND");

    const slideId = args.action === "insert" ? args.slideId : undefined;
    const slides = doc.slides.filter(slide => !slideId || slide.id === slideId);
    if (!slides.length) throw problem(404, "Слайд шаблона не найден.", "BOARD_SLIDE_NOT_FOUND");
    const nodes = doc.nodes.filter(node => !slideId || node.slideId === slideId);
    const edges = doc.edges.filter(edge => !slideId || edge.slideId === slideId);
    ops.store.work.check([
      { kind: "board", id: sourceBoardId },
      ...slides.map(({ id }) => ({ kind: "board-slide" as const, boardId: sourceBoardId, id })),
      ...nodes.map(({ id }) => ({ kind: "board-node" as const, boardId: sourceBoardId, id })),
      ...edges.map(({ id }) => ({ kind: "board-edge" as const, boardId: sourceBoardId, id })),
    ]);
    const copy = instantiatePresentationTemplate({ ...doc, slides, nodes, edges });
    if (args.action !== "insert") {
      if (args.action === "save") copy.isTemplate = true;
      const board = ops.createBoard({ kind: "presentation", name: args.name, document: copy });
      return { id: board.id, revision: board.revision, isTemplate: !!copy.isTemplate, slideCount: slides.length };
    }

    const target = ops.board(args.id);
    if (target.revision !== args.baseRevision)
      throw problem(409, "Прочитайте актуальную версию получателя.", "REVISION_CONFLICT");
    const deck = target.document;
    const index = deck.slides?.findIndex(slide => slide.id === args.afterSlideId) ?? -1;
    if (!deck.slides || index < 0)
      throw problem(404, "Слайд назначения не найден.", "BOARD_SLIDE_NOT_FOUND");
    const slide = copy.slides![0];
    const saved = ops.updateBoard(args.id, {
      baseRevision: args.baseRevision,
      document: {
        ...deck,
        slides: [...deck.slides.slice(0, index + 1), slide, ...deck.slides.slice(index + 1)],
        nodes: [...deck.nodes, ...copy.nodes],
        edges: [...deck.edges, ...copy.edges],
      },
    });
    return { id: saved.id, revision: saved.revision, slideId: slide.id };
  });
}
