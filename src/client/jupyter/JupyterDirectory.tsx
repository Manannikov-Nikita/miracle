import { useEffect, useState } from "react";
import {
  ArrowClockwise,
  ArrowUp,
  CaretDown,
  CaretRight,
  Columns,
  File,
  Folder,
  Notebook,
  Plugs,
  PlugsConnected,
  Plus,
} from "@phosphor-icons/react";
import type { NotebookDirectoryListing } from "./notebook-search";
import type { JupyterEntry } from "../../shared/jupyter";
import { api } from "../api";
import { IconButton, Spinner } from "../components/UI";
import { connectionPath, type NotebookWorkspace } from "./useJupyterNotebook";

export function JupyterDirectory({
  workspace,
  onConnect,
  onOpened,
  onOpenNotebook,
  onOpenBeside,
  onListed,
  filter,
}: {
  workspace: NotebookWorkspace;
  onConnect: () => void;
  onOpened: () => void;
  onOpenNotebook?: (path: string) => void;
  onOpenBeside?: (path: string) => void;
  onListed?: (directory: NotebookDirectoryListing) => void;
  filter: string;
}) {
  const [path, setPath] = useState("");
  const [expanded, setExpanded] = useState(true);
  const [entries, setEntries] = useState<JupyterEntry[]>([]);
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [error, setError] = useState("");
  const { connection, busy } = workspace;
  const id = connection?.id;

  useEffect(() => {
    if (!id || !expanded) return;
    const controller = new AbortController();
    const { signal } = controller;
    setStatus("loading");
    setError("");
    setEntries([]);
    onListed?.({ connectionId: id, entries: [] });
    void api<{ type: string; content: JupyterEntry[] }>(
      connectionPath(id) + "/contents?path=" + encodeURIComponent(path),
      { signal },
    )
      .then((model) => {
        if (signal.aborted) return;
        if (
          model.type !== "directory" ||
          !Array.isArray(model.content) ||
          !model.content.every(
            (entry) =>
              entry &&
              typeof entry.path === "string" &&
              typeof entry.name === "string",
          )
        )
          throw new Error("Сервер не вернул каталог Jupyter.");
        onListed?.({
          connectionId: id,
          entries: model.content.filter((entry) => entry.type === "notebook"),
        });
        setEntries(
          [...model.content].sort(
            (a, b) =>
              Number(b.type === "directory") - Number(a.type === "directory") ||
              a.name.localeCompare(b.name),
          ),
        );
        setStatus("ready");
      })
      .catch((e) => {
        if (!signal.aborted) {
          setError(e instanceof Error ? e.message : String(e));
          setStatus("error");
        }
      });
    return () => controller.abort();
  }, [id, expanded, path, revision, workspace.revision, onListed]);

  const shown = entries.filter((entry) =>
    entry.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  return (
    <section className="jupyter-directory" aria-label="Каталог Jupyter">
      <div className="jupyter-directory-heading">
        <button
          type="button"
          className="jupyter-directory-toggle"
          onClick={() =>
            connection ? setExpanded((value) => !value) : onConnect()
          }
          aria-expanded={connection ? expanded : undefined}
        >
          {connection &&
            (expanded ? <CaretDown size={12} /> : <CaretRight size={12} />)}
          <Notebook size={16} />
          <strong>Jupyter</strong>
          {connection && <span title={connection.host}>{connection.host}</span>}
        </button>
        {connection ? (
          <>
            <IconButton
              label="Создать ноутбук Jupyter"
              disabled={!!busy}
              onClick={async () => {
                if (await workspace.createNotebook(path)) onOpened();
              }}
            >
              <Plus size={14} />
            </IconButton>
            <IconButton
              label="Обновить каталог Jupyter"
              disabled={status === "loading" && expanded}
              onClick={() => {
                setExpanded(true);
                setRevision((value) => value + 1);
              }}
            >
              <ArrowClockwise size={14} />
            </IconButton>
            <IconButton
              label="Отключить Jupyter"
              disabled={!workspace.canDisconnect}
              onClick={() => void workspace.disconnect()}
            >
              <Plugs size={14} />
            </IconButton>
          </>
        ) : (
          <IconButton label="Подключить Jupyter по SSH" onClick={onConnect}>
            <PlugsConnected size={16} />
          </IconButton>
        )}
      </div>
      {connection && expanded && (
        <>
          {path && (
            <button
              className="project-file-row jupyter-parent"
              title={path}
              onClick={() => setPath(path.split("/").slice(0, -1).join("/"))}
            >
              <ArrowUp size={14} />
              <span className="project-file-name">{path}/</span>
            </button>
          )}
          {status === "loading" && (
            <div className="jupyter-tree-note" role="status">
              <Spinner /> Загрузка каталога…
            </div>
          )}
          {error && (
            <p className="jupyter-error" role="alert">
              {error}
            </p>
          )}
          {["open", "create", "disconnect"].includes(
            workspace.errorKind ?? "",
          ) && (
            <p className="jupyter-error" role="alert">
              {workspace.error}
            </p>
          )}
          {status === "ready" && !shown.length && (
            <p className="jupyter-tree-note">
              {entries.length ? "Совпадений нет" : "Пустая папка"}
            </p>
          )}
          {shown.map((entry) => {
            const directory = entry.type === "directory";
            const notebook = entry.type === "notebook";
            const Icon = directory ? Folder : notebook ? Notebook : File;
            const entryButton = (
              <button
                type="button"
                key={entry.path}
                title={entry.path}
                className={
                  "project-file-row" +
                  (notebook && entry.path === workspace.document?.path
                    ? " selected"
                    : "")
                }
                disabled={!directory && (!notebook || !!busy)}
                onClick={async () => {
                  if (directory) setPath(entry.path);
                  else if (onOpenNotebook) onOpenNotebook(entry.path);
                  else if (await workspace.openNotebook(entry.path)) onOpened();
                }}
              >
                <Icon size={15} />
                <span className="project-file-name">{entry.name}</span>
              </button>
            );
            if (!notebook || !onOpenBeside) return entryButton;
            return (
              <div key={entry.path} className="jupyter-directory-entry">
                {entryButton}
                <IconButton
                  label={`Открыть ${entry.name} в соседней колонке`}
                  onClick={() => onOpenBeside(entry.path)}
                >
                  <Columns size={14} />
                </IconButton>
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}
