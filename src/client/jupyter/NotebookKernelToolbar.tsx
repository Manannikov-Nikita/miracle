import { useRef, useState } from "react";
import {
  ArrowClockwise,
  CaretDown,
  Cpu,
  FastForward,
  FloppyDisk,
  Keyboard,
  PencilSimple,
  Stop,
} from "@phosphor-icons/react";
import { IconButton, Modal, Spinner } from "../components/UI";
import type { NotebookWorkspace } from "./useJupyterNotebook";

export function confirmKernelRestart(workspace: NotebookWorkspace) {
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
  workspace: NotebookWorkspace;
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
          title={label}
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
            title={workspace.saveStatus === "error" && workspace.canSave
              ? "Повторить сохранение в Jupyter (⌘S / Ctrl+S)"
              : "Сохранить в Jupyter (⌘S / Ctrl+S)"}
            disabled={!workspace.canSave || !workspace.dirty}
            onClick={() => void workspace.save()}
          >
            {workspace.saveStatus === "saving" ? <Spinner /> : <FloppyDisk size={16} />}
          </IconButton>
          <IconButton label="Сочетания клавиш ноутбука" onClick={onHelp}>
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

export function NotebookSaveStatus({ workspace }: { workspace: NotebookWorkspace }) {
  const { connection, document, dirty, canSave, saveStatus, saveError } = workspace;
  if (!connection || !document) return null;
  const labels = {
    saved: "Сохранено в Jupyter",
    pending: "Ожидает сохранения",
    saving: "Сохраняется в Jupyter…",
    error: "Ошибка сохранения",
  };
  let label = labels[saveStatus];
  const manual = workspace.autosaveInterval === null;
  let description = manual
    ? "Автосохранение выключено. Чтобы записать правки в Jupyter, нажмите ⌘S или Ctrl+S."
    : "Изменения ячеек автоматически сохраняются в этот файл на сервере Jupyter.";
  if (document.writable === false) {
    label = dirty ? "Только чтение · есть изменения" : "Только чтение";
    description = "Этот файл доступен только для чтения.";
  } else if (saveStatus === "pending" && !canSave) {
    label = "Сохранение приостановлено";
  } else if (saveStatus === "pending" && manual) {
    label = "Есть несохранённые изменения";
  }
  return (
    <footer className="editor-status jupyter-save-status">
      <span className="jupyter-save-path" title={connection.host + " · " + document.path}>
        {document.path}
      </span>
      <span
        role="status"
        data-error={saveStatus === "error" || undefined}
        title={saveError || description}
      >
        {label}
      </span>
    </footer>
  );
}
