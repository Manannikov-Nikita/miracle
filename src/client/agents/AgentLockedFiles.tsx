import { CaretRight, LockSimple, PencilSimple } from "@phosphor-icons/react";
import { useMemo } from "react";
import type { CanvasTab } from "../canvas-tabs";
import { useAgentWorkLocks } from "./useAgentWork";
import { AgentEmblem } from "./AgentWorkIndicator";

const boardParts = {
  "board-node": "блоки",
  "board-edge": "связи",
  "board-slide": "слайды",
};

/** Group only for display. A child lock must never turn the document read-only. */
export function AgentLockedFiles({ chatId, canvasTabs }: {
  chatId: string;
  canvasTabs?: readonly Pick<CanvasTab, "id" | "name">[];
}) {
  const locks = useAgentWorkLocks();
  const documents = useMemo(() => {
    const files = new Set<string>();
    const notebooks = new Set<string>();
    const wholeBoards = new Set<string>();
    const boards = new Map<string, Set<keyof typeof boardParts>>();
    for (const { chatId: owner, target } of locks) {
      if (owner !== chatId) continue;
      if (target.kind === "file" || target.kind === "notebook") files.add(target.id);
      else if (target.kind === "notebook-cell") notebooks.add(target.path);
      else if (target.kind === "board") wholeBoards.add(target.id);
      else if ("boardId" in target) {
        const parts = boards.get(target.boardId) ?? new Set<keyof typeof boardParts>();
        parts.add(target.kind);
        boards.set(target.boardId, parts);
      }
    }
    // A whole-board lock already has a file alias, even when a helper holds a block.
    for (const id of wholeBoards) boards.delete(id);
    const rows = [...files].map(path => ({ key: "file:" + path, name: path.split("/").pop(), label: path }));
    for (const path of notebooks) {
      if (!files.has(path)) rows.push({ key: "notebook:" + path, name: path.split("/").pop(), label: path + " · ячейки" });
    }
    for (const [id, parts] of boards) {
      const kind = parts.has("board-slide") ? "Презентация" : "Доска";
      const name = canvasTabs?.find(tab => tab.id === id)?.name.trim() ||
        (boards.size + wholeBoards.size > 1 ? kind + " " + id.slice(0, 8) : kind);
      rows.push({ key: "board:" + id, name, label: name + " · " + [...parts].map(part => boardParts[part]).join(", ") });
    }
    return { rows, partial: rows.length > files.size };
  }, [locks, chatId, canvasTabs]);
  const { rows, partial } = documents;
  if (!rows.length) return null;
  const Icon = partial ? PencilSimple : LockSimple;
  return (
    <details className="agent-locked-files">
      <summary title={rows.map(row => row.label).join("\n")}>
        <AgentEmblem chatId={chatId} />
        <Icon size={13} aria-hidden="true" />
        <span>Редактирует</span>
        <strong>{rows[0].name}</strong>
        {rows.length > 1 && <span>+{rows.length - 1}</span>}
        <CaretRight size={12} aria-hidden="true" />
      </summary>
      <ul>{rows.map(row => <li key={row.key}>{row.label}</li>)}</ul>
    </details>
  );
}
