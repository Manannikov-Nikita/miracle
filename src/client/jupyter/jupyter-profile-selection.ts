const key = (workspaceId: string) => "miracle:jupyter-profile:" + workspaceId;

export function lastJupyterProfile(workspaceId: string) {
  try {
    return localStorage.getItem(key(workspaceId));
  } catch {
    return null;
  }
}

export function rememberJupyterProfile(workspaceId: string, id: string) {
  try {
    localStorage.setItem(key(workspaceId), id);
  } catch {
    // The SSH session remains usable when browser storage is unavailable.
  }
}

export function forgetJupyterProfile(workspaceId: string, id: string) {
  try {
    if (lastJupyterProfile(workspaceId) === id)
      localStorage.removeItem(key(workspaceId));
  } catch {
    // Browser storage is optional.
  }
}
