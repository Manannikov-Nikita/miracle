export const workspaceFrameReattached = "miracle:workspace-frame-reattached";

/** Reparent a pane or document while retaining its React portal. */
export function moveWorkspaceMount(mount: HTMLElement, parent: HTMLElement) {
  if (mount.parentNode === parent) return;
  if (
    mount.isConnected &&
    parent.isConnected &&
    "moveBefore" in parent &&
    typeof parent.moveBefore === "function"
  ) {
    parent.moveBefore(mount, null);
    return;
  }
  // React can remove a split's old container before the new one is ready.
  // Unlike moveBefore, append recreates each iframe's browsing context.
  parent.append(mount);
  const view = parent.ownerDocument.defaultView;
  if (!view) return;
  for (const frame of mount.querySelectorAll("iframe"))
    frame.dispatchEvent(new view.Event(workspaceFrameReattached));
}
