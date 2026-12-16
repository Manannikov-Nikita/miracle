import { z } from "zod";
import type { StoredNotebookOutput } from "../shared/notebook-output.js";
import { BOARD_CARD_SUBTITLE_LIMIT } from "../shared/board-card-heading.js";
import {
  normalizeOutputs,
  notebookImageInput,
  notebookSnapshotNodes,
  staticNotebookOutput,
  validateNotebookImages,
} from "../shared/notebook-snapshot.js";
import { problem, type ProjectStore } from "./project-store.js";
import type { WorkspaceOperations } from "./workspace-operations.js";
import { storeBoardImage } from "./board-image-routes.js";

const pin = z.object({
  boardId: z.uuid(),
  mutationId: z.uuid(),
  baseRevision: z.int().nonnegative(),
  cellIndex: z.int().nonnegative(),
  includeSource: z.boolean().optional(),
  x: z.number().finite(),
  y: z.number().finite(),
});
const savedCell = z.object({
  path: z.string().min(1),
  name: z.string().min(1),
  last_modified: z.string().min(1),
  cellIndex: z.int().nonnegative(),
  outputs: z.array(z.unknown()),
});

export function pinNotebookOutput(
  store: ProjectStore,
  ops: WorkspaceOperations,
  model: unknown,
  input: unknown,
): { boardId: string; nodeId: string; nodeIds?: string[]; revision: number } {
  const args = pin.parse(input);
  const cell = savedCell.parse(model);
  if (cell.cellIndex !== args.cellIndex)
    throw problem(409, "Выбранная ячейка изменилась. Откройте ноутбук заново.");
  // once owns the transaction: invalid data, locks or a conflict roll back
  // image blobs as well as the board mutation. Replays return the original id.
  return store.once(
    `notebook-pin:${args.boardId}`,
    args.mutationId,
    { args, cell },
    () => {
      const board = ops.board(args.boardId);
      if (board.document.kind === "presentation")
        throw problem(400, "Выберите доску для вывода ноутбука.");
      if (board.revision !== args.baseRevision)
        throw problem(
          409,
          "Доска изменилась. Прочитайте её заново.",
          "REVISION_CONFLICT",
        );
      const items = normalizeOutputs(cell.outputs);
      if (!items.length)
        throw problem(400, "В ячейке нет сохранённого вывода.");
      try {
        validateNotebookImages(items);
      } catch (error) {
        throw problem(413, (error as Error).message);
      }
      const outputs: StoredNotebookOutput[] = items.map((item, index) =>
        item.type === "inline-image"
          ? {
              type: "image",
              image: storeBoardImage(store, notebookImageInput(item, index)),
            }
          : staticNotebookOutput(item),
      );
      let nodes;
      const source = `${cell.name} · ячейка ${args.cellIndex + 1}`;
      try {
        nodes = notebookSnapshotNodes(args.mutationId, source, outputs, {
          x: args.x,
          y: args.y,
        });
      } catch (error) {
        throw problem(422, (error as Error).message);
      }
      if (args.includeSource) {
        for (const { data } of nodes) {
          if (data.kind === "table")
            data.subtitle = [data.subtitle, source]
              .filter(Boolean)
              .join(" · ")
              .slice(0, BOARD_CARD_SUBTITLE_LIMIT);
        }
      }
      const updated = ops.patchBoard(board.id, {
        baseRevision: args.baseRevision,
        mutationId: args.mutationId,
        operations: nodes.map((node) => ({ type: "add_node", node })),
      });
      return {
        boardId: board.id,
        nodeId: nodes[0].id,
        ...(nodes.length > 1 && { nodeIds: nodes.map((n) => n.id) }),
        revision: updated.revision,
      };
    },
  );
}
