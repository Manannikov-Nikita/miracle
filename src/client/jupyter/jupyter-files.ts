import type { JupyterFileTarget } from "../../shared/jupyter";
import { connectionPath } from "./useJupyterConnection";

export function jupyterFileUrl(target: JupyterFileTarget, action = "") {
  return (
    connectionPath(target.connectionId) +
    "/files" +
    action +
    "?" +
    new URLSearchParams({ path: target.path })
  );
}
