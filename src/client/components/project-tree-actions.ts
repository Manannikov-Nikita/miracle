import {
  MAX_PROJECT_FILE_BYTES,
  projectDocumentFileKind,
  type ProjectTreeEntry,
} from "../../shared/project-files";
import { api, type ApiRequestError } from "../api";

export type FileClipboard = {
  action: "copy" | "cut";
  entries: ProjectTreeEntry[];
};

export type ExplorerFile =
  { path: string; remote?: boolean } | { documentId: string };

export const parentPath = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf("/")));

export const within = (path: string, root: string) =>
  path === root || path.startsWith(root + "/");

export function ancestors(directory: string) {
  return directory
    .split("/")
    .filter(Boolean)
    .map((_, index, parts) => parts.slice(0, index + 1).join("/"));
}

export function nameEnd({ name, kind }: ProjectTreeEntry) {
  if (kind === "directory") return name.length;
  const suffix = projectDocumentFileKind(name);
  const end = suffix
    ? name.length - (suffix.length + ".json".length + 1)
    : name.lastIndexOf(".");
  return end > 0 ? end : name.length;
}

export function canCopy(entry: ProjectTreeEntry) {
  return (
    entry.kind === "file" &&
    !projectDocumentFileKind(entry.path) &&
    !/\.(parquet|zip|gz|png|jpe?g|gif|webp|pdf|xlsx?|pptx?|docx?|duckdb|sqlite3?)$/i.test(
      entry.name,
    ) &&
    (entry.size === undefined || entry.size <= MAX_PROJECT_FILE_BYTES)
  );
}

// A selected parent already carries all of its children in a move or deletion.
export function topLevelEntries(entries: ProjectTreeEntry[]) {
  const parents = new Set(
    entries
      .filter((item) => item.kind === "directory")
      .map((item) => item.path),
  );
  return parents.size
    ? entries.filter(
        (entry) =>
          !ancestors(parentPath(entry.path)).some((path) => parents.has(path)),
      )
    : entries;
}

export function canPaste(clipboard: FileClipboard, directory: string) {
  return (
    clipboard.action === "copy" ||
    (clipboard.entries.every((entry) => !within(directory, entry.path)) &&
      clipboard.entries.some((entry) => parentPath(entry.path) !== directory))
  );
}

export async function copyFile(
  entry: ProjectTreeEntry,
  directory: string,
  occupied: Set<string>,
) {
  const end = nameEnd(entry);
  const stem = entry.name.slice(0, end);
  const suffix = entry.name.slice(end);
  let attempt = directory === parentPath(entry.path) ? 1 : 0;
  // Skip known conflicts locally, but let exclusive creation arbitrate races.
  for (let retries = 0; retries < 20;) {
    const name =
      attempt === 0
        ? entry.name
        : stem + " (копия" + (attempt > 1 ? " " + attempt : "") + ")" + suffix;
    attempt++;
    if (occupied.has(name)) continue;
    try {
      const file = await api<{ path: string; name: string }>(
        "/api/project/file/copy",
        {
          method: "POST",
          body: JSON.stringify({ path: entry.path, directory, name }),
        },
      );
      occupied.add(file.name);
      return file;
    } catch (error) {
      if ((error as ApiRequestError).code !== "FILE_ALREADY_EXISTS")
        throw error;
      occupied.add(name);
      retries++;
    }
  }
  throw new Error("Не удалось подобрать свободное имя для копии.");
}

export function treeRows(tree: HTMLElement) {
  return [
    ...tree.querySelectorAll<HTMLButtonElement>(
      'button[role="treeitem"]:not(:disabled)',
    ),
  ];
}

export function openTreeMenu(target: HTMLElement) {
  const bounds = target.getBoundingClientRect();
  target.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: bounds.left + Math.min(120, bounds.width / 2),
      clientY: bounds.top + 16,
    }),
  );
}
