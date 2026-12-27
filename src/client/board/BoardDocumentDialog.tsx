import * as Dialog from "@radix-ui/react-dialog";
import { useRef, useState } from "react";
import type { Board, BoardDocument, BoardKind } from "../../shared/types";
import { type CanvasCreation, prepareCanvasCreation } from "./create-canvas-document";
import { ErrorBox } from "../components/UI";
import PresentationTemplatePicker from "./PresentationTemplatePicker";
import "./board-base.css";

export type BoardDialogAction = "new" | "delete" | "copy" | "template";

export function BoardDocumentDialog({
  kind,
  dialog,
  boardName,
  source,
  trigger,
  onClose,
  onSubmit,
}: {
  kind: BoardKind;
  dialog: BoardDialogAction;
  boardName?: string;
  source?: Board;
  trigger?: HTMLElement | null;
  onClose(): void;
  onSubmit(
    name: string,
    mutationId: string,
    document?: BoardDocument,
  ): Promise<unknown>;
}) {
  const presentation = kind === "presentation";
  const savingTemplate = dialog === "template";
  const choosingTemplate = presentation && dialog === "new" && !source;
  const [fromTemplate, setFromTemplate] = useState(false);
  const [template, setTemplate] = useState<Board>();
  const waitingForTemplate = fromTemplate && !template;
  const canvasName = presentation ? "Презентация" : "Доска";
  const defaultName = presentation ? "Новая презентация" : "Новая доска";
  const [name, setName] = useState(() => {
    if (savingTemplate) return source?.name ?? "";
    if (dialog === "copy") return `${boardName ?? canvasName} — копия`;
    return defaultName;
  });
  const [dialogError, setDialogError] = useState<Error | null>(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const request = useRef<CanvasCreation | null>(null);
  const pending = useRef(false);
  async function submit() {
    if (pending.current || waitingForTemplate) return;
    pending.current = true;
    setDialogBusy(true);
    setDialogError(null);
    try {
      if (dialog !== "delete" && !name.trim())
        throw new Error("Введите название.");
      request.current = prepareCanvasCreation(
        request.current, name.trim(), source ?? template, savingTemplate,
      );
      await onSubmit(request.current.name, request.current.mutationId, request.current.document);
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
            {savingTemplate ? "Сохранить как шаблон"
              : dialog === "delete" ? (presentation ? "Удалить презентацию?" : "Удалить доску?")
              : dialog === "copy" ? "Копия вашего черновика"
              : defaultName}
          </Dialog.Title>
          <Dialog.Description>
            {savingTemplate
              ? "Все слайды, заметки и данные сохранятся отдельным файлом в папке templates этого проекта."
              : source ? `Будет создана копия шаблона «${source.name}».`
              : dialog === "delete" ? `${canvasName} «${boardName}» будет удалена.`
              : dialog === "copy" ? "Копия сохранит ваши блоки и закреплённые снимки."
              : `${canvasName} сохранится в вашей рабочей области.`}
          </Dialog.Description>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            {choosingTemplate && (
              <div className="template-mode" role="group" aria-label="Основа презентации">
                {[false, true].map(useTemplate => (
                  <button
                    key={String(useTemplate)}
                    type="button"
                    aria-pressed={fromTemplate === useTemplate}
                    disabled={dialogBusy}
                    onClick={() => {
                      if (fromTemplate === useTemplate) return;
                      setTemplate(undefined);
                      setDialogError(null);
                      setFromTemplate(useTemplate);
                    }}
                  >
                    {useTemplate ? "Из шаблона" : "Пустая"}
                  </button>
                ))}
              </div>
            )}
            {dialog !== "delete" && (
              <label>
                {savingTemplate ? "Название шаблона" : "Название"}
                <input
                  autoFocus
                  disabled={dialogBusy}
                  value={name}
                  maxLength={200}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            )}
            {fromTemplate && (
              <PresentationTemplatePicker
                value={template}
                onChange={setTemplate}
                disabled={dialogBusy}
              />
            )}
            {dialogError && (
              <ErrorBox
                error={dialogError}
                title={
                  savingTemplate ? "Не удалось сохранить шаблон." : dialog === "delete"
                    ? presentation
                      ? "Не удалось удалить презентацию."
                      : "Не удалось удалить доску."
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
                disabled={dialogBusy || waitingForTemplate}
                className={
                  dialog === "delete" ? "board-danger" : "board-primary"
                }
              >
                {dialogBusy
                  ? "Сохранение…"
                  : dialog === "delete"
                    ? "Удалить"
                    : savingTemplate
                      ? "Сохранить шаблон"
                      : fromTemplate || source ? "Создать" : "Сохранить"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
