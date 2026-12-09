import {
  FileText,
  Notebook,
  SquaresFour,
  Presentation,
  X,
} from "@phosphor-icons/react";
import { useState, useSyncExternalStore, type ComponentProps, type DragEventHandler } from "react";
import { useCanvasWorkspace, type CanvasTabSaveState } from "../canvas-workspace";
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
  canvasSaveState,
  onSaveCanvas,
  onSelect,
  onClose,
  onDragStart,
}: {
  path: string;
  name: string;
  active: boolean;
  notebook?: boolean;
  canvasKind?: "board" | "presentation";
  dirty: boolean;
  busy?: boolean;
  canvasSaveState?: CanvasTabSaveState;
  onSaveCanvas?: () => void;
  work?: AgentEntityWork;
  onSelect: () => void;
  onClose: () => void;
  onDragStart: DragEventHandler<HTMLButtonElement>;
}) {
  const documentObject = canvasKind === "presentation" ? "презентацию" : "доску";
  const documentGenitive = canvasKind === "presentation" ? "презентации" : "доски";
  const Icon =
    canvasKind === "board"
      ? SquaresFour
      : canvasKind === "presentation"
        ? Presentation
        : notebook
          ? Notebook
          : FileText;
  return (
    <div className={`query-tab ${active ? "active" : ""}`} data-notebook-path={notebook ? path : undefined}>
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
        {dirty && !canvasSaveState && (
          <i
            className="unsaved-dot"
            aria-label="Есть несохранённые изменения"
          />
        )}
      </button>
      {canvasSaveState && canvasSaveState !== "clean" && (
        <button
          type="button"
          className="board-tab-save"
          data-save-state={canvasSaveState}
          aria-label={canvasSaveState === "dirty" ? `Сохранить ${documentObject} «${name}»` :
            canvasSaveState === "saving" ? `Сохранение ${documentGenitive} «${name}»` : `Конфликт версий ${documentGenitive} «${name}»`}
          title={canvasSaveState === "dirty" ? "Есть несохранённые изменения. Сохранить" :
            canvasSaveState === "saving" ? "Сохранение…" : "Конфликт версий"}
          disabled={canvasSaveState !== "dirty"}
          onClick={onSaveCanvas}
        ><i className="unsaved-dot" /></button>
      )}
      <IconButton
        data-close-tab
        label={`Закрыть вкладку ${name}`}
        disabled={busy}
        onClick={onClose}
      >
        <X size={12} />
      </IconButton>
    </div>
  );
}

const noSubscribe = () => () => {};

export function WorkspaceCanvasTab({
  boardId,
  canvasKind,
  onClose,
  onError,
  ...props
}: Omit<ComponentProps<typeof WorkspaceFileTab>, "dirty" | "canvasSaveState" | "onSaveCanvas"> & {
  boardId: string;
  canvasKind: "board" | "presentation";
  onError: (message: string) => void;
}) {
  const registry = useCanvasWorkspace();
  const state = useSyncExternalStore(
    registry?.subscribe ?? noSubscribe,
    () => registry?.getCanvas(canvasKind, boardId)?.tabSaveState?.() ?? "clean",
    () => "clean" as const,
  );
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
      dirty={state !== "clean"}
      canvasSaveState={state}
      onSaveCanvas={() => {
        void registry?.getCanvas(canvasKind, boardId)?.save?.().catch(error =>
          onError(error instanceof Error ? error.message : String(error)),
        );
      }}
      busy={saving}
      onClose={() => void close()}
    />
  );
}
