import { isBoardChartCard } from "../../shared/board-card-heading";
import { boardKind } from "../../shared/presentation";
import type { Board, BoardDocument, BoardKind } from "../../shared/types";
import { emptyDocument } from "./model";
import { api } from "../api";

export async function createCanvasDocument(
  kind: BoardKind,
  name: string,
  document: BoardDocument | undefined = kind === "board" ? emptyDocument() : undefined,
  mutationId?: string,
): Promise<Board> {
  const created = await api<Board>("/api/boards", {
    method: "POST",
    body: JSON.stringify({
      name,
      document: document && {
        ...document,
        // UI-created charts already have a frame. Preserve the displayed
        // dimensions of legacy charts when saving a draft or pasting as a new board.
        nodes: document.nodes.map((node) =>
          isBoardChartCard(node.data)
            ? {
                ...node,
                width: node.width ?? 480,
                height: node.height ?? 300,
              }
            : node,
        ),
      },
      ...(kind === "presentation" ? { kind } : {}),
      mutationId,
    }),
  });
  if (!created?.id || boardKind(created.document) !== kind)
    throw new Error("Сервер вернул другой документ.");
  return created;
}
