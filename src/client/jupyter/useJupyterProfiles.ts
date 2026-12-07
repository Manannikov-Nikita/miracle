import { useEffect, useReducer, useState } from "react";
import type { JupyterProfile } from "../../shared/jupyter";
import { forgetJupyterProfile } from "./jupyter-profile-selection";
import { api } from "../api";

export function useJupyterProfiles(workspaceId: string) {
  const [revision, refresh] = useReducer((current: number) => current + 1, 0);
  const [state, setState] = useState<{
    workspaceId: string;
    profiles: JupyterProfile[];
    error?: unknown;
  }>();
  useEffect(() => {
    if (!workspaceId) return;
    const controller = new AbortController();
    void api<JupyterProfile[]>("/api/jupyter/profiles", {
      signal: controller.signal,
    }).then(
      (profiles) => {
        if (!controller.signal.aborted) setState({ workspaceId, profiles });
      },
      (error) => {
        if (!controller.signal.aborted)
          setState((last) => ({
            workspaceId,
            profiles: last?.workspaceId === workspaceId ? last.profiles : [],
            error,
          }));
      },
    );
    return () => controller.abort();
  }, [workspaceId, revision]);
  return {
    profiles: state?.workspaceId === workspaceId ? state.profiles : [],
    ready: state?.workspaceId === workspaceId && state.error === undefined,
    async remove(id: string) {
      await api(`/api/jupyter/profiles/${id}`, { method: "DELETE" });
      forgetJupyterProfile(workspaceId, id);
      refresh();
    },
    error: state?.workspaceId === workspaceId ? state.error : undefined,
    refresh,
  };
}
