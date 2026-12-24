import {
  CheckCircle,
  CircleNotch,
  Clock,
  FileText,
  Notebook,
  TerminalWindow,
  Robot,
  SquaresFour,
  Presentation,
  Lifebuoy,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import {
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type DragEventHandler,
  type MouseEventHandler,
} from "react";
import { useCanvasWorkspace, type CanvasTabSaveState } from "../canvas-workspace";
import type { AgentEntityWork } from "../../shared/agent-work";
import { AgentEmblem, AgentWorkIndicator, workStyle, workTitle } from "../agents/AgentWorkIndicator";
import { useAgentWorkLocks } from "../agents/useAgentWork";
import { boardWork } from "../board/agent-work";
import type { NotebookTabStatus } from "../jupyter/useJupyterNotebook";
import { IconButton } from "./UI";

const notebookIndicators = {
  preparing: { icon: CircleNotch, label: "Подготовка запуска" },
  running: { icon: CircleNotch, label: "Выполняются ячейки" },
  queued: { icon: Clock, label: "Запуск в очереди" },
  success: { icon: CheckCircle, label: "Выполнение завершено" },
  error: { icon: WarningCircle, label: "Ошибка выполнения" },
  agent: { icon: Robot, label: "Агент работает с ноутбуком" },
};

export function WorkspaceFileTab({
  path,
  name,
  active,
  notebook,
  notebookStatus,
  terminal,
  chat,
  chatId,
  chatStatus,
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
  notebookStatus?: NotebookTabStatus;
  terminal?: boolean;
  chat?: boolean;
  chatId?: string;
  chatStatus?: "running" | "waiting";
  canvasKind?: "board" | "presentation";
  dirty: boolean;
  busy?: boolean;
  canvasSaveState?: CanvasTabSaveState;
  onSaveCanvas?: () => void;
  work?: AgentEntityWork;
  onSelect: () => void;
  onClose: MouseEventHandler<HTMLButtonElement>;
  onDragStart: DragEventHandler<HTMLButtonElement>;
}) {
  const documentObject = canvasKind === "presentation" ? "презентацию" : "доску";
  const status = notebook && !work ? notebookStatus : undefined;
  const indicator = status && notebookIndicators[status];
  const description = work ? workTitle(work) : indicator?.label;
  const documentGenitive = canvasKind === "presentation" ? "презентации" : "доски";
  const saveStatus = {
    dirty: {
      label: `Сохранить ${documentObject} «${name}»`,
      title: "Есть несохранённые изменения. Сохранить",
    },
    saving: {
      label: `Сохранение ${documentGenitive} «${name}»`,
      title: "Сохранение…",
    },
    conflict: {
      label: `Конфликт версий ${documentGenitive} «${name}»`,
      title: "Конфликт версий",
    },
    recovery: {
      label: `Локальный черновик ${documentGenitive} «${name}»`,
      title: "Документ удалён. Доступен локальный черновик",
    },
  };
  const Icon =
    canvasKind === "board"
      ? SquaresFour
      : canvasKind === "presentation"
        ? Presentation
        : notebook
          ? Notebook
          : terminal ? TerminalWindow : chat ? Robot : FileText;
  return (
    <div
      className={`query-tab${active ? " active" : ""}${work ? " agent-work-active" : ""}`}
      style={workStyle(work)}
      data-notebook-path={notebook ? path : undefined}
      data-notebook-status={status}
    >
      <button
        role="tab"
        aria-selected={active}
        aria-description={indicator?.label}
        title={description ? path + "\n" + description : path}
        draggable
        onDragStart={onDragStart}
        onClick={onSelect}
      >
        {chat && chatId ? (
          <AgentEmblem chatId={chatId} />
        ) : canvasKind && work ? (
          <AgentWorkIndicator
            work={work}
            compact
            label={
              canvasKind === "board"
                ? "Агент работает с доской"
                : "Агент работает с презентацией"
            }
          />
        ) : indicator ? (
          <indicator.icon
            className={status === "running" || status === "preparing" ? "notebook-tab-icon spin" : "notebook-tab-icon"}
            size={15}
            weight={status === "success" || status === "error" ? "fill" : "bold"}
            aria-hidden="true"
          />
        ) : (
          <Icon size={14} />
        )}
        <span>{name}</span>
        {chatStatus && (
          <i className={`agent-status-dot ${chatStatus}`} role="status"
            aria-label={chatStatus === "running" ? "Работает" : "Ждёт ответа"} />
        )}
        {work && !canvasKind && <AgentWorkIndicator work={work} compact />}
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
          aria-label={saveStatus[canvasSaveState].label}
          title={saveStatus[canvasSaveState].title}
          disabled={canvasSaveState !== "dirty" || work?.target.kind === "board" || work?.target.kind === "file"}
          onClick={onSaveCanvas}
        >
          {canvasSaveState === "recovery"
            ? <Lifebuoy size={13} aria-hidden />
            : <i className="unsaved-dot" />}
        </button>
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
}: Omit<ComponentProps<typeof WorkspaceFileTab>, "dirty" | "canvasSaveState" | "onSaveCanvas" | "onClose"> & {
  boardId: string;
  canvasKind: "board" | "presentation";
  onError: (message: string) => void;
  onClose: () => void;
}) {
  const registry = useCanvasWorkspace();
  const work = boardWork(useAgentWorkLocks(), boardId, true);
  const state = useSyncExternalStore(
    registry?.subscribe ?? noSubscribe,
    () => registry?.getCanvas(canvasKind, boardId)?.tabSaveState?.() ?? "clean",
    () => "clean" as const,
  );
  const [saving, setSaving] = useState(false);
  async function close(trigger: HTMLButtonElement) {
    if (saving || !registry) return;
    setSaving(true);
    try {
      if (await registry.flushDocument(canvasKind, boardId)) onClose();
      else registry.getCanvas(canvasKind, boardId)?.requestRecoveryClose?.(trigger);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }
  return (
    <WorkspaceFileTab
      {...props}
      work={props.work ?? work}
      canvasKind={canvasKind}
      dirty={state !== "clean"}
      canvasSaveState={state}
      onSaveCanvas={() => {
        void registry
          ?.getCanvas(canvasKind, boardId)
          ?.save?.()
          .catch((error) =>
            onError(error instanceof Error ? error.message : String(error)),
          );
      }}
      busy={saving}
      onClose={(event) => void close(event.currentTarget)}
    />
  );
}
