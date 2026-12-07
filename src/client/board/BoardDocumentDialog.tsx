import * as Dialog from "@radix-ui/react-dialog";
import { useRef, useState } from "react";
import { initialCanvasDocument } from "./create-canvas-document";
import type { BoardDocument, BoardKind } from "../../shared/types";
import { ErrorBox } from "../components/UI";

export type BoardDialogAction = "new" | "rename" | "delete" | "copy";

export function BoardDocumentDialog({
  kind,
  dialog,
  boardName,
  trigger,
  onClose,
  onSubmit,
}: {
  kind: BoardKind;
  dialog: BoardDialogAction;
  boardName?: string;
  trigger?: HTMLElement | null;
  onClose(): void;
  onSubmit(
    name: string,
    mutationId: string,
    initialDocument?: BoardDocument,
  ): Promise<unknown>;
}) {
  const presentation = kind === "presentation";
  const canvasName = presentation ? "Презентация" : "Доска";
  const [name, setName] = useState(() =>
    dialog === "rename"
      ? (boardName ?? "")
      : dialog === "copy"
        ? `${boardName ?? canvasName} — копия`
        : presentation
          ? "Новая презентация"
          : "Новая доска",
  );
  const [dialogError, setDialogError] = useState<Error | null>(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [mutationId] = useState(() => crypto.randomUUID());
  // A retry must send the original slide ID together with the original mutation ID.
  const [initialDocument] = useState(() =>
    dialog === "new" ? initialCanvasDocument(kind) : undefined,
  );
  const pending = useRef(false);
  async function submit() {
    if (pending.current) return;
    pending.current = true;
    setDialogBusy(true);
    setDialogError(null);
    try {
      if (dialog !== "delete" && !name.trim())
        throw new Error("Введите название.");
      await onSubmit(name.trim(), mutationId, initialDocument);
      onClose();
    } catch (error) {
      setDialogError(error instanceof Error ? error : new Error(String(error)));
    } finally {
      pending.current = false;
      setDialogBusy(false);
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !pending.current) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="board-dialog-overlay" />
        <Dialog.Content
          className="board-dialog"
          onCloseAutoFocus={(event) => {
            if (trigger?.isConnected && !trigger.closest("[inert], [hidden]")) {
              event.preventDefault();
              trigger.focus();
            }
          }}
        >
          <Dialog.Title>
            {dialog === "delete"
              ? presentation
                ? "Удалить презентацию?"
                : "Удалить доску?"
              : dialog === "rename"
                ? presentation
                  ? "Название презентации"
                  : "Название доски"
                : dialog === "copy"
                  ? "Копия вашего черновика"
                  : presentation
                    ? "Новая презентация"
                    : "Новая доска"}
          </Dialog.Title>
          <Dialog.Description>
            {dialog === "delete"
              ? `${canvasName} «${boardName}» будет удалена.`
              : dialog === "copy"
                ? "Копия сохранит ваши блоки и закреплённые снимки."
                : `${canvasName} сохранится в вашей рабочей области.`}
          </Dialog.Description>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            {dialog !== "delete" && (
              <label>
                Название
                <input
                  autoFocus
                  disabled={dialogBusy}
                  value={name}
                  maxLength={200}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            )}
            {dialogError && (
              <ErrorBox
                error={dialogError}
                title={
                  dialog === "delete"
                    ? presentation
                      ? "Не удалось удалить презентацию."
                      : "Не удалось удалить доску."
                    : dialog === "rename"
                      ? presentation
                        ? "Не удалось переименовать презентацию."
                        : "Не удалось переименовать доску."
                      : dialog === "copy"
                        ? "Не удалось сохранить копию."
                        : presentation
                          ? "Не удалось создать презентацию."
                          : "Не удалось создать доску."
                }
                hint={
                  dialogError.message === "Введите название."
                    ? "Введите название и сохраните документ."
                    : dialog === "delete"
                      ? "Повторите удаление. Если доска изменилась, закройте диалог и загрузите актуальную версию."
                      : "Проверьте название и повторите сохранение."
                }
              />
            )}
            <div className="board-dialog-actions">
              <button type="button" disabled={dialogBusy} onClick={onClose}>
                Отмена
              </button>
              <button
                type="submit"
                disabled={dialogBusy}
                className={
                  dialog === "delete" ? "board-danger" : "board-primary"
                }
              >
                {dialogBusy
                  ? "Сохранение…"
                  : dialog === "delete"
                    ? "Удалить"
                    : "Сохранить"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
