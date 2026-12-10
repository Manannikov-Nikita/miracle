import type { LocalSession } from "./api";

export function workspaceStorageId({ workspaceId, workspaceBinding }: LocalSession) {
  if (!workspaceId) return workspaceId;
  const key = `miracle:workspace-storage:${workspaceId}`;
  try {
    const original = localStorage.getItem(key);
    if (!original) {
      // The first verified workspace can read drafts saved by older versions.
      if (workspaceBinding) localStorage.setItem(key, workspaceBinding);
      return workspaceId;
    }
    if (original === workspaceBinding) return workspaceId;
  } catch {
    // Keep distinct bindings isolated if the legacy namespace cannot be claimed.
  }
  return `${workspaceId}.${workspaceBinding ?? "unverified"}`;
}
