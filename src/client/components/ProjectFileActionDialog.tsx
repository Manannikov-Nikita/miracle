import { useEffect, useRef, useState } from "react";
import {
  CaretRight,
  Folder,
  House,
  WarningCircle,
} from "@phosphor-icons/react";
import {
  projectDocumentFileKind,
  type ProjectTree,
  type ProjectTreeEntry,
} from "../../shared/project-files";
import { api } from "../api";
import { projectPathContains } from "../project-file-drafts";
import { Modal } from "./UI";

export interface ProjectFileOperation {
  action: "move" | "delete";
  entry: ProjectTreeEntry;
  entries?: ProjectTreeEntry[];
}
const parentPath = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf("/")));

const plural = new Intl.PluralRules("ru");
function operationTitle({ action, entry, entries }: ProjectFileOperation) {
  if (entries && entries.length > 1) {
    const form = plural.select(entries.length);
    const word =
      form === "one" ? "объект" : form === "few" ? "объекта" : "объектов";
    const count = `${entries.length} ${word}`;
    return action === "move" ? `Переместить ${count}` : `Удалить ${count}?`;
  }
  if (action === "move") return "Переместить";
  return entry.kind === "directory" ? "Удалить папку?" : "Удалить файл?";
}

function deletionWarning(entries: ProjectTreeEntry[]) {
  if (entries.some((item) => item.kind === "directory")) {
    const subject =
      entries.length === 1
        ? "Папка будет удалена"
        : "Выбранные объекты будут удалены";
    return `${subject} безвозвратно вместе со всем содержимым, включая доски, презентации и сохранённые запросы.`;
  }
  if (entries.length > 1)
    return entries.some(
      (item) => item.document || projectDocumentFileKind(item.path),
    )
      ? "Выбранные файлы будут безвозвратно удалены, включая исходники досок, презентаций и сохранённых запросов."
      : "Файлы будут безвозвратно удалены с диска.";
  const file = entries[0];
  const kind = file.document?.kind ?? projectDocumentFileKind(file.path);
  if (kind === "board") return "Вместе с файлом безвозвратно удалится доска.";
  if (kind === "presentation")
    return "Вместе с файлом безвозвратно удалится презентация.";
  if (kind === "query")
    return "Вместе с файлом безвозвратно удалится сохранённый запрос.";
  return "Файл будет безвозвратно удалён с диска.";
}

function FolderPicker({
  excluded,
  directory,
  onChange,
  onReady,
}: {
  excluded: (path: string) => boolean;
  directory: string;
  onChange: (path: string) => void;
  onReady: (directory: string | undefined) => void;
}) {
  const [tree, setTree] = useState<ProjectTree>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setTree(undefined);
    setError("");
    onReady(undefined);
    void api<ProjectTree>(
      `/api/project/tree?path=${encodeURIComponent(directory)}`,
      { signal: controller.signal },
    )
      .then((result) => {
        if (!controller.signal.aborted) {
          setTree(result);
          onReady(directory);
        }
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [directory, retry, onReady]);
  const folders = tree?.entries.filter(
    (item) => item.kind === "directory" && !excluded(item.path),
  );
  return (
    <div className="project-folder-picker">
      <nav className="project-folder-breadcrumbs" aria-label="Папка назначения">
        <button
          type="button"
          onClick={() => onChange("")}
          aria-current={directory === "" ? "location" : undefined}
        >
          <House size={14} />
          Корень проекта
        </button>
        {directory
          .split("/")
          .filter(Boolean)
          .map((part, index, parts) => (
            <span key={index}>
              <CaretRight size={12} aria-hidden="true" />
              <button
                type="button"
                onClick={() => onChange(parts.slice(0, index + 1).join("/"))}
                aria-current={
                  index === parts.length - 1 ? "location" : undefined
                }
              >
                {part}
              </button>
            </span>
          ))}
      </nav>
      <div
        className="project-destination-folders"
        aria-label="Папки назначения"
        aria-busy={!tree && !error}
      >
        {!tree && !error && (
          <p className="project-tree-note" role="status">
            Загрузка папок…
          </p>
        )}
        {error && (
          <p className="project-tree-note" role="alert">
            {error}{" "}
            <button
              type="button"
              className="text-button"
              onClick={() => setRetry((value) => value + 1)}
            >
              Повторить
            </button>
          </p>
        )}
        {folders?.map((folder) => (
          <button
            type="button"
            key={folder.path}
            data-folder-path={folder.path}
            className="project-destination-folder"
            onClick={() => onChange(folder.path)}
          >
            <Folder size={17} />
            <span>{folder.name}</span>
            <CaretRight size={14} />
          </button>
        ))}
        {tree && !folders?.length && (
          <p className="project-tree-note">Нет доступных вложенных папок.</p>
        )}
        {tree?.truncated && (
          <p className="project-tree-note">Показана часть содержимого папки.</p>
        )}
      </div>
    </div>
  );
}

export default function ProjectFileActionDialog({
  operation,
  lockMessage,
  excludedDirectory,
  onClose,
  onConfirm,
  onRestoreFocus,
}: {
  operation: ProjectFileOperation;
  lockMessage?: string;
  excludedDirectory?: string;
  onClose: () => void;
  onConfirm: (operation: ProjectFileOperation, value: string) => Promise<void>;
  onRestoreFocus: () => void;
}) {
  const { action, entry } = operation;
  const entries = operation.entries?.length ? operation.entries : [entry];
  const folders = entries.filter((item) => item.kind === "directory");
  const excluded = (path: string) =>
    (!!excludedDirectory && projectPathContains(excludedDirectory, path)) ||
    folders.some((folder) => projectPathContains(folder.path, path));
  const [value, setValue] = useState(() => {
    const parent = parentPath(entry.path);
    return excluded(parent) ? "" : parent;
  });
  const [busy, setBusy] = useState(false);
  const [readyDirectory, setReadyDirectory] = useState<string>();
  const [error, setError] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  const busyRef = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const invalidMove =
    action === "move" &&
    (readyDirectory !== value ||
      excluded(value) ||
      entries.every((item) => parentPath(item.path) === value));
  async function submit() {
    if (busyRef.current || invalidMove || lockMessage) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await onConfirm(operation, value);
      if (alive.current) onClose();
    } catch (error) {
      if (alive.current) setError((error as Error).message);
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return (
    <Modal
      open
      title={operationTitle(operation)}
      dismissible={!busy}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className="project-file-dialog"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        formRef.current
          ?.querySelector<HTMLButtonElement>(
            action === "delete"
              ? 'button[type="button"]'
              : ".project-folder-breadcrumbs button",
          )
          ?.focus();
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        onRestoreFocus();
      }}
    >
      <form
        ref={formRef}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {entries.length > 1 ? (
          <ul
            className="project-operation-path project-operation-paths"
            aria-label="Выбранные файлы и папки"
            tabIndex={0}
          >
            {entries.map((item) => (
              <li key={item.path}>{item.path}</li>
            ))}
          </ul>
        ) : (
          <p className="project-operation-path" title={entry.path}>
            {entry.path}
          </p>
        )}
        {action === "move" && (
          <fieldset disabled={busy} className="project-move-fieldset">
            <legend>Выберите папку назначения</legend>
            <FolderPicker
              excluded={excluded}
              directory={value}
              onChange={setValue}
              onReady={setReadyDirectory}
            />
          </fieldset>
        )}
        {action === "delete" && (
          <div className="project-delete-explanation">
            <WarningCircle size={20} aria-hidden="true" />
            <div>
              <p>{deletionWarning(entries)}</p>
              <p className="muted">
                В редакторе останутся только черновики открытых текстовых файлов.
              </p>
            </div>
          </div>
        )}
        {lockMessage ? (
          <p role="status">{lockMessage}</p>
        ) : error && (
          <p
            id="project-operation-error"
            className="project-operation-error"
            role="alert"
          >
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button
            type="button"
            className="button"
            autoFocus={action === "delete"}
            disabled={busy}
            onClick={onClose}
          >
            Отмена
          </button>
          <button
            type="submit"
            className={`button ${action === "delete" ? "danger" : "primary"}`}
            disabled={busy || invalidMove || !!lockMessage}
          >
            {busy
              ? action === "delete"
                ? "Удаление…"
                : "Сохранение…"
              : action === "delete"
                ? "Удалить"
                : "Переместить"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
