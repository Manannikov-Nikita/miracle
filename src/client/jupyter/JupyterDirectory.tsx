import { useEffect, useState } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  ArrowClockwise,
  ArrowUp,
  CaretDown,
  CaretRight,
  Columns,
  DownloadSimple,
  File,
  FilePlus,
  Folder,
  Notebook,
  PencilSimple,
  Plugs,
  PlugsConnected,
  Plus,
} from "@phosphor-icons/react";
import type { NotebookDirectoryListing } from "./notebook-search";
import type { JupyterEntry, JupyterFileTarget } from "../../shared/jupyter";
import { api } from "../api";
import { IconButton, Modal, Spinner } from "../components/UI";
import { connectionPath, type NotebookWorkspace } from "./useJupyterNotebook";
import { jupyterFileUrl } from "./jupyter-files";

export function JupyterDirectory({
  workspace,
  onConnect,
  onDisconnect,
  onOpened,
  onOpenNotebook,
  onCreateNotebook,
  onOpenBeside,
  onOpenFile,
  onOpenFileBeside,
  onListed,
  filter,
}: {
  workspace: NotebookWorkspace;
  onConnect: () => void;
  onDisconnect?: () => Promise<boolean>;
  onOpened: () => void;
  onOpenNotebook?: (path: string) => void;
  onCreateNotebook?: (path: string) => void | Promise<void>;
  onOpenBeside?: (path: string) => void;
  onOpenFile: (target: JupyterFileTarget) => void;
  onOpenFileBeside?: (target: JupyterFileTarget) => void;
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
  const [createIn, setCreateIn] = useState<string>();
  const [disconnecting, setDisconnecting] = useState(false);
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
  const refresh = () => {
    setExpanded(true);
    setRevision((value) => value + 1);
  };
  async function createNotebook(directory: string) {
    if (onCreateNotebook) await onCreateNotebook(directory);
    else if (await workspace.createNotebook(directory)) onOpened();
    refresh();
  }
  async function openEntry(entry: JupyterEntry) {
    if (entry.type === "directory") setPath(entry.path);
    else if (entry.type === "file" && id)
      onOpenFile({ connectionId: id, path: entry.path });
    else if (onOpenNotebook) onOpenNotebook(entry.path);
    else if (await workspace.openNotebook(entry.path)) onOpened();
  }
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
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <IconButton label="Создать в Jupyter" disabled={!!busy}>
                  <Plus size={14} />
                </IconButton>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  className="dropdown-menu project-context-menu"
                  align="end"
                  sideOffset={4}
                  collisionPadding={8}
                >
                  <DropdownMenu.Item onSelect={() => setCreateIn(path)}>
                    <FilePlus size={16} /> Новый файл…
                  </DropdownMenu.Item>
                  <DropdownMenu.Item onSelect={() => void createNotebook(path)}>
                    <Notebook size={16} /> Новый ноутбук
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <IconButton
              label="Обновить каталог Jupyter"
              disabled={status === "loading" && expanded}
              onClick={refresh}
            >
              <ArrowClockwise size={14} />
            </IconButton>
            <IconButton
              label="Отключить Jupyter"
              disabled={disconnecting || !workspace.canDisconnect}
              onClick={async () => {
                setDisconnecting(true);
                try {
                  await (onDisconnect ?? workspace.disconnect)();
                } finally {
                  setDisconnecting(false);
                }
              }}
            >
              {disconnecting ? <Spinner /> : <Plugs size={14} />}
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
            const target = { connectionId: connection.id, path: entry.path };
            const openBeside =
              notebook && onOpenBeside
                ? () => onOpenBeside(entry.path)
                : entry.type === "file" && onOpenFileBeside
                  ? () => onOpenFileBeside(target)
                  : undefined;
            return (
              <div key={entry.path} className="jupyter-directory-entry">
                <ContextMenu.Root>
                  <ContextMenu.Trigger asChild>
                    <button
                      type="button"
                      title={entry.path}
                      className={
                        "project-file-row" +
                        (notebook && entry.path === workspace.document?.path
                          ? " selected"
                          : "")
                      }
                      disabled={notebook && !!busy}
                      onClick={() => void openEntry(entry)}
                    >
                      <Icon size={15} />
                      <span className="project-file-name">{entry.name}</span>
                    </button>
                  </ContextMenu.Trigger>
                  <ContextMenu.Portal>
                    <ContextMenu.Content
                      aria-label={`Действия с ${entry.name}`}
                      className="dropdown-menu project-context-menu"
                      collisionPadding={8}
                      onCloseAutoFocus={(event) => event.preventDefault()}
                    >
                      <ContextMenu.Label className="project-menu-label">
                        {entry.name}
                      </ContextMenu.Label>
                      <ContextMenu.Item onSelect={() => void openEntry(entry)}>
                        {directory ? (
                          <Folder size={16} />
                        ) : (
                          <PencilSimple size={16} />
                        )}
                        {directory ? "Открыть" : "Редактировать"}
                      </ContextMenu.Item>
                      {openBeside && (
                        <ContextMenu.Item onSelect={openBeside}>
                          <Columns size={16} /> Открыть в соседней колонке
                        </ContextMenu.Item>
                      )}
                      {directory ? (
                        <>
                          <ContextMenu.Item
                            disabled={!!busy}
                            onSelect={() => setCreateIn(entry.path)}
                          >
                            <FilePlus size={16} /> Новый файл…
                          </ContextMenu.Item>
                          <ContextMenu.Item
                            disabled={!!busy}
                            onSelect={() => void createNotebook(entry.path)}
                          >
                            <Notebook size={16} /> Новый ноутбук
                          </ContextMenu.Item>
                        </>
                      ) : (
                        <ContextMenu.Item asChild>
                          <a
                            href={jupyterFileUrl(target, "/download")}
                            download
                          >
                            <DownloadSimple size={16} /> Скачать
                          </a>
                        </ContextMenu.Item>
                      )}
                    </ContextMenu.Content>
                  </ContextMenu.Portal>
                </ContextMenu.Root>
                {openBeside && (
                  <IconButton
                    label={`Открыть ${entry.name} в соседней колонке`}
                    onClick={openBeside}
                  >
                    <Columns size={14} />
                  </IconButton>
                )}
              </div>
            );
          })}
        </>
      )}
      {connection && createIn !== undefined && (
        <JupyterNameDialog
          connectionId={connection.id}
          directory={createIn}
          onClose={() => setCreateIn(undefined)}
          onCreated={(entry) => {
            setPath(createIn);
            refresh();
            void openEntry(entry);
          }}
        />
      )}
    </section>
  );
}

function JupyterNameDialog({
  connectionId,
  directory,
  onClose,
  onCreated,
}: {
  connectionId: string;
  directory: string;
  onClose: () => void;
  onCreated: (entry: JupyterEntry) => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      dismissible={!busy}
      title="Новый файл Jupyter"
      description={
        directory ? `Папка ${directory}/` : "Корень каталога Jupyter"
      }
    >
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          if (
            name === "." ||
            name === ".." ||
            /[/\\\u0000-\u001f\u007f]/.test(name)
          ) {
            setError("Укажите имя файла без пути.");
            return;
          }
          setBusy(true);
          setError("");
          const path = directory ? `${directory}/${name}` : name;
          try {
            const entry = await api<JupyterEntry>(
              connectionPath(connectionId) + "/files",
              {
                method: "POST",
                body: JSON.stringify({ path }),
              },
            );
            onClose();
            onCreated(entry);
          } catch (error) {
            setError(error instanceof Error ? error.message : String(error));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Имя файла
          <input
            required
            maxLength={4096}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {error && (
          <p className="jupyter-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button
            type="submit"
            className="button primary"
            disabled={busy || !name}
          >
            {busy && <Spinner />} Создать
          </button>
        </div>
      </form>
    </Modal>
  );
}
