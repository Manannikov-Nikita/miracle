import { api } from "./api";
import { connectionPath } from "./jupyter/useJupyterConnection";

export type WikiFile = { scope: "jupyter" | "project"; path: string };
export type WikiLocation = { path: string; connectionId?: string; scope?: WikiFile["scope"] };
export interface MarkdownFileLinks {
  location: WikiLocation;
  open: (target: string) => void;
}

const sourceScope = (location: WikiLocation) =>
  location.scope ?? (location.connectionId ? "jupyter" : "project");
const byPath = new Intl.Collator("ru", { numeric: true });
const fold = (text: string) => text.normalize("NFC").toLocaleLowerCase();
const directory = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
export const wikiName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const stem = (name: string) => name.replace(/\.(?:(?:board|presentation)\.json|[^./]+)$/i, "");

function validPath(path: string) {
  return path.length <= 4096 && path === path.trim() &&
    !/[\\\x00-\x1f\x7f\[\]|\uD800-\uDFFF]/u.test(path) &&
    !/^[a-z][a-z\d+.-]*:/i.test(path) &&
    path.split("/").every(part => part && !part.startsWith("."));
}

// Keep links portable between connections. The Jupyter root and the project
// root can be different machines, even when both contain the same path.
export function wikiTarget(file: WikiFile, location: WikiLocation) {
  const sameSource = file.scope === sourceScope(location);
  if (sameSource && directory(file.path) === directory(location.path))
    return "./" + wikiName(file.path);
  if (file.scope === "project" && file.path.includes("/")) return file.path;
  return (sameSource ? "/" : file.scope + ":") + file.path;
}

function parseTarget(text: string, location: WikiLocation) {
  if (/^project:/i.test(text))
    return { scope: "project" as const, path: text.slice("project:".length) };
  if (/^jupyter:/i.test(text))
    return { scope: "jupyter" as const, path: text.slice("jupyter:".length) };
  const scope = sourceScope(location);
  if (text.startsWith("/")) return { scope, path: text.slice(1) };
  if (/^\.\.?\//.test(text)) {
    let parent = directory(location.path);
    while (text.startsWith("../")) {
      if (!parent) return;
      parent = directory(parent.slice(0, -1));
      text = text.slice(3);
    }
    return { scope, path: parent + text.replace(/^\.\//, "") };
  }
  return { path: text, scope: undefined };
}

function searchTarget(location: WikiLocation, query: string) {
  const parsed = parseTarget(query.trim(), location);
  if (!parsed || (parsed.path && !validPath(parsed.path.replace(/\/$/, "")))) return;
  return { scope: parsed.scope, needle: fold(parsed.path) };
}

export function filterWikiFiles(location: WikiLocation, query: string, files: WikiFile[]) {
  const parsed = searchTarget(location, query);
  if (!parsed) return [];
  const { scope, needle } = parsed;
  const source = sourceScope(location);
  const parent = directory(location.path);
  const seen = new Set<string>();
  const priority = (file: WikiFile) => {
    const name = fold(wikiName(file.path));
    const rank = name === needle || fold(file.path) === needle ? 0
      : stem(name) === needle ? 1 : name.startsWith(needle) ? 2 : 3;
    const sibling = file.scope === source && directory(file.path) === parent;
    return rank * 3 + (sibling ? 0 : file.scope === "project" ? 1 : 2);
  };
  return files.filter(file => {
    if (scope && file.scope !== scope) return false;
    if (file.scope === "jupyter" && !location.connectionId) return false;
    if (file.scope === source && file.path === location.path) return false;
    if (!validPath(file.path) || !fold(file.path).includes(needle)) return false;
    // Notebooks have a Jupyter editor. Binary project files can't be opened as text.
    if (file.scope === "project" && /\.(?:ipynb|parquet|sqlite3?|duckdb|db|png|jpe?g|gif|webp|pdf|zip|jar)$/i.test(file.path)) return false;
    const key = file.scope + ":" + file.path;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => priority(a) - priority(b) || byPath.compare(a.path, b.path));
}

export async function searchWikiFiles(
  location: WikiLocation,
  query: string,
  signal: AbortSignal,
  options: { scope?: WikiFile["scope"]; onPartial?: (files: WikiFile[]) => void } = {},
) {
  signal.throwIfAborted();
  const parsed = searchTarget(location, query);
  if (!parsed) return { files: [], incomplete: false };
  const q = parsed.needle.slice(0, 200).replace(/[\uD800-\uDBFF]$/, "");
  const files: WikiFile[] = [];
  let incomplete = false;
  const requests: { scope: WikiFile["scope"]; url: string }[] = [];
  if (options.scope !== "jupyter" && parsed.scope !== "jupyter")
    requests.push({ scope: "project", url: "/api/project/files?explorer=1&q=" + encodeURIComponent(q) });
  if (options.scope !== "project" && parsed.scope !== "project" && location.connectionId) {
    const params = new URLSearchParams({ q, filesOnly: "1" });
    if (sourceScope(location) === "jupyter") params.set("excludePath", location.path);
    requests.push({ scope: "jupyter", url: connectionPath(location.connectionId) + "/search?" + params });
  }
  let pending = requests.length;
  const pages = await Promise.allSettled(requests.map(async ({ scope, url }) => {
    const page = await api<{ files: string[]; truncated?: boolean; incomplete?: boolean }>(url, { signal });
    signal.throwIfAborted();
    incomplete ||= !!page.incomplete || !!page.truncated;
    for (const path of page.files) files.push({ scope, path });
    if (--pending && files.length) options.onPartial?.(filterWikiFiles(location, query, files));
  }));
  signal.throwIfAborted();
  return {
    files: filterWikiFiles(location, query, files),
    incomplete: incomplete || pages.some(page => page.status === "rejected"),
  };
}

export async function resolveWikiFile(location: WikiLocation, target: string, signal: AbortSignal): Promise<WikiFile> {
  signal.throwIfAborted();
  const parsed = parseTarget(target.trim(), location);
  if (!parsed || !validPath(parsed.path))
    throw new Error("Укажите путь к файлу внутри проекта или Jupyter.");
  const { path } = parsed;
  const notebook = /\.ipynb$/i.test(path);
  let scope = parsed.scope;
  if (!scope && path.includes("/")) scope = notebook ? "jupyter" : "project";
  if (!location.connectionId && (scope === "jupyter" || (!scope && notebook)))
    throw new Error("Для перехода по ссылке подключитесь к Jupyter.");
  if (scope && wikiName(path).includes(".")) return { scope, path };

  // An extensionless path still identifies its directory. Only a bare name
  // can match another folder. In a project prefer local files even when a
  // Jupyter connection happens to be active.
  const needle = fold(path);
  const source = sourceScope(location);
  let queries = [path];
  if (scope) queries = [scope + ":" + path];
  else if (notebook) queries = ["jupyter:" + path];
  else if (source === "project" && location.connectionId)
    queries = ["project:" + path, "jupyter:" + path];
  const name = (file: WikiFile) => fold(scope ? file.path : wikiName(file.path));
  for (const query of queries) {
    const { files, incomplete } = await searchWikiFiles(location, query, signal);
    const exact = files.filter(file => name(file) === needle);
    const matches = exact.length ? exact : files.filter(file => stem(name(file)) === needle);
    const siblings = matches.filter(file => file.scope === source &&
      directory(file.path) === directory(location.path));
    const candidates = siblings.length ? siblings : matches;
    if (candidates.length === 1 && (!incomplete || (siblings.length && exact.length))) return candidates[0];
    if (candidates.length > 1)
      throw new Error("Есть несколько файлов с таким именем. Выберите путь из подсказок после «[[».");
    if (incomplete) throw new Error("Поиск ограничен. Укажите полный путь к файлу.");
  }
  throw new Error("Файл «" + target + "» не найден. Проверьте ссылку.");
}
