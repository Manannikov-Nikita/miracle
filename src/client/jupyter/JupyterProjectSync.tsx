import { useEffect, useRef } from "react";
import { useProjectSync, type OpenEditorTab } from "../agents/ProjectSync";
import { currentAgentWork } from "../agents/useAgentWork";
import type { AgentEntityWork } from "../../shared/agent-work";
import type {
  JupyterDirectoryRename,
  JupyterNotebookChange,
  JupyterNotebookRename,
} from "../../shared/jupyter";
import type { NotebookDirectoryListing } from "./notebook-search";
import type { AgentTargetContext } from "../../shared/agents";
import type { NotebookWorkspace } from "./useJupyterNotebook";

export function JupyterProjectSync({
  workspace,
  otherWorkspaces = [],
  onDeleted,
  onFileWork,
  onRenamed,
  onDirectoryRenamed,
  directory,
  visible,
}: {
  workspace: NotebookWorkspace;
  onDeleted?: (connectionId: string, path: string) => void;
  onFileWork?: (connectionId: string, locks: AgentEntityWork[]) => void;
  onRenamed?: (connectionId: string, change: JupyterNotebookRename) => void;
  onDirectoryRenamed?: (connectionId: string, change: JupyterDirectoryRename) => void;
  otherWorkspaces?: Pick<
    NotebookWorkspace,
    "connection" | "document" | "onRemoteChange" | "busy" | "dirty" | "save" | "cellKeys" | "getCellReference"
  >[];
  directory?: NotebookDirectoryListing;
  visible: boolean;
}) {
  const sync = useProjectSync();
  const latest = useRef({ workspace, otherWorkspaces, onDeleted, onFileWork, onRenamed, onDirectoryRenamed, directory });
  latest.current = { workspace, otherWorkspaces, onDeleted, onFileWork, onRenamed, onDirectoryRenamed, directory };
  const connectionId = workspace.connection?.id;
  const path = visible ? workspace.document?.path : undefined;

  useEffect(() => {
    if (!sync || !connectionId) return;
    function update(change?: JupyterNotebookChange) {
      const { workspace, otherWorkspaces } = latest.current;
      if (change?.deleted)
        latest.current.onDeleted?.(connectionId!, change.path);
      workspace.onRemoteChange(connectionId!, change);
      for (const other of otherWorkspaces)
        other.onRemoteChange(connectionId!, change);
    }
    const unsubscribe = sync.subscribe((event) => {
      if (event.type !== "jupyter.changed" || event.entityId !== connectionId)
        return;
      const change = event.data as Partial<JupyterNotebookChange> | null;
      if (
        (change?.directory ? latest.current.onDirectoryRenamed : latest.current.onRenamed) &&
        change &&
        typeof change.path === "string" &&
        typeof change.previousPath === "string" &&
        typeof change.lastModified === "string" &&
        typeof change.previousLastModified === "string"
      ) {
        const rename = {
          path: change.path,
          name: change.path.split("/").at(-1)!,
          previousPath: change.previousPath,
          lastModified: change.lastModified,
          previousLastModified: change.previousLastModified,
        };
        if (change.directory)
          latest.current.onDirectoryRenamed?.(connectionId, { ...rename, directory: true });
        else latest.current.onRenamed?.(connectionId, rename);
        return;
      }
      if (change && typeof change.path === "string")
        update({
          path: change.path,
          created: change.created,
          deleted: change.deleted,
          lastModified: change.lastModified,
        });
    });
    const onReconnect = sync.onReconnect(() => update());
    // The remote file tabs and their autosave timer live above the provider.
    latest.current.onFileWork?.(connectionId, currentAgentWork(sync));
    const unsubscribeWork = sync.subscribeWork?.(({ locks }) => {
      latest.current.onFileWork?.(connectionId, locks);
    });
    return () => {
      unsubscribe();
      unsubscribeWork?.();
      onReconnect();
    };
  }, [sync, connectionId]);

  const cell = path ? workspace.getCellReference() : undefined;
  const openPaths = JSON.stringify([workspace, ...otherWorkspaces].map(slot => slot.document?.path));
  useEffect(() => {
    if (!sync) return;
    return sync.register("jupyter", {
      context: () => path && connectionId ? { jupyterNotebook: { connectionId, path, cell } } : {},
      editorTabs: () => {
        if (!connectionId) return [];
        const { workspace, otherWorkspaces, directory } = latest.current;
        const tabs = new Map<string, OpenEditorTab>();
        function add(path: string, name: string) {
          if (!tabs.has(path)) tabs.set(path, {
            id: JSON.stringify(["jupyter", connectionId, path]), name,
            notebook: { connectionId: connectionId!, path },
          });
        }
        for (const { document } of [workspace, ...otherWorkspaces]) {
          if (document) add(document.path, document.name);
        }
        if (directory?.connectionId === connectionId)
          for (const entry of directory.entries) add(entry.path, entry.name);
        return [...tabs.values()];
      },
      flush: async (context) => {
        const active = context?.jupyterNotebook;
        const comments = context?.comments?.flatMap(({ target }) => target.kind === "notebook" ? [target] : []) ?? [];
        const notebooks = new Map(
          [...comments, ...(context?.jupyterNotebooks ?? []), ...(active ? [active] : [])]
            .map(target => [JSON.stringify([target.connectionId, target.path]), target]),
        );
        let updated: AgentTargetContext["jupyterNotebook"];
        for (const target of notebooks.values()) {
          if (target.connectionId !== connectionId)
            throw new Error("Подключитесь к Jupyter, чтобы отправить ноутбук " + target.path + ".");
          const current = [latest.current.workspace, ...latest.current.otherWorkspaces].find(
            slot => slot.document?.path === target.path && slot.connection?.id === connectionId);
          if (!current) {
            if (target === active) throw new Error("Выбранный ноутбук уже закрыт.");
            continue;
          }
          if (current.busy && !["execute", "runAll"].includes(current.busy))
            throw new Error("Дождитесь завершения операции с ноутбуком перед отправкой сообщения.");
          const requested = target === active ? active.cell : undefined;
          if (requested && current.document?.content.cells.some((cell, i) =>
            i !== requested.index && cell.id === requested.id))
            throw new Error("В ноутбуке повторяется идентификатор выбранной ячейки.");
          const cellKey = requested && current.cellKeys[requested.index];
          if (requested && (!cellKey || current.getCellReference(cellKey)?.id !== requested.id))
            throw new Error("Выбранная ячейка изменилась. Выберите её ещё раз.");
          const commentCells = comments.filter(note => note.path === target.path &&
            note.connectionId === target.connectionId).flatMap(note => note.cells.map(cell => {
              const key = current.cellKeys[cell.index];
              if (!key || current.getCellReference(key)?.id !== cell.id ||
                  current.document?.content.cells.some((other, index) => index !== cell.index && other.id === cell.id))
                throw new Error("Ячейка комментария изменилась. Проверьте вложения в чате.");
              return { cell, key };
            }));
          if (current.dirty && !(await current.save()))
            throw new Error("Не удалось сохранить ноутбук " + target.path + " перед отправкой агенту. Проверьте черновик.");
          // A legacy cell ID includes last_modified. Refresh the captured references,
          // without sampling a different selection after an asynchronous save.
          for (const { cell, key } of commentCells) {
            const saved = current.getCellReference(key);
            if (!saved) throw new Error("Ячейка комментария удалена.");
            Object.assign(cell, saved);
          }
          if (cellKey && active) {
            const saved = current.getCellReference(cellKey);
            if (!saved) throw new Error("Выбранная ячейка удалена.");
            updated = { ...active, cell: saved };
          }
        }
        if (updated) return { jupyterNotebook: updated };
      },
    });
  }, [sync, connectionId, path, cell?.id, cell?.index, openPaths, directory]);
  return null;
}
