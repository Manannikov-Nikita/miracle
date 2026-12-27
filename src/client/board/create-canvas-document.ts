import { isBoardChartCard } from "../../shared/board-card-heading";
import { boardKind } from "../../shared/presentation";
import { instantiatePresentationTemplate } from "../../shared/presentation-template";
import type { Board, BoardDocument, BoardKind } from "../../shared/types";
import { emptyDocument } from "./model";
import { api } from "../api";

export async function readPresentationTemplate(id: string, signal?: AbortSignal) {
  const board = await api<Board>(`/api/boards/${encodeURIComponent(id)}`, { signal });
  if (board.id !== id || !board.document.isTemplate || !board.document.slides?.length)
    throw new Error("Шаблон больше недоступен.");
  return board;
}

export interface CanvasCreation {
  name: string;
  mutationId: string;
  sourceId?: string;
  document?: BoardDocument;
}

// Keep both the mutation ID and the copied object IDs stable on a lost response.
export function prepareCanvasCreation(
  previous: CanvasCreation | null,
  name: string,
  source?: Board,
  asTemplate = false,
): CanvasCreation {
  if (previous?.name === name && previous.sourceId === source?.id &&
      !!previous.document?.isTemplate === asTemplate)
    return previous;
  const document = source && instantiatePresentationTemplate(source.document);
  if (asTemplate) {
    if (!document) throw new Error("Презентация больше недоступна.");
    document.isTemplate = true;
  }
  return { name, sourceId: source?.id, document, mutationId: crypto.randomUUID() };
}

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
  if (!created?.id || boardKind(created.document) !== kind ||
      created.document.isTemplate !== document?.isTemplate)
    throw new Error("Сервер вернул другой документ.");
  return created;
}
