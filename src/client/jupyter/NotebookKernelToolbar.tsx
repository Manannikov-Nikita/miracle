import { useRef, useState } from "react";
import {
  ArrowClockwise,
  CaretDown,
  Cpu,
  FastForward,
  FloppyDisk,
  Keyboard,
  PencilSimple,
  Play,
  Stop,
} from "@phosphor-icons/react";
import { IconButton, Modal, Spinner } from "../components/UI";
import type { NotebookWorkspace } from "./useJupyterNotebook";

// The landing page renders the same toolbar with an inert notebook.
export type KernelToolbarWorkspace = Pick<NotebookWorkspace,
  | "connection" | "document" | "kernelName" | "hasKernel" | "busy"
  | "runningCell" | "preparingCell" | "queuedCells" | "interrupting"
  | "agentRuns" | "agentWork" | "hasCellWork" | "getCellReference"
  | "canSave" | "dirty" | "saveStatus" | "autosaveInterval"
  | "errorKind" | "error" | "localHints" | "setLocalHints"
  | "chooseKernel" | "runCell" | "runAllCells" | "interrupt"
  | "restartKernel" | "shutdownKernel" | "save"
>;

export function confirmKernelRestart(workspace: KernelToolbarWorkspace) {
  const { busy, hasKernel } = workspace;
  if (!hasKernel || (busy && busy !== "execute" && busy !== "runAll")) return;
  if (window.confirm("Перезапустить ядро? Переменные текущего ядра будут потеряны."))
    void workspace.restartKernel();
}

export function NotebookKernelToolbar({
  workspace,
  onHelp,
  onRename,
}: {
  workspace: KernelToolbarWorkspace;
  onHelp: () => void;
  onRename?: (trigger: HTMLButtonElement) => void;
}) {
  const { connection, document, kernelName, busy, hasKernel, interrupting } =
    workspace;
  const [choosing, setChoosing] = useState(false);
  const [selection, setSelection] = useState(kernelName);
  const [localHints, chooseLocalHints] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const currentChoice = useRef<HTMLInputElement>(null);
  if (!connection || !document) return null;

  const current = connection.kernels.find((spec) => spec.name === kernelName);
  const label = current?.displayName || kernelName || "Нет ядер Python";
  const executing = busy === "execute" || busy === "runAll";
  const stopLabel = !executing ? "Остановить ядро"
    : workspace.runningCell !== null ? "Прервать выполнение"
    : workspace.preparingCell != null ? "Отменить запуск" : "Отменить очередь";
  const canRun =
    kernelName &&
    document.content.cells.some((cell) => cell.cell_type === "code");
  const selected = workspace.getCellReference();
  const canRunSelected = selected && kernelName && (!busy || executing) && !interrupting &&
    document.content.cells[selected.index]?.cell_type === "code" &&
    workspace.runningCell !== selected.index && workspace.preparingCell !== selected.index &&
    !workspace.queuedCells.includes(selected.index) &&
    !workspace.agentRuns?.some(run => run.cellId === selected.id);
  return (
    <>
      <header
        className="jupyter-kernel-bar"
        role="group"
        aria-label="Управление ноутбуком"
      >
        <button
          type="button"
          className="jupyter-kernel-trigger"
          ref={trigger}
          disabled={!!workspace.agentWork}
          aria-label="Выбрать ядро Python"
          aria-description={label}
          aria-haspopup="dialog"
          aria-expanded={choosing}
          data-tooltip={`Выбрать ядро Python · ${label}`}
          onClick={() => {
            setSelection(kernelName);
            chooseLocalHints(workspace.localHints ?? false);
            setChoosing(true);
          }}
        >
          <Cpu size={15} aria-hidden="true" />
          <span>{label}</span>
          <CaretDown size={10} aria-hidden="true" />
        </button>
        <IconButton
          label="Выполнить выбранную ячейку"
          data-shortcut="Ctrl+Enter"
          className="jupyter-run-cell"
          disabled={!canRunSelected}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (selected) void workspace.runCell(selected.index);
          }}
        >
          <Play size={15} weight="fill" />
        </IconButton>
        <IconButton
          label="Выполнить все ячейки"
          className="jupyter-run-all"
          disabled={!!busy || !canRun}
          onClick={() => void workspace.runAllCells()}
        >
          {busy === "runAll" ? (
            <Spinner />
          ) : (
            <FastForward size={15} weight="fill" />
          )}
        </IconButton>
        <IconButton
          label={stopLabel}
          data-shortcut={executing ? "I I" : undefined}
          disabled={executing ? interrupting : !!busy || !hasKernel}
          onClick={() => {
            if (executing) void workspace.interrupt();
            else if (
              window.confirm(
                "Остановить ядро? Переменные текущего ядра будут потеряны.",
              )
            )
              void workspace.shutdownKernel();
          }}
        >
          {interrupting || busy === "shutdown" ? (
            <Spinner />
          ) : (
            <Stop size={14} weight="fill" />
          )}
        </IconButton>
        <IconButton
          label="Перезапустить ядро"
          data-shortcut="0 0"
          disabled={!hasKernel || (!!busy && !executing)}
          onClick={() => confirmKernelRestart(workspace)}
        >
          {busy === "restart" ? <Spinner /> : <ArrowClockwise size={16} />}
        </IconButton>
        <div className="jupyter-notebook-actions">
          {onRename && (
            <IconButton
              label="Переименовать ноутбук"
              disabled={!!busy || !!workspace.agentWork || workspace.hasCellWork || document.writable === false}
              onClick={(event) => onRename(event.currentTarget)}
            >
              <PencilSimple size={16} />
            </IconButton>
          )}
          <IconButton
            label="Сохранить ноутбук"
            data-shortcut="Mod+S"
            data-tooltip={workspace.saveStatus === "error" && workspace.canSave
              ? "Повторить сохранение в Jupyter"
              : "Сохранить в Jupyter"}
            disabled={!workspace.canSave || !workspace.dirty}
            onClick={() => void workspace.save()}
          >
            {workspace.saveStatus === "saving" ? <Spinner /> : <FloppyDisk size={16} />}
          </IconButton>
          <NotebookSaveStatus workspace={workspace} />
          <IconButton label="Сочетания клавиш ноутбука" data-shortcut="H" onClick={onHelp}>
            <Keyboard size={16} />
          </IconButton>
        </div>
      </header>
      <Modal
        open={choosing}
        onOpenChange={setChoosing}
        title="Ядро Python"
        description={`${connection.transport === "direct" ? "Прямое подключение" : "Подключение по SSH"} · ${connection.host}`}
        onOpenAutoFocus={(event) => {
          if (currentChoice.current && !currentChoice.current.disabled) {
            event.preventDefault();
            currentChoice.current.focus();
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}
      >
        {connection.kernels.length ? (
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              if (await workspace.chooseKernel(selection)) {
                if (workspace.localHints !== localHints) workspace.setLocalHints?.(localHints);
                setChoosing(false);
              }
            }}
          >
            <div
              className="jupyter-kernel-list"
              role="radiogroup"
              aria-label="Доступные ядра Python"
            >
              {connection.kernels.map((spec) => (
                <label key={spec.name} className="jupyter-kernel-choice">
                  <input
                    ref={spec.name === kernelName ? currentChoice : undefined}
                    type="radio"
                    name="jupyter-kernel"
                    value={spec.name}
                    checked={spec.name === selection}
                    disabled={!!busy}
                    onChange={() => setSelection(spec.name)}
                  />
                  <span>
                    {spec.displayName}
                    {spec.name !== spec.displayName && (
                      <small>{spec.name}</small>
                    )}
                  </span>
                  {spec.name === kernelName && <small>Текущее</small>}
                </label>
              ))}
            </div>
            <label className="jupyter-kernel-choice">
              <input type="checkbox" checked={localHints}
                onChange={(event) => chooseLocalHints(event.target.checked)} />
              <span>Экономный запуск
                <small>До выполнения кода или явного вызова подсказок использовать только локальное автодополнение.</small>
              </span>
            </label>
            {workspace.errorKind === "kernel" && workspace.error && (
              <p className="jupyter-error" role="alert">
                {workspace.error}
              </p>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="button"
                onClick={() => setChoosing(false)}
              >
                Отмена
              </button>
              <button
                type="submit"
                className="button primary"
                disabled={!!busy || !!workspace.agentWork || !selection}
              >
                Выбрать
              </button>
            </div>
          </form>
        ) : (
          <p className="muted">
            Зарегистрируйте ipykernel из нужного Conda-окружения на удалённом
            сервере.
          </p>
        )}
      </Modal>
    </>
  );
}

export function NotebookSaveStatus({ workspace }: { workspace: KernelToolbarWorkspace }) {
  const { document, dirty, canSave, saveStatus } = workspace;
  if (!document) return null;
  const labels = {
    saved: "Сохранено в Jupyter",
    pending: "Ожидает сохранения",
    saving: "Сохраняется в Jupyter…",
    error: "Ошибка сохранения",
  };
  let label = labels[saveStatus];
  if (document.writable === false) {
    label = dirty ? "Только чтение · есть изменения" : "Только чтение";
  } else if (saveStatus === "pending" && !canSave) {
    label = "Сохранение приостановлено";
  } else if (saveStatus === "pending" && workspace.autosaveInterval === null) {
    label = "Есть несохранённые изменения. Автосохранение выключено.";
  }
  return <span className="sr-only" role="status">{label}</span>;
}
