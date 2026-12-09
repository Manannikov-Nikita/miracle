export interface JupyterConnectionInput {
  sshHost: string;
  sshPort?: number;
  baseUrl: string;
  token?: string;
}

export interface JupyterProfile extends Omit<JupyterConnectionInput, "token"> {
  id: string;
  name: string;
  hasToken: boolean;
}

export interface JupyterKernelSpec {
  name: string;
  displayName: string;
}

export interface JupyterConnection {
  id: string;
  /** Durable identity of a saved profile's current destination and credentials. */
  profileScope?: string;
  /** Opaque project-runtime identity shared by connections to the same remote files. */
  fileScope: string;
  kernels: JupyterKernelSpec[];
}

// Jedi inserts the assignment as part of a keyword-argument completion, even
// on kernels that omit the optional IPython type metadata.
export function isJupyterKeywordArgument(text: string) {
  return /^[\p{ID_Start}_][\p{ID_Continue}]*=$/u.test(text);
}

export interface JupyterCompletionItem {
  text: string;
  type?: string;
  signature?: string;
}

export interface JupyterCompletion {
  matches: string[];
  cursorStart: number;
  cursorEnd: number;
  items?: JupyterCompletionItem[];
}

export interface JupyterInspection {
  /** Plain text supplied by the kernel for the object at the cursor. */
  text: string | null;
}

export interface JupyterExecution {
  status?: "ok" | "error";
  executionCount: number | null;
  outputs: unknown[];
}
export interface JupyterCellExecution extends JupyterExecution {
  cellId: string;
  previousCellId: string;
  previousLastModified: string;
  lastModified: string;
  source: string;
  persisted: boolean;
}

export function jupyterExecutionFailed(result: JupyterExecution): boolean {
  return (
    result.status === "error" ||
    result.outputs.some(
      (output) =>
        typeof output === "object" &&
        output !== null &&
        "output_type" in output &&
        output.output_type === "error",
    )
  );
}

// Keep notebook metadata, attachments and extension fields when editing a cell.
export interface JupyterCell {
  [field: string]: unknown;
  id?: string;
  cell_type: string;
  source: string | string[];
  metadata: Record<string, unknown>;
  execution_count?: number | null;
  outputs?: unknown[];
}

export interface JupyterNotebook {
  [field: string]: unknown;
  nbformat: number;
  nbformat_minor: number;
  metadata: Record<string, unknown> & {
    kernelspec?: Record<string, unknown> & { name?: string };
  };
  cells: JupyterCell[];
}

export interface JupyterNotebookChange {
  path: string;
  lastModified?: string;
  previousPath?: string;
  previousLastModified?: string;
  created?: boolean;
  deleted?: boolean;
}

export interface JupyterNotebookRename {
  path: string;
  name: string;
  lastModified: string;
  previousPath: string;
  previousLastModified: string;
}

export interface JupyterEntry {
  path: string;
  name: string;
  type: "directory" | "notebook" | "file";
  last_modified?: string;
  writable?: boolean;
}

export interface JupyterFileTarget {
  connectionId: string;
  path: string;
}

export type JupyterFileDocument = {
  path: string;
  name: string;
  size: number | null;
  lastModified: string;
} & (
  | { kind: "text"; content: string; writable: boolean }
  | { kind: "binary"; imagePreview?: string }
  | { kind: "large" }
);

export const MAX_JUPYTER_TEXT_FILE_BYTES = 2 * 1024 * 1024;

export interface JupyterNotebookModel extends JupyterEntry {
  type: "notebook";
  content: JupyterNotebook;
  last_modified: string;
  writable?: boolean;
}

export interface AgentCellExecutionState {
  connectionId: string;
  path: string;
  mutationId: string;
  cellIndex?: number;
  cellId?: string;
  status: "queued" | "running";
  phase: "preparing" | "waiting" | "connecting" | "executing" | "saving";
  startedAt: number;
  lastActivityAt: number;
  lastKernelMessage?: string;
}
