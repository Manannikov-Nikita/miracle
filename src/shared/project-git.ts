export interface GitFile {
  path: string;
  originalPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  conflicted: boolean;
}

export interface GitStatus {
  state: "ready" | "not_repository" | "unavailable";
  message?: string;
  projectRoot: string;
  root?: string;
  branch: string | null;
  head: string | null;
  detached: boolean;
  unborn: boolean;
  branches: { name: string; current: boolean; occupied?: boolean }[];
  files: GitFile[];
  counts: {
    staged: number;
    unstaged: number;
    untracked: number;
    conflicted: number;
  };
  revision: string;
  canMutate: boolean;
  mutationBlockedReason?: string;
}

export interface GitDiff {
  path: string;
  patch: string;
  truncated: boolean;
  binary: boolean;
  revision: string;
}

/** Read-only rail indicator. Untracked directories can be a single entry. */
export type GitSummary = Pick<GitStatus, "state" | "root" | "branch" | "head" | "message"> & {
  fileCount: number;
  grouped: boolean;
};

export interface AgentPrPreview {
  agents: { chatId: string; title: string }[];
  chatId?: string;
  busy: boolean;
  base: string;
  head: string;
  branch: string;
  files: string[];
  locked: number;
  excluded: number;
  remotes: { id: string; name: string; label: string }[];
  revision: string;
}

export interface AgentPrResult {
  sha: string;
  branch: string;
  pushed: boolean;
  prUrl?: string;
  warning?: string;
}
