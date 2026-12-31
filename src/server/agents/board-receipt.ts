import { z } from "zod";
import type { Board } from "../../shared/types.js";
import type { AgentWorkTarget } from "../../shared/agent-work.js";
import type { WorkspaceOperations } from "../workspace-operations.js";
import { problem } from "../project-store.js";

function selection() {
  return { node: new Set<string>(), edge: new Set<string>(), slide: new Set<string>() };
}

// Keep the exact revision and a usable receipt even if one of the selected
// objects is a large table. The budget includes escaping in the MCP envelope.
function receipt(board: Board, ids: ReturnType<typeof selection>, lockRevision?: number) {
  const { id, name, revision, document } = board;
  const header = lockRevision === undefined ? { id, name, revision } : { id, revision, lockRevision };
  const result = {
    ...header,
    items: {
      nodes: document.nodes.filter(item => ids.node.has(item.id)),
      edges: document.edges.filter(item => ids.edge.has(item.id)),
      slides: document.slides?.filter(item => ids.slide.has(item.id)) ?? [],
    },
  };
  const json = JSON.stringify(result);
  if (json.length > 8192 || Buffer.byteLength(JSON.stringify(json)) + 160 > 8192)
    return { ...header, itemsOmitted: true, readWith: "read_board_items" };
  return result;
}

export function claimBoardItems(ops: WorkspaceOperations, entities: AgentWorkTarget[]) {
  const ids = selection();
  let boardId: string | undefined;
  for (const entity of entities) {
    if (!("boardId" in entity) || (boardId && entity.boardId !== boardId))
      throw problem(400, "Для response=items укажите объекты одной доски.");
    boardId = entity.boardId;
    if (entity.kind === "board-node") ids.node.add(entity.id);
    if (entity.kind === "board-edge") ids.edge.add(entity.id);
    if (entity.kind === "board-slide") ids.slide.add(entity.id);
  }
  if (!boardId) throw problem(400, "Укажите объекты доски.");
  return ops.store.atomic(() => {
    // Refresh external edits before expanding reservations to incident edges.
    const board = ops.board(boardId);
    const snapshot = ops.store.work.begin(entities);
    // Implicit reservations (e.g. incident edges) aren't part of the requested data.
    return receipt(board, ids, snapshot.revision);
  });
}

export function patchBoardItems(ops: WorkspaceOperations, id: string, args: Record<string, unknown>) {
  const operations = z.array(z.record(z.string(), z.unknown())).max(200).parse(args.operations);
  const board = ops.patchBoard(id, args);
  // Use the committed result, including for retries after a newer revision.
  const ids = selection();
  for (const op of operations) {
    for (const kind of ["node", "edge", "slide"] as const) {
      if (op.type === "update_" + kind) ids[kind].add(op.id as string);
      if (op.type === "add_" + kind) ids[kind].add((op[kind] as { id: string }).id);
    }
    if (op.type === "reorder_slides")
      for (const key of op.slideIds as string[]) ids.slide.add(key);
  }
  return receipt(board, ids);
}
