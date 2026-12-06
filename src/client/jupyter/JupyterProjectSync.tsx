import { useEffect, useRef } from "react";
import { useProjectSync } from "../agents/ProjectSync";
import type { JupyterNotebookChange } from "../../shared/jupyter";
import type { NotebookWorkspace } from "./useJupyterNotebook";

export function JupyterProjectSync({
  workspace,
  visible,
}: {
  workspace: NotebookWorkspace;
  visible: boolean;
}) {
  const sync = useProjectSync();
  const latest = useRef(workspace);
  latest.current = workspace;
  const connectionId = workspace.connection?.id;
  const path = visible ? workspace.document?.path : undefined;

  useEffect(() => {
    if (!sync || !connectionId) return;
    const unsubscribe = sync.subscribe((event) => {
      if (event.type !== "jupyter.changed" || event.entityId !== connectionId)
        return;
      const change = event.data as Partial<JupyterNotebookChange> | null;
      if (change && typeof change.path === "string")
        latest.current.onRemoteChange(connectionId, {
          path: change.path,
          created: change.created,
          lastModified: change.lastModified,
        });
    });
    const onReconnect = sync.onReconnect(() =>
      latest.current.onRemoteChange(connectionId),
    );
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
        const current = latest.current;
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
