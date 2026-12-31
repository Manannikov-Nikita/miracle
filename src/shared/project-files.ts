export type ProjectDocumentKind = "query" | "board" | "presentation";
export function projectDocumentFileKind(
  path: string,
): "board" | "presentation" | undefined {
  const lower = path.toLowerCase();
  if (lower.endsWith(".board.json")) return "board";
  if (lower.endsWith(".presentation.json")) return "presentation";
}
export type ProjectFolderKind = ProjectDocumentKind | "notebook";
export type ProjectDocumentFolders = Record<ProjectFolderKind, string>;
export interface ProjectDocumentRef {
  kind: ProjectDocumentKind;
  id: string;
}

export interface ProjectTreeEntry {
  path: string;
  name: string;
  kind: "directory" | "file";
  size?: number;
  updatedAt?: string;
  document?: ProjectDocumentRef;
  folderKinds?: ProjectFolderKind[];
  /** A managed file or configured project document directory lives below this entry. */
  containsManagedDocuments?: boolean;
}

export interface ProjectTree {
  path: string;
  entries: ProjectTreeEntry[];
  truncated: boolean;
  notebookFolder?: string;
  notebookFolderShared?: boolean;
}

export interface ProjectTextFile {
  /** Shared SQL editor identity assigned by the project server. */
  editorId?: string;
  path: string;
  name: string;
  content: string;
  revision: string;
  size: number;
  updatedAt: string;
}

export interface SaveProjectFile {
  content: string;
  baseRevision: string;
}

export interface CreateProjectFile {
  directory: string;
  name: string;
}

export interface MoveProjectFile {
  path: string;
  directory: string;
  name?: string;
}

export interface DeleteProjectFile {
  path: string;
  /** Snapshot of the explorer entry when the user scheduled deletion. */
  expectedKind?: ProjectTreeEntry["kind"];
  expectedUpdatedAt?: string;
}

export interface ProjectFileDeletion {
  path: string;
}

export interface ProjectFileMove {
  from: string;
  path: string;
  name: string;
}

export const MAX_PROJECT_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_SQL_FILE_CHARACTERS = 1_000_000;
