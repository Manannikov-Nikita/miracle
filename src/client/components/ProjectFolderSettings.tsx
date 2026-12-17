import { useEffect, useState, type FormEvent } from "react";
import type {
  ProjectDocumentFolders,
  ProjectFolderKind,
} from "../../shared/project-files";
import { api, json } from "../api";
import { ErrorBox, Spinner } from "./UI";

const route = "/api/project/document-folders";
const fields: [ProjectFolderKind, string][] = [
  ["query", "Сохранённые SQL-запросы"],
  ["notebook", "Jupyter"],
  ["board", "Доски"],
  ["presentation", "Презентации"],
];

export default function ProjectFolderSettings() {
  const [folders, setFolders] = useState<ProjectDocumentFolders>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<Error>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError(undefined);
    void api<ProjectDocumentFolders>(route, { signal: controller.signal }).then(
      (value) => {
        if (!controller.signal.aborted) setFolders(value);
      },
      (reason) => {
        if (!controller.signal.aborted) setError(reason);
      },
    );
    return () => controller.abort();
  }, [attempt]);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !folders) return;
    setSaving(true);
    setSaved(false);
    setError(undefined);
    try {
      setFolders(
        await api<ProjectDocumentFolders>(route, {
          method: "PUT",
          body: json(folders),
        }),
      );
      window.dispatchEvent(new Event("miracle:project-folders-changed"));
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error(String(reason)));
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <div className="color-settings-heading">
        <div>
          <p>
            Пути задаются относительно корня проекта. Выбранные папки используются
            для новых документов. Существующие файлы остаются на своих местах.
            В папке Jupyter отображаются файлы подключённого сервера.
          </p>
        </div>
      </div>
      {folders ? (
        <form
          className="project-folder-settings"
          onSubmit={save}
          aria-busy={saving}
        >
          {fields.map(([kind, label]) => (
            <label key={kind}>
              {label}
              <input
                value={folders[kind]}
                onChange={(event) => {
                  setSaved(false);
                  setFolders({ ...folders, [kind]: event.target.value });
                }}
                spellCheck={false}
                required
                disabled={saving}
                maxLength={4096}
              />
            </label>
          ))}
          <div className="settings-save">
            <button type="submit" className="button primary" disabled={saving}>
              {saving && <Spinner />}Сохранить
            </button>
          </div>
        </form>
      ) : error ? (
        <button className="button" onClick={() => setAttempt((n) => n + 1)}>
          Повторить загрузку
        </button>
      ) : (
        <Spinner />
      )}
      {saved && (
        <p className="color-settings-note" role="status">
          Папки проекта сохранены.
        </p>
      )}
      {error && <ErrorBox error={error} />}
    </>
  );
}
