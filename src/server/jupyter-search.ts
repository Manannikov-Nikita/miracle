import { setImmediate } from "node:timers/promises";
import { projectMemory } from "./memory-budget.js";
import { z } from "zod";
import {
  notebookCellResults,
  notebookNameResult,
} from "../shared/notebook-search.js";
import { prepareSearchQuery } from "../shared/search-relevance.js";
import { sourceText } from "../shared/notebook-cells.js";
import type {
  NotebookSearchTarget,
  SearchResult,
} from "../shared/workspace-search.js";
import { contentsPath, type JupyterTunnel } from "./jupyter-ssh.js";
import { problem } from "./project-store.js";

const MiB = 1024 * 1024;
const limits = {
  directories: 32,
  notebooks: 64,
  entries: 8192,
  cells: 4096,
  results: 40,
  parallel: 3,
  notebookBytes: 2 * MiB,
  totalBytes: 16 * MiB,
  milliseconds: 10_000,
};
const entryShape = z.object({
  name: z.string().min(1),
  path: z.string(),
  type: z.string(),
  size: z.number().nullable().optional(),
  last_modified: z.string().optional().catch(undefined),
});
const modelShape = z.object({
  path: z.string(),
  type: z.string(),
  content: z.unknown(),
  last_modified: z.string().optional(),
});
const notebookShape = z.object({ cells: z.array(z.unknown()) });
const cellShape = z.object({
  id: z.string().min(1).max(64).optional().catch(undefined),
  source: z.union([z.string(), z.array(z.string())]),
});

type SourceDocument = {
  path: string;
  last_modified: string;
  content: { cells: { id?: string; source: string }[] };
};

/** One cache per authenticated connection. The directory is always re-read.
 * Never retain rendered output, binary attachments or notebook metadata. */
export class NotebookSourceCache {
  private entries = new Map<string, { bytes: number; document: SourceDocument }>();
  private bytes = 0;
  private unsubscribe?: () => void;
  clear() {
    this.entries.clear();
    this.bytes = 0;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }
  invalidate(path: string) {
    const entry = this.entries.get(path);
    if (entry) {
      this.bytes -= entry.bytes;
      this.entries.delete(path);
    }
  }
  invalidateDirectory(path: string) {
    for (const key of this.entries.keys())
      if (key.startsWith(path + "/")) this.invalidate(key);
  }
  get(path: string, revision?: string) {
    if (projectMemory.pressure()) return;
    const entry = this.entries.get(path);
    if (!entry || !revision || entry.document.last_modified !== revision) return;
    this.entries.delete(path);
    this.entries.set(path, entry);
    return entry.document;
  }
  put(document: SourceDocument) {
    if (projectMemory.pressure()) return;
    this.invalidate(document.path);
    const bytes = 2 * document.path.length + document.content.cells.reduce(
      (size, cell) => size + 96 + 2 * (cell.source.length + (cell.id?.length ?? 0)), 0,
    );
    if (bytes > 2 * MiB) return;
    while (this.entries.size >= 64 || this.bytes + bytes > 2 * MiB)
      this.invalidate(this.entries.keys().next().value!);
    this.unsubscribe ??= projectMemory.onPressure(() => this.clear());
    this.entries.set(document.path, { document, bytes });
    this.bytes += bytes;
  }
}

export type JupyterSearchMode = "content" | "names" | "files";

export async function searchRemoteNotebooks(
  tunnel: JupyterTunnel,
  connectionId: string,
  host: string,
  query: string,
  directory: string,
  excludePath: string | undefined,
  signal: AbortSignal,
  mode: JupyterSearchMode = "content",
  cache?: NotebookSourceCache,
) {
  contentsPath(directory);
  if (excludePath) contentsPath(excludePath);
  const prepared = prepareSearchQuery(query);
  const items: SearchResult[] = [];
  const files: string[] = [];
  const needle = query.normalize("NFC").toLocaleLowerCase();
  let incomplete = false;
  const byteLimit = new AbortController();
  const stop = AbortSignal.any([
    signal,
    byteLimit.signal,
    AbortSignal.timeout(limits.milliseconds),
  ]);
  let bytes = 0,
    entries = 0,
    cells = 0;
  function onBytes(length: number) {
    bytes += length;
    if (bytes > limits.totalBytes) {
      byteLimit.abort();
      throw problem(413, "Достигнут предел размера поиска Jupyter.");
    }
  }
  function cancelled() {
    if (signal.aborted) throw problem(409, "Поиск отменён.");
    if (stop.aborted) incomplete = true;
    return stop.aborted;
  }
  async function load(path: string, type: "notebook" | "directory") {
    try {
      if (cancelled()) return;
      const model = modelShape.parse(
        await tunnel.json(contentsPath(path), "GET", undefined, {
          signal: stop,
          onBytes,
          maxBytes: type === "directory" ? MiB : limits.notebookBytes,
        }),
      );
      if (model.path !== path || model.type !== type)
        throw problem(422, "Jupyter вернул неверный тип или путь.");
      return model;
    } catch (error) {
      if (
        !cancelled() &&
        type === "directory" &&
        path === directory &&
        !(
          error instanceof Error &&
          "statusCode" in error &&
          error.statusCode === 413
        )
      )
        throw error;
      incomplete = true;
    }
  }
  const target = (path: string): NotebookSearchTarget => ({
    kind: "notebook",
    connectionId,
    path,
  });
  const ignored = (name: string) =>
    mode === "files" ? name.startsWith(".") : name === ".ipynb_checkpoints";
  const dirs = directory.split("/").some(ignored) ? [] : [directory];
  const notebooks: { path: string; name: string; last_modified?: string }[] = [];
  const seen = new Set(dirs);
  function add(result: SearchResult) {
    if (items.length < limits.results) items.push(result);
    else incomplete = true;
  }
  for (let offset = 0; offset < dirs.length && !cancelled();) {
    const batch = dirs.slice(offset, offset + limits.parallel);
    offset += batch.length;
    const listings = await Promise.all(
      batch.map((path) => load(path, "directory")),
    );
    for (const list of listings) {
      if (!list) continue;
      if (!Array.isArray(list.content)) {
        if (list.path === directory)
          throw problem(422, "Jupyter вернул некорректный каталог.");
        incomplete = true;
        continue;
      }
      for (const raw of list.content) {
        if (++entries > limits.entries) {
          incomplete = true;
          break;
        }
        if (entries % 256 === 0) {
          await setImmediate();
          if (cancelled()) break;
        }
        const parsed = entryShape.safeParse(raw);
        if (!parsed.success) {
          incomplete = true;
          continue;
        }
        const child = parsed.data;
        if (ignored(child.name) || child.path === excludePath)
          continue;
        if (
          child.path !== (list.path ? list.path + "/" : "") + child.name ||
          child.name.includes("/")
        ) {
          incomplete = true;
          continue;
        }
        if (seen.has(child.path)) continue;
        try {
          contentsPath(child.path);
        } catch {
          incomplete = true;
          continue;
        }
        seen.add(child.path);
        if (child.type === "directory") {
          if (dirs.length < limits.directories) dirs.push(child.path);
          else incomplete = true;
          continue;
        }
        if (!["notebook", "file"].includes(child.type)) continue;
        // Wiki-link suggestions only use directory metadata, including for large files.
        if (mode === "files") {
          if (child.path.normalize("NFC").toLocaleLowerCase().includes(needle)) {
            if (files.length < limits.results) files.push(child.path);
            else incomplete = true;
          }
          continue;
        }
        if (!child.name.endsWith(".ipynb")) continue;
        const hit = notebookNameResult(
          host,
          target(child.path),
          child.name,
          prepared,
        );
        if (hit) add(hit);
        if (mode === "names") continue;
        if (
          notebooks.length >= limits.notebooks ||
          (child.size ?? 0) > limits.notebookBytes
        )
          incomplete = true;
        else notebooks.push(child);
      }
    }
    if (entries > limits.entries || items.length + files.length >= limits.results) {
      if (offset < dirs.length || notebooks.length) incomplete = true;
      break;
    }
  }
  for (
    let offset = 0;
    offset < notebooks.length && !cancelled();
    offset += limits.parallel
  ) {
    if (items.length >= limits.results || cells >= limits.cells) {
      incomplete = true;
      break;
    }
    const batch = notebooks.slice(offset, offset + limits.parallel);
    const models = await Promise.all(
      batch.map((file) => cache?.get(file.path, file.last_modified) ?? load(file.path, "notebook")),
    );
    for (const [i, model] of models.entries()) {
      if (!model) continue;
      const parsed = notebookShape.safeParse(model.content);
      if (!parsed.success) {
        incomplete = true;
        continue;
      }
      const sources: SourceDocument["content"]["cells"] = [];
      const save = cache && "type" in model && model.last_modified &&
        model.last_modified === batch[i].last_modified;
      for (const [index, raw] of parsed.data.cells.entries()) {
        if (items.length >= limits.results || ++cells > limits.cells) {
          incomplete = true;
          break;
        }
        if (cells % 64 === 0) {
          await setImmediate();
          if (cancelled()) break;
        }
        const item = cellShape.safeParse(raw);
        if (!item.success) {
          incomplete = true;
          continue;
        }
        const cell = item.data;
        const source = sourceText(cell.source);
        if (save) sources.push({ id: cell.id, source });
        const cellTarget: NotebookSearchTarget = {
          ...target(model.path),
          cellIndex: index,
          cellId: cell.id,
          lastModified: model.last_modified,
        };
        for (const result of notebookCellResults(
          host,
          cellTarget,
          batch[i].name,
          index,
          source,
          prepared,
        )) {
          if (items.length === limits.results) {
            incomplete = true;
            break;
          }
          add(result);
        }
      }
      if (save && model.last_modified && sources.length === parsed.data.cells.length && !stop.aborted)
        cache?.put({ path: model.path, last_modified: model.last_modified, content: { cells: sources } });
    }
  }
  cancelled();
  if (mode === "files") return { files, incomplete };
  items.sort((a, b) => (b.relevance ?? 0) - (a.relevance ?? 0));
  return { items, incomplete };
}
