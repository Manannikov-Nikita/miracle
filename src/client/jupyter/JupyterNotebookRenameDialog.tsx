import { useId, useRef, useState } from "react";
import { useAgentWork } from "../agents/useAgentWork";
import { workTitle } from "../agents/AgentWorkIndicator";
import { Modal, Spinner } from "../components/UI";

export function JupyterNotebookRenameDialog({
  connectionId,
  path,
  onRename,
  onClose,
  onRestoreFocus,
}: {
  connectionId?: string;
  path: string;
  onRename: (name: string) => Promise<void>;
  onClose: () => void;
  onRestoreFocus?: (path: string) => void;
}) {
  const work = useAgentWork(connectionId ? { kind: "notebook", connectionId, id: path } : undefined);
  const name = path.slice(path.lastIndexOf("/") + 1);
  const [value, setValue] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const sending = useRef(false);
  const focusPath = useRef(path);

  return (
    <Modal
      open
      title="Переименовать ноутбук"
      dismissible={!busy}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        input.current?.focus();
        input.current?.setSelectionRange(
          0,
          name.replace(/\.ipynb$/i, "").length,
        );
      }}
      onCloseAutoFocus={(event) => {
        if (onRestoreFocus) {
          event.preventDefault();
          onRestoreFocus(focusPath.current);
        }
      }}
    >
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (sending.current || work) return;
          const form = event.currentTarget;
          if (value === name) {
            onClose();
            return;
          }
          const stem = value.trim().replace(/\.ipynb$/i, "");
          const nextName = stem + ".ipynb";
          const nextPath = path.slice(0, path.lastIndexOf("/") + 1) + nextName;
          if (
            !stem.trim() ||
            stem === "." ||
            stem === ".." ||
            /[/\\\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(stem)
          ) {
            setError("Введите имя ноутбука без пути.");
            input.current?.focus();
            return;
          }
          if (nextName.length > 255 || nextPath.length > 4096) {
            setError("Имя ноутбука слишком длинное.");
            input.current?.focus();
            return;
          }
          if (nextName === name) {
            onClose();
            return;
          }
          sending.current = true;
          setBusy(true);
          setError("");
          try {
            await onRename(nextName);
            if (form.isConnected) {
              focusPath.current = nextPath;
              onClose();
            }
          } catch (reason) {
            if (form.isConnected) {
              setError(
                reason instanceof Error ? reason.message : String(reason),
              );
              input.current?.focus();
            }
          } finally {
            sending.current = false;
            if (form.isConnected) setBusy(false);
          }
        }}
      >
        <label>
          Имя ноутбука
          <input
            ref={input}
            autoComplete="off"
            spellCheck={false}
            readOnly={busy || !!work}
            aria-invalid={!!error}
            aria-describedby={work || error ? errorId : undefined}
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setError("");
            }}
          />
        </label>
        {work ? (
          <p id={errorId} role="status">{workTitle(work)}</p>
        ) : error && (
          <p id={errorId} className="jupyter-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={onClose}
          >
            Отмена
          </button>
          <button
            type="submit"
            className="button primary"
            disabled={busy || !!work || !value.trim()}
          >
            {busy && <Spinner />}Переименовать
          </button>
        </div>
      </form>
    </Modal>
  );
}
