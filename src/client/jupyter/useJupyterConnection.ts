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
import { api, type ApiRequestError, type JupyterHostKeyAttempt, type JupyterTokenRetry } from "../api";
import { jupyterConnectionLabel } from "./jupyter-connection-label";

const connections = "/api/jupyter/connections";

export function connectionPath(id: string) {
  return `${connections}/${encodeURIComponent(id)}`;
}

function drop(id: string) {
  return api(connectionPath(id), { method: "DELETE", keepalive: true });
}

type EditorStatus = { busy: boolean; dirtyPath?: string };

interface ConnectionFailure {
  kind: string;
  message: string;
  code?: string;
  profileId?: string;
  hostKey?: JupyterHostKeyAttempt;
  tokenRetry?: JupyterTokenRetry;
  sshHost?: string;
  sshPort?: number;
}

// Never offer a token to a profile whose destination has changed since the
// rejection. The server also checks the encrypted profile revision on retry.
export function tokenRetryRevision(profile: JupyterProfile, retry?: JupyterTokenRetry) {
  const saved = retry?.profile;
  return saved && saved.id === profile.id && saved.name === profile.name &&
    saved.hasToken === profile.hasToken && saved.baseUrl === profile.baseUrl &&
    (saved.transport ?? "ssh") === (profile.transport ?? "ssh") &&
    saved.sshHost === profile.sshHost && saved.sshPort === profile.sshPort
    ? retry.revision : undefined;
}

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
      failure: null as ConnectionFailure | null,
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

  async function change(
    kind: string,
    action: () => Promise<void>,
    profile?: JupyterProfile,
  ) {
    if (!scope.active || scope.busy) return false;
    scope.busy = kind;
    scope.failure = null;
    refresh();
    try {
      await action();
      return scope.active;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const { code, hostKey, tokenRetry } = (error as ApiRequestError | undefined) ?? {};
      scope.failure = {
        kind,
        message,
        code,
        profileId: profile?.id,
        ...(profile && tokenRetry && tokenRetryRevision(profile, tokenRetry) && { tokenRetry }),
        ...(hostKey &&
          profile?.sshHost &&
          profile.transport !== "direct" && {
            hostKey,
            sshHost: profile.sshHost,
            sshPort: profile.sshPort,
          }),
      };
      return false;
    } finally {
      scope.busy = "";
      if (scope.active) refresh();
    }
  }

  async function connect(
    input: JupyterConnectionInput | JupyterProfile,
    options?: { restoreSelection: string | null } | { token: string },
  ) {
    if (scope.connection) return false;
    scope.restoreAttempted = true;
    const restoreSelection = options && "restoreSelection" in options ? options.restoreSelection : undefined;
    const restoring = restoreSelection !== undefined;
    const profile = "id" in input ? input : undefined;
    let body: string | undefined;
    if (options && "token" in options) {
      const profileRevision = profile && tokenRetryRevision(profile, scope.failure?.tokenRetry);
      if (!profileRevision) return false;
      body = JSON.stringify({ profileRevision, token: options.token });
    } else if (!profile) body = JSON.stringify(input);
    return change(restoring ? "restore" : "connect", async () => {
      const profileId = profile?.id;
      const connected = await api<JupyterConnection>(
        profileId
          ? `/api/jupyter/profiles/${encodeURIComponent(profileId)}/connect`
          : connections,
        { method: "POST", body },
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
    }, profile);
  }

  useEffect(() => {
    if (!workspaceId || !profiles || scope.restoreAttempted) return;
    scope.restoreAttempted = true;
    const id = lastJupyterProfile(workspaceId);
    const preferred = profiles.find((entry) => entry.id === id);
    if (id && !preferred) forgetJupyterProfile(workspaceId, id);
    const profile =
      preferred ?? (profiles.length === 1 ? profiles[0] : undefined);
    if (profile) void connect(profile, { restoreSelection: lastJupyterProfile(workspaceId) });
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
