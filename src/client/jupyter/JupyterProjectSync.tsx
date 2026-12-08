import { useEffect, useRef } from "react";
import { useProjectSync } from "../agents/ProjectSync";
import type {
  JupyterNotebookChange,
  JupyterNotebookRename,
} from "../../shared/jupyter";
import type { NotebookWorkspace } from "./useJupyterNotebook";

export function JupyterProjectSync({
  workspace,
  otherWorkspaces = [],
  onDeleted,
  onRenamed,
  visible,
}: {
  workspace: NotebookWorkspace;
  onDeleted?: (connectionId: string, path: string) => void;
  onRenamed?: (connectionId: string, change: JupyterNotebookRename) => void;
  otherWorkspaces?: Pick<
    NotebookWorkspace,
    "connection" | "document" | "onRemoteChange" | "busy" | "dirty" | "save"
  >[];
  visible: boolean;
}) {
  const sync = useProjectSync();
  const latest = useRef({ workspace, otherWorkspaces, onDeleted, onRenamed });
  latest.current = { workspace, otherWorkspaces, onDeleted, onRenamed };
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
        latest.current.onRenamed &&
        change &&
        typeof change.path === "string" &&
        typeof change.previousPath === "string" &&
        typeof change.lastModified === "string" &&
        typeof change.previousLastModified === "string"
      ) {
        latest.current.onRenamed(connectionId, {
          path: change.path,
          name: change.path.split("/").at(-1)!,
          previousPath: change.previousPath,
          lastModified: change.lastModified,
          previousLastModified: change.previousLastModified,
        });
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
    return () => {
      unsubscribe();
      onReconnect();
    };
  }, [sync, connectionId]);

  useEffect(() => {
    if (!sync || !connectionId || !path) return;
    return sync.register("jupyter", {
      context: () => ({ jupyterNotebook: { connectionId, path } }),
      flush: async (context) => {
        if (
          context?.jupyterNotebook?.connectionId !== connectionId ||
          context.jupyterNotebook.path !== path
        )
          return;
        const current = [
          latest.current.workspace,
          ...latest.current.otherWorkspaces,
        ].find(
          (slot) =>
            slot?.connection?.id === connectionId &&
            slot.document?.path === path,
        );
        if (!current) throw new Error("Выбранный ноутбук уже закрыт.");
        if (current.busy)
          throw new Error(
            "Дождитесь завершения операции с ноутбуком перед отправкой сообщения.",
          );
        if (current.dirty && !(await current.save())) {
          throw new Error(
            "Не удалось сохранить ноутбук " +
              path +
              " перед отправкой агенту. Проверьте черновик.",
          );
        }
      },
    });
  }, [sync, connectionId, path]);
  return null;
}
