import { useEffect, useMemo, useReducer } from "react";
import type {
  JupyterConnection,
  JupyterConnectionInput,
} from "../../shared/jupyter";
import { api } from "../api";

const connections = "/api/jupyter/connections";

export function connectionPath(id: string) {
  return `${connections}/${encodeURIComponent(id)}`;
}

function drop(id: string) {
  return api(connectionPath(id), { method: "DELETE", keepalive: true });
}

type EditorStatus = { busy: boolean; dirtyPath?: string };

export function useJupyterConnection(workspaceId: string) {
  const scope = useMemo(
    () => ({
      active: true,
      connection: null as (JupyterConnection & { host: string }) | null,
      busy: "",
      failure: null as { kind: string; message: string } | null,
    }),
    [workspaceId],
  );
  const [, refresh] = useReducer((version: number) => version + 1, 0);

  useEffect(() => {
    scope.active = true;
    function release() {
      scope.active = false;
      const id = scope.connection?.id;
      scope.connection = null;
      if (id && scope.busy !== "disconnect") void drop(id).catch(() => {});
    }
    function pageHide(event: PageTransitionEvent) {
      if (!event.persisted) release();
    }
    window.addEventListener("pagehide", pageHide);
    return () => {
      window.removeEventListener("pagehide", pageHide);
      release();
    };
  }, [scope]);

  async function change(kind: string, action: () => Promise<void>) {
    if (!scope.active || scope.busy) return false;
    scope.busy = kind;
    scope.failure = null;
    refresh();
    try {
      await action();
      return scope.active;
    } catch (error) {
      scope.failure = {
        kind,
        message: error instanceof Error ? error.message : String(error),
      };
      return false;
    } finally {
      scope.busy = "";
      if (scope.active) refresh();
    }
  }

  async function connect(input: JupyterConnectionInput) {
    if (scope.connection) return false;
    return change("connect", async () => {
      const connected = await api<JupyterConnection>(connections, {
        method: "POST",
        body: JSON.stringify(input),
      });
      if (scope.active)
        scope.connection = { ...connected, host: input.sshHost };
      else await drop(connected.id);
    });
  }

  async function disconnect(statuses: EditorStatus[]) {
    const id = scope.connection?.id;
    if (
      !id ||
      !scope.active ||
      scope.busy ||
      statuses.some((status) => status.busy)
    )
      return false;
    const dirtyPaths = statuses.flatMap((status) =>
      status.dirtyPath ? [status.dirtyPath] : [],
    );
    if (
      dirtyPaths.length &&
      !window.confirm(
        "Отключиться от Jupyter и закрыть несохранённые ноутбуки?\n" +
          dirtyPaths.join("\n"),
      )
    )
      return false;
    return change("disconnect", async () => {
      await drop(id);
      scope.connection = null;
    });
  }

  return { scope, connect, disconnect };
}

export type NotebookConnection = ReturnType<typeof useJupyterConnection>;
