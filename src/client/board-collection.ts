import type { Board, BoardKind, BoardSummary } from "../shared/types";
import { boardKind } from "../shared/presentation";
import type { ProjectSync } from "./agents/ProjectSync";
import { api } from "./api";

type Read = {
  controller: AbortController;
  result: Promise<BoardSummary[]>;
  readers: number;
};
const batch = new Map<string, Read>();

export function boardSummary(board: Board): BoardSummary {
  const { id, name, revision, updatedAt, document } = board;
  return {
    id, name, revision, updatedAt, kind: boardKind(document),
    ...(document.isTemplate ? { isTemplate: true } : {}),
  };
}

async function fetchCollection(
  kind: BoardKind,
  signal: AbortSignal,
  sync: ProjectSync | null,
) {
  const updates = new Map<string, BoardSummary | null>();
  const unsubscribe = sync?.subscribe((event) => {
    if (event.type === "board.updated") {
      const board = event.data as Board;
      if (boardKind(board.document) === kind) {
        const { id, revision } = board;
        if (revision > (updates.get(id)?.revision ?? -1))
          updates.set(id, boardSummary(board));
      }
    } else if (event.type === "board.deleted") {
      updates.set(event.entityId || (event.data as { id: string }).id, null);
    }
  });
  try {
    const path =
      kind === "board" ? "/api/boards" : "/api/boards?kind=presentation";
    const items = (await api<BoardSummary[]>(path, { signal })).filter(
      (item) => (item.kind ?? "board") === kind,
    );
    if (!updates.size) return items;
    const byId = new Map(items.map((item) => [item.id, item]));
    for (const [id, updated] of updates) {
      if (!updated) byId.delete(id);
      else if (updated.revision > (byId.get(id)?.revision ?? -1))
        byId.set(id, updated);
    }
    return [...byId.values()].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
  } finally {
    unsubscribe?.();
  }
}

/** Mounts and reconnect listeners in the same dispatch share a read. A later
 * open or mutation starts its own snapshot even while the old request runs. */
export function readBoardCollection(
  workspaceId: string,
  kind: BoardKind,
  signal: AbortSignal,
  sync: ProjectSync | null,
) {
  if (signal.aborted) return Promise.reject<BoardSummary[]>(signal.reason);
  const key = JSON.stringify([workspaceId, kind]);
  let read = batch.get(key);
  if (!read || read.controller.signal.aborted) {
    const controller = new AbortController();
    read = {
      controller,
      result: fetchCollection(kind, controller.signal, sync),
      readers: 0,
    };
    batch.set(key, read);
    queueMicrotask(() => {
      if (batch.get(key) === read) batch.delete(key);
    });
  }
  const shared = read;
  shared.readers++;
  return new Promise<BoardSummary[]>((resolve, reject) => {
    const abort = () => {
      if (--shared.readers === 0) shared.controller.abort();
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    shared.result
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}
