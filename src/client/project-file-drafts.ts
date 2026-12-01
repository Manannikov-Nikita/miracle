import { recoveryFileKey } from "./agents/editor-recovery";
import type {
  DeleteProjectFile,
  MoveProjectFile,
  ProjectFileDeletion,
  ProjectFileMove,
  ProjectTextFile,
} from "../shared/project-files";

export type ProjectFileMover = (
  input: MoveProjectFile,
) => Promise<ProjectFileMove>;

export type ProjectFileDeleter = (
  input: DeleteProjectFile,
) => Promise<ProjectFileDeletion>;

export interface ProjectFileDraft extends ProjectTextFile {
  id: string;
  savedContent: string;
  deleted?: boolean;
}

export const isSqlProjectFile = (path: string) => /\.sql$/i.test(path);

export function projectPathContains(parent: string, path: string): boolean {
  return path === parent || path.startsWith(`${parent}/`);
}

export function projectPathsOverlap(first: string, second: string): boolean {
  return (
    projectPathContains(first, second) || projectPathContains(second, first)
  );
}

export const editorModelPath = (workspaceId: string, id: string) =>
  `miracle-query://${workspaceId}/${encodeURIComponent(id)}.sql`;

export function projectDraftContent(
  file: ProjectFileDraft,
  tabs: readonly { id: string; sql: string }[],
): string {
  return isSqlProjectFile(file.path)
    ? (tabs.find((tab) => tab.id === file.id)?.sql ?? file.content)
    : file.content;
}

export function fileLanguage(path: string): string {
  const name = path.split("/").pop()!.toLowerCase();
  if (name === "dockerfile" || name.startsWith("dockerfile."))
    return "dockerfile";
  if (/^(\.env|\.gitignore|\.dockerignore|\.editorconfig)(\.|$)/.test(name))
    return "ini";
  const extension = name.split(".").pop()!;
  return (
    (
      {
        md: "markdown",
        markdown: "markdown",
        mdx: "mdx",
        json: "json",
        jsonc: "json",
        jsonl: "json",
        ipynb: "json",
        yaml: "yaml",
        yml: "yaml",
        toml: "ini",
        ini: "ini",
        conf: "ini",
        cfg: "ini",
        js: "javascript",
        jsx: "javascript",
        mjs: "javascript",
        cjs: "javascript",
        ts: "typescript",
        tsx: "typescript",
        mts: "typescript",
        cts: "typescript",
        py: "python",
        pyw: "python",
        r: "r",
        sh: "shell",
        bash: "shell",
        zsh: "shell",
        css: "css",
        scss: "scss",
        less: "less",
        html: "html",
        htm: "html",
        xml: "xml",
        svg: "xml",
        graphql: "graphql",
        gql: "graphql",
        go: "go",
        rs: "rust",
        java: "java",
        c: "cpp",
        h: "cpp",
        cpp: "cpp",
        hpp: "cpp",
        cs: "csharp",
        rb: "ruby",
        php: "php",
        sql: "sql",
        proto: "protobuf",
        kt: "kotlin",
        swift: "swift",
        lua: "lua",
        tf: "hcl",
        hcl: "hcl",
      } as Record<string, string>
    )[extension] || "plaintext"
  );
}

export function loadProjectFileDrafts(workspaceId: string): ProjectFileDraft[] {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(recoveryFileKey(workspaceId)) || "[]",
    );
    if (!Array.isArray(value)) return [];
    return value.filter(
      (file): file is ProjectFileDraft =>
        file &&
        (file.deleted === undefined || typeof file.deleted === "boolean") &&
        ["id", "path", "name", "content", "savedContent", "revision"].every(
          (key) => typeof file[key] === "string",
        ),
    );
  } catch {
    return [];
  }
}
