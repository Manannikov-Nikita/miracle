import { useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Keep CodeMirror/Monaco, cell selection and scroll state mounted when a tab moves. */
export function WorkspaceDocumentBody({
  host,
  active,
  windowId,
  children,
}: {
  host: HTMLElement | null;
  active: boolean;
  windowId?: string;
  children: ReactNode;
}) {
  const [mount] = useState(() => {
    const element = document.createElement("div");
    element.className = "workspace-document-body";
    return element;
  });
  useLayoutEffect(() => {
    if (host && mount.parentNode !== host) {
      // moveBefore preserves browser focus and input selection across connected parents.
      if (
        mount.isConnected &&
        host.isConnected &&
        "moveBefore" in host &&
        typeof host.moveBefore === "function"
      ) {
        host.moveBefore(mount, null);
      } else {
        host.append(mount);
      }
    }
  }, [mount, host]);
  useLayoutEffect(() => {
    if (windowId) mount.dataset.agentWindow = windowId;
    else delete mount.dataset.agentWindow;
    mount.hidden = !active;
    mount.inert = !active;
  }, [mount, active, windowId]);
  useLayoutEffect(() => () => mount.remove(), [mount]);
  return createPortal(children, mount);
}
