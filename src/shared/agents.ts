import type { DateRangeOptions } from "./date-batch.js";
import type { AgentContextSnapshot, AgentTokenDetails } from "./agent-context.js";
import type { AgentWalkthrough } from "./agent-walkthrough.js";
import type {
  AgentQuestionRequest,
  AgentSubagent,
} from "./agent-interactions.js";

export type AgentProvider = "codex" | "claude";
export type AgentAuthStatus = "signed-in" | "signed-out" | "unknown";
export interface AgentProviderInfo {
  provider: AgentProvider;
  command: string;
  status: AgentAuthStatus | "missing";
  version?: string;
}
export interface AgentLauncher {
  command: string;
  provider?: AgentProvider;
  source: "path" | "alias" | "history";
  alias?: string;
}
export const AGENT_IMAGE_MAX_COUNT = 4;
export const AGENT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const AGENT_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;
export type AgentImageMimeType = (typeof AGENT_IMAGE_MIME_TYPES)[number];
export interface AgentImageInput {
  name: string;
  mimeType: AgentImageMimeType;
  dataUrl: string;
}
export interface AgentImageAttachment {
  id: string;
  name: string;
  mimeType: AgentImageMimeType;
  size: number;
  url: string;
}
export interface ProjectContext {
  workspaceId: string;
  instanceId: string;
  projectRoot: string;
  dataDir: string;
}
export type AgentMcpServer = { name: string; enabled: boolean } & (
  | { type: "http"; url: string; tokenEnv?: string }
  | { type: "stdio"; command: string; env?: string[] }
);
export interface AgentMcpSettings {
  servers: AgentMcpServer[];
  disabled: string[];
  exclusive?: boolean;
}
export interface AgentMcpSource {
  name: string;
  enabled: boolean;
  type: "http" | "stdio" | "sse" | "other";
}
/** Review metadata only. Never return file contents or hook commands. */
export interface ClaudeProjectReview {
  revision: string;
  files: { path: string; hooks: string[] }[];
  links?: { path: string; target: string }[];
  error?: string;
}
export interface ClaudeProjectTrust extends ClaudeProjectReview {
  root: string;
  trusted: boolean;
}
export interface AgentProfile {
  id: string;
  name: string;
  provider: AgentProvider;
  command: string;
  mcpSettings?: AgentMcpSettings;
  allowClaudeHooks?: boolean;
  claudeProjectRevision?: string;
  trusted: boolean;
  createdAt: string;
}
export interface AgentModelSettings {
  model?: string;
  reasoningEffort?: string;
  economical?: boolean;
}
export interface AgentModelInfo {
  id: string;
  name: string;
  description?: string;
  reasoningEfforts: { id: string; name?: string; description?: string }[];
  defaultReasoningEffort?: string;
}
export interface AgentModelCatalog {
  models: AgentModelInfo[];
  defaultModel?: string;
  defaultReasoningEffort?: string;
}
export const agentPermissionModes = ["manual", "auto", "full"] as const;
export type AgentPermissionMode = (typeof agentPermissionModes)[number];
export interface AgentChat {
  id: string;
  title: string;
  profileId: string;
  provider: AgentProvider;
  permissionMode?: AgentPermissionMode;
  modelSettings?: AgentModelSettings;
  createdAt: string;
  updatedAt: string;
}
export type AgentTurnStatus =
  "running" | "waiting" | "completed" | "cancelled" | "failed" | "interrupted";
export interface AgentNotebookReference {
  connectionId: string;
  path: string;
}
export interface AgentNotebookCell {
  id: string;
  index: number;
}
export const sameAgentNotebook = (a: AgentNotebookReference, b: AgentNotebookReference) =>
  a.connectionId === b.connectionId && a.path === b.path;
export interface AgentTargetContext {
  comments?: import("./agent-comments.js").AgentComment[];
  browserViewId?: string;
  jupyterNotebook?: AgentNotebookReference & { cell?: AgentNotebookCell };
  jupyterNotebooks?: AgentNotebookReference[];
  editorDocumentId?: string;
  boardId?: string;
  slideId?: string;
  selection?: string;
  filePaths?: string[];
  boardNodes?: { id: string; title: string }[];
  boardEdges?: { id: string; label: string }[];
}
export interface AgentSpendRow extends AgentTokenDetails {
  name: string;
  subagentId?: string;
  model?: string;
  partial: boolean;
  elapsedMs?: number;
}
export interface AgentSpend {
  provider: AgentProvider;
  rows: AgentSpendRow[];
  launches: number;
  restarts: number;
  partial: boolean;
}
export interface AgentTurn {
  usage?: AgentSpend;
  activitySummary?: { count: number; hasFailures: boolean; subagentCount?: number };
  id: string;
  chatId: string;
  status: AgentTurnStatus;
  context: AgentTargetContext;
  error?: string;
  createdAt: string;
  finishedAt?: string;
}
export type AgentWidget = import("./markdown-result.js").MarkdownResult | import("./inline-widget.js").InlineWidget;
export interface AgentMessage {
  id: string;
  chatId: string;
  turnId?: string;
  role: "user" | "assistant" | "action" | "system" | "approval" | "question" | "walkthrough";
  content: string;
  details?: Record<string, unknown> & {
    widget?: AgentWidget;
    question?: AgentQuestionRequest;
    walkthrough?: AgentWalkthrough;
    subagent?: AgentSubagent;
    contextUsage?: AgentContextSnapshot | null;
  };
  createdAt: string;
}
export interface AgentConversation {
  chat: AgentChat;
  messages: AgentMessage[];
  turns: AgentTurn[];
  /** Opaque row boundary, only supplied by the paged UI endpoint. */
  earlierThan?: number;
}
export interface AgentTextDelta {
  id: string;
  chatId: string;
  offset: number;
  text: string;
}

/** UTF-16 offsets match the strings on both sides of the event stream. */
export function appendAgentText(content: string, delta: AgentTextDelta): string | undefined {
  if (!Number.isSafeInteger(delta.offset) || delta.offset < 0 ||
      typeof delta.text !== "string" || delta.offset > content.length) return;
  if (delta.offset === content.length) return content + delta.text;
  if (content.startsWith(delta.text, delta.offset)) return content;
  // An overlap or gap means our snapshot and the stream disagree.
  return undefined;
}
export interface ProjectEvent {
  id: number;
  type: string;
  entityId?: string;
  data: unknown;
}
export interface BoardSqlSource {
  kind: "board" | "presentation";
  boardId: string;
  nodeId: string;
  /** Previous snapshot guards against replacing a card changed elsewhere. */
  resultSetId: string;
}

export interface EditorDocument {
  /** Project-relative SQL file for an editor that writes through to its saved query. */
  projectPath?: string;
  boardSource?: BoardSqlSource;
  id: string;
  name: string;
  sql: string;
  connectionId: string;
  database?: string;
  catalog?: string;
  schema?: string;
  queryId?: string;
  queryRevision?: number;
  resultSetId?: string;
  runId?: string;
  dateRange?: DateRangeOptions;
  revision: number;
  updatedAt: string;
}
