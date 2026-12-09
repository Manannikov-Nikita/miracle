import { useEffect, useMemo, useReducer } from "react";
import type {
  JupyterCell,
  JupyterConnection,
  JupyterConnectionInput,
  JupyterProfile,
} from "../../shared/jupyter";
import {
  lastJupyterProfile,
  rememberJupyterProfile,
  forgetJupyterProfile,
} from "./jupyter-profile-selection";
import { api } from "../api";
import { jupyterConnectionLabel } from "./jupyter-connection-label";

const connections = "/api/jupyter/connections";

export function connectionPath(id: string) {
  return `${connections}/${encodeURIComponent(id)}`;
}

function drop(id: string) {
  return api(connectionPath(id), { method: "DELETE", keepalive: true });
}

type EditorStatus = { busy: boolean; dirtyPath?: string };

export function useJupyterConnection(
  workspaceId: string,
  profiles?: readonly JupyterProfile[],
) {
  const scope = useMemo(
    () => ({
      active: true,
      restoreAttempted: false,
      connection: null as
        | (JupyterConnection & {
            host: string;
            transport?: JupyterConnectionInput["transport"];
            profileId?: string;
            profileName?: string;
          })
        | null,
      clipboard: null as JupyterCell | null,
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

  async function connect(
    input: JupyterConnectionInput | JupyterProfile,
    restoreSelection?: string | null,
  ) {
    if (scope.connection) return false;
    scope.restoreAttempted = true;
    const restoring = restoreSelection !== undefined;
    return change(restoring ? "restore" : "connect", async () => {
      const profileId = "id" in input ? input.id : undefined;
      const connected = await api<JupyterConnection>(
        profileId
          ? `/api/jupyter/profiles/${encodeURIComponent(profileId)}/connect`
          : connections,
        { method: "POST", body: profileId ? undefined : JSON.stringify(input) },
      );
      if (
        !scope.active ||
        (restoring && lastJupyterProfile(workspaceId) !== restoreSelection)
      ) {
        await drop(connected.id);
        return;
      }
      if (!restoring && profileId)
        rememberJupyterProfile(workspaceId, profileId);
      const { host, transport } = jupyterConnectionLabel(input);
      scope.connection = {
        ...connected,
        host,
        transport,
        profileId,
        profileName: "name" in input ? input.name : undefined,
      };
    });
  }

  useEffect(() => {
    if (!workspaceId || !profiles || scope.restoreAttempted) return;
    scope.restoreAttempted = true;
    const id = lastJupyterProfile(workspaceId);
    const preferred = profiles.find((entry) => entry.id === id);
    if (id && !preferred) forgetJupyterProfile(workspaceId, id);
    const profile =
      preferred ?? (profiles.length === 1 ? profiles[0] : undefined);
    if (profile) void connect(profile, lastJupyterProfile(workspaceId));
  }, [scope, workspaceId, profiles]);

  async function disconnect(
    statuses: EditorStatus[],
    dirtyFiles: readonly string[] = [],
  ) {
    const id = scope.connection?.id;
    const profileId = scope.connection?.profileId;
    if (
      !id ||
      !scope.active ||
      scope.busy ||
      statuses.some((status) => status.busy)
    )
      return false;
    const dirtyNotebooks = statuses.flatMap((status) =>
      status.dirtyPath ? [status.dirtyPath] : [],
    );
    const warning = [
      dirtyNotebooks.length &&
        "Несохранённые ноутбуки будут закрыты.\n" + dirtyNotebooks.join("\n"),
      dirtyFiles.length &&
        "Файлы с несохранёнными правками останутся открытыми для чтения.\n" +
          dirtyFiles.join("\n"),
    ]
      .filter(Boolean)
      .join("\n\n");
    if (warning && !window.confirm("Отключиться от Jupyter?\n\n" + warning))
      return false;
    return change("disconnect", async () => {
      if (profileId) forgetJupyterProfile(workspaceId, profileId);
      await drop(id);
      scope.clipboard = null;
      scope.connection = null;
    });
  }

  return { scope, connect, disconnect };
}

export type NotebookConnection = ReturnType<typeof useJupyterConnection>;
