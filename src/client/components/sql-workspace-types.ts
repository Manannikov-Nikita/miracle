import type {
  Connection,
  QuerySource,
  QueryRun,
  QueryDocument,
} from "../../shared/types";
import type { ProjectTextFile } from "../../shared/project-files";
import type { TextSearchNavigationRequest } from "../../shared/workspace-search";
import type { MetadataStore } from "../metadata-store";
import type { MarkdownFileLinks } from "../wiki-files";
import type {
  ProjectFileMover,
  ProjectFileDeleter,
} from "../project-file-drafts";
import type { ProjectGitEditorState } from "../git/ProjectGitButton";
import type { SqlWorkspaceColumns, SqlColumnId } from "./sql-column-layout";
import type { EditorLinkNavigation } from "./text-editor-reveal";

export interface SqlSourceRequest {
  source: QuerySource;
  name?: string;
  run?: QueryRun;
  boardSource?: import("../../shared/agents").BoardSqlSource;
}
export type SqlExplorerTarget =
  { file: ProjectTextFile } | { queryId: string } | { source: QuerySource };
export interface SqlExplorerEditor {
  windows(): Array<{ id: string; name: string; kind: "sql" | "markdown" | "file"; path?: string; queryId?: string; deleted?: boolean; column: SqlColumnId; selectedLine?: number }>;
  select(id: string, column: SqlColumnId, focus?: boolean): boolean;
  place(id: string, column: SqlColumnId): boolean;
  active(column: SqlColumnId): string | undefined;
  open(
    target: SqlExplorerTarget,
    column: SqlColumnId,
    signal?: AbortSignal,
    replaceId?: string,
  ): Promise<string | undefined>;
  close(
    id: string,
    column: SqlColumnId,
    replacementId?: string,
    signal?: AbortSignal,
    onlyClean?: boolean,
  ): Promise<boolean>;
}
export interface SqlWorkspaceProps {
  fileWikiLinks?: (path: string, column: SqlColumnId) => MarkdownFileLinks;
  onExplorerEditorChange?: (editor: SqlExplorerEditor | null) => void;
  columns?: SqlWorkspaceColumns;
  workspaceId: string;
  visible?: boolean;
  connections: Connection[];
  activeConnectionId: string;
  onConnectionChange: (id: string) => void;
  metadata: MetadataStore;
  createQueryRequest?: { id: string; column: SqlColumnId; onOpen?: () => void };
  onCreateQueryConsumed?: (requestId: string) => void;
  sourceToOpen?: SqlSourceRequest | null;
  savedToOpen?: QueryDocument | null;
  fileToOpen?: ProjectTextFile | null;
  fileTargetColumn?: SqlColumnId;
  savedTargetColumn?: SqlColumnId;
  searchNavigation?: TextSearchNavigationRequest | null;
  linkNavigation?: EditorLinkNavigation;
  onSearchNavigationConsumed?: (requestId: string) => void;
  onFileConsumed?: () => void;
  onProjectFileSaved?: () => void;
  onFileClosed?: (path: string, queryId?: string) => void;
  onFileMoverChange?: (move: ProjectFileMover | null) => void;
  onFileDeleterChange?: (remove: ProjectFileDeleter | null) => void;
  onGitEditorStateChange?: (state: ProjectGitEditorState | null) => void;
  onSourceConsumed: () => void;
  onSavedConsumed: () => void;
  onQueriesChanged: () => void;
  resultCanvases?: import("../canvas-tabs").CanvasTab[];
  onNotify: (m: string, t?: "error" | "success" | "info", context?: "query", queryTabId?: string) => void;
  onQueryVisible?: (tabId: string) => void;
  onOpenConnections: () => void;
  onMaximize: (column?: SqlColumnId) => void;
  onCollapse: (column?: SqlColumnId) => void;
}
