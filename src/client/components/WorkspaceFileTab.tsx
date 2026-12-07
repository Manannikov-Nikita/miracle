import {
  Columns,
  FileText,
  Notebook,
  SquaresFour,
  Presentation,
  X,
} from "@phosphor-icons/react";
import { useState, type ComponentProps, type DragEventHandler } from "react";
import { useCanvasWorkspace } from "../canvas-workspace";
import type { AgentEntityWork } from "../../shared/agent-work";
import { AgentWorkIndicator } from "../agents/AgentWorkIndicator";
import { IconButton } from "./UI";

export function WorkspaceFileTab({
  path,
  name,
  active,
  notebook,
  canvasKind,
  dirty,
  busy,
  work,
  onSelect,
  onClose,
  onMove,
  onDragStart,
}: {
  path: string;
  name: string;
  active: boolean;
  notebook?: boolean;
  canvasKind?: "board" | "presentation";
  dirty: boolean;
  busy?: boolean;
  work?: AgentEntityWork;
  onSelect: () => void;
  onClose: () => void;
  onMove: () => void;
  onDragStart: DragEventHandler<HTMLButtonElement>;
}) {
  const Icon =
    canvasKind === "board"
      ? SquaresFour
      : canvasKind === "presentation"
        ? Presentation
        : notebook
          ? Notebook
          : FileText;
  return (
    <div className={`query-tab ${active ? "active" : ""}`}>
      <button
        role="tab"
        aria-selected={active}
        title={path}
        draggable
        onDragStart={onDragStart}
        onClick={onSelect}
      >
        <Icon size={14} />
        <span>{name}</span>
        {work && <AgentWorkIndicator work={work} compact />}
        {dirty && (
          <i
            className="unsaved-dot"
            aria-label="Есть несохранённые изменения"
          />
        )}
      </button>
      <IconButton
        label={`Открыть в соседней колонке: ${name}`}
        onClick={onMove}
      >
        <Columns size={13} />
      </IconButton>
      <IconButton
        label={`Закрыть вкладку ${name}`}
        disabled={busy}
        onClick={onClose}
      >
        <X size={12} />
      </IconButton>
    </div>
  );
}

export function WorkspaceCanvasTab({
  boardId,
  canvasKind,
  onClose,
  onError,
  ...props
}: ComponentProps<typeof WorkspaceFileTab> & {
  boardId: string;
  canvasKind: "board" | "presentation";
  onError: (message: string) => void;
}) {
  const registry = useCanvasWorkspace();
  const [saving, setSaving] = useState(false);
  async function close() {
    if (saving || !registry) return;
    setSaving(true);
    try {
      await registry.flushDocument(canvasKind, boardId);
      onClose();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }
  return (
    <WorkspaceFileTab
      {...props}
      canvasKind={canvasKind}
      busy={saving}
      onClose={() => void close()}
    />
  );
}
