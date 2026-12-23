import type { ProjectDocumentFolders, ProjectTextFile } from "../../shared/project-files";
import { normalizeSearchText, type SearchResult } from "../../shared/workspace-search";
import { api } from "../api";

const formats = [
  { group: "sql", label: "SQL-файл", suffix: ".sql", folder: "query" },
  { group: "markdown", label: "Markdown", suffix: ".md" },
  { group: "boards", label: "Доска", suffix: ".board.json", folder: "board" },
  { group: "presentations", label: "Презентация", suffix: ".presentation.json", folder: "presentation" },
  { group: "files", label: "Текстовый файл", suffix: ".txt" },
] as const;

// A hit in another document's body or a longer filename doesn't occupy this name.
export function matchesFileName(query: string, result: SearchResult) {
  const search = normalizeSearchText(query);
  const path = "path" in result.target ? result.target.path : result.subtitle;
  const names = search.includes("/") ? [path] : [result.title, path.split("/").at(-1)!];
  return names.some(value => {
    const name = normalizeSearchText(value);
    return name === search || formats.some(({ suffix }) => name === search + suffix);
  });
}

export function newFileChoices(query: string) {
  const slash = query.lastIndexOf("/");
  const directory = query.slice(0, Math.max(0, slash));
  const parts = query.split("/");
  if (parts.some(part => !part.trim() || part === "." || part === ".." ||
      /[\\\u0000-\u001f\u007f<>:"|?*]/.test(part))) return [];
  const input = parts.at(-1)!;
  const format = formats.find(({ suffix }) => input.toLowerCase().endsWith(suffix));
  const stem = format ? input.slice(0, -format.suffix.length) : input;
  if (!stem.trim()) return [];
  const custom = !format && /\.[a-z][a-z0-9]{0,10}$/i.test(input);
  const preferred = format?.group ?? (custom ? "files" : "sql");
  return formats.map(type => {
    const raw = custom && type.group === "files";
    const name = raw || type === format ? input : stem + type.suffix;
    return {
      key: "create:" + type.group,
      group: type.group,
      title: raw ? "Файл" : type.label,
      subtitle: directory ? directory + "/" + name : name,
      newFile: { name, directory, folder: "folder" in type ? type.folder : undefined },
    };
  }).sort((a, b) => Number(b.group === preferred) - Number(a.group === preferred));
}

export type NewFileChoice = ReturnType<typeof newFileChoices>[number];

export async function createNamedFile({ newFile }: NewFileChoice, signal: AbortSignal) {
  const { directory, name, folder } = newFile;
  const target = directory || (folder
    ? (await api<ProjectDocumentFolders>("/api/project/document-folders", { signal }))[folder]
    : "");
  signal.throwIfAborted();
  return api<ProjectTextFile>("/api/project/file", {
    method: "POST",
    body: JSON.stringify({ directory: target, name, createParents: true }),
    signal,
  });
}
