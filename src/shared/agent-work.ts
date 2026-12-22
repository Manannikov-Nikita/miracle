import { notebookCellLockId } from "./notebook-cells.js";

export interface NotebookCellTarget {
  kind: "notebook-cell";
  connectionId: string;
  path: string;
  id: string;
}

export type AgentWorkTarget =
  | NotebookCellTarget
  | { kind: "notebook"; connectionId: string; id: string }
  | { kind: "editor" | "query" | "file" | "board"; id: string }
  | {
      kind: "board-node" | "board-edge" | "board-slide";
      boardId: string;
      id: string;
    };

export interface AgentWorkWorker {
  id: string;
  name: string;
  color: number;
}

const workerColors = [
  "#a855f7",
  "#0891b2",
  "#d97706",
  "#db2777",
  "#16a34a",
  "#3b82f6",
  "#e04d23",
  "#818cf8",
  "#22998b",
  "#ba8e14",
  "#9f4e8c",
  "#567b2e",
  "#d34b5d",
  "#5464b7",
  "#9e673f",
  "#2783c4",
] as const;

export function agentWorkColor(index: number): string | undefined {
  return Number.isInteger(index) && index >= 0
    ? workerColors[index]
    : undefined;
}

// Derive the same pair on every surface, including other browser windows.
// Use separate bits for the glyph and color so all pairings are possible.
function chatStyleId(chatId: string): number {
  let value = 2166136261;
  for (let i = 0; i < chatId.length; i++)
    value = Math.imul(value ^ chatId.charCodeAt(i), 16777619);
  return value >>> 0;
}

export function chatWorkColor(chatId: string): string {
  return workerColors[chatStyleId(chatId) % workerColors.length]!;
}

export function chatWorkIcon(chatId: string): number {
  return (chatStyleId(chatId) >>> 8) % 6;
}

export interface AgentEntityWork {
  target: AgentWorkTarget;
  turnId: string;
  chatId: string;
  chatTitle?: string;
  startedAt: string;
  worker?: AgentWorkWorker;
}

export interface AgentWorkSnapshot {
  revision: number;
  locks: AgentEntityWork[];
}

export function agentWorkKey(target: AgentWorkTarget): string {
  if (target.kind === "notebook-cell") {
    // Legacy references expire on edits, but the same held position stays
    // reserved until released, including across saves made by its own actor.
    return JSON.stringify([target.kind, target.connectionId, target.path, notebookCellLockId(target.id)]);
  }
  return JSON.stringify([
    target.kind,
    target.kind === "notebook"
      ? target.connectionId
      : "boardId" in target
        ? target.boardId
        : "",
    target.id,
  ]);
}
