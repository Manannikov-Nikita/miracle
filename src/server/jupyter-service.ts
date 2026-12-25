import { createHash, createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import { notebookCellId, notebookCellLockId, notebookCellsEqual } from "../shared/notebook-cells.js";
import type { NotebookCellTarget } from "../shared/agent-work.js";
import {
  MAX_JUPYTER_TEXT_FILE_BYTES,
  type JupyterConnectionInput,
  type JupyterDirectoryRename,
  type JupyterEntry,
  type AgentCellExecutionState,
  type JupyterFileDocument,
  type JupyterKernelSpec,
  type JupyterNotebookRename,
} from "../shared/jupyter.js";
import { problem, type ProjectStore } from "./project-store.js";
import { importProjectFile } from "./project-files.js";
import { assertProjectGitIdle } from "./project-git.js";
import {
  contentsPath,
  jupyterBaseUrl,
  JUPYTER_MAX_BYTES,
  openJupyterTunnel,
  openDirectJupyter,
  type JupyterTunnel,
} from "./jupyter-ssh.js";
import { CellExecution, completeRemoteCell, executeRemoteCell, inspectRemoteCell } from "./jupyter-kernel.js";
import { BrowserExecutions, type BrowserCellRequest } from "./jupyter-browser-executions.js";
import { runBrowserNotebookCell } from "./jupyter-agent.js";
import { recordGuardedNotebookSave } from "./jupyter-cell-revisions.js";
import { inNotebookDirectories, NotebookExecution } from "./agents/notebook-execution.js";
import { NotebookSourceCache, searchRemoteNotebooks, type JupyterSearchMode } from "./jupyter-search.js";

const specs = z.object({
  kernelspecs: z.record(
    z.string(),
    z.object({
      spec: z.object({ language: z.string(), display_name: z.string() }),
    }),
  ),
});
const kernelModel = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/),
});
const contentMetadata = z.object({
  path: z.string(),
  last_modified: z.string().min(1),
});
const notebookMetadata = contentMetadata.extend({
  type: z.literal("notebook"),
  writable: z.boolean(),
});
const directoryMetadata = contentMetadata.extend({
  type: z.literal("directory"),
  writable: z.boolean(),
});

function contentsDirectory(path: string) {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

function validateDirectoryName(name: string) {
  if (!name.trim() || name.includes("/") || name.length > 255)
    throw problem(400, "Введите имя папки без пути длиной до 255 символов.");
}

function namedNotebookPath(directory: string, name: string) {
  const stem = name.slice(0, -".ipynb".length).trim();
  if (!name.endsWith(".ipynb") || !stem || stem === "." || stem === ".." ||
      name.includes("/") || name.length > 255)
    throw problem(400, "Введите имя ноутбука с расширением .ipynb.");
  return directory ? directory + "/" + name : name;
}

function hasContentsStatus(error: unknown, ...codes: number[]) {
  return error instanceof Error && "statusCode" in error &&
    typeof error.statusCode === "number" && codes.includes(error.statusCode);
}

async function assertContentsAbsent(tunnel: JupyterTunnel, target: string) {
  try {
    await tunnel.json(target + "?content=0");
  } catch (error) {
    if (hasContentsStatus(error, 404)) return;
    throw error;
  }
  throw problem(409, "В Jupyter уже есть файл или папка с таким именем.");
}

const cellShape = z.object({
  id: z.string().optional(), cell_type: z.string(),
  source: z.union([z.string(), z.array(z.string())]), metadata: z.record(z.string(), z.unknown()),
}).passthrough();

function assertGuardedCells(before: unknown, after: unknown, revision: string, guards: NotebookCellTarget[]) {
  const cells = (value: unknown) =>
    value && typeof value === "object" && "cells" in value && Array.isArray(value.cells)
      ? value.cells as unknown[] : [];
  const oldCells = cells(before);
  const nextCells = cells(after);
  const positions = (list: unknown[]) => {
    const positions = new Map<string, number>();
    for (const [index, cell] of list.entries()) {
      const id = cell && typeof cell === "object" && "id" in cell && typeof cell.id === "string" ? cell.id : undefined;
      const key = notebookCellLockId(notebookCellId({ id }, index, revision));
      positions.set(key, positions.has(key) ? -1 : index);
    }
    return positions;
  };
  const oldPositions = positions(oldCells), nextPositions = positions(nextCells);
  for (const guard of guards) {
    const key = notebookCellLockId(guard.id);
    const index = oldPositions.get(key) ?? -1;
    const previous = cellShape.safeParse(oldCells[index]);
    const updated = cellShape.safeParse(nextCells[index]);
    if (index < 0 || !previous.success || !updated.success ||
        nextPositions.get(key) !== index ||
        !notebookCellsEqual(previous.data, updated.data))
      throw problem(423, "Ячейка занята. Дождитесь завершения работы и повторите сохранение.", "ENTITY_AGENT_LOCKED");
  }
}
const fileMetadata = contentMetadata.extend({
  type: z.literal("file"),
  size: z.number().int().nonnegative().nullish(),
  writable: z.boolean().optional(),
});
const fileModel = fileMetadata.extend({
  format: z.enum(["text", "base64"]),
  content: z.string(),
});
const nonTextControls = /[\u0000-\u0008\u000b\u000e-\u001f\u007f]/;
const notText = () =>
  problem(415, "Редактировать можно только текстовые файлы UTF-8.");
const rasterSignatures = [
  ["png", /^89504e470d0a1a0a/],
  ["jpeg", /^ffd8ff/],
  ["gif", /^474946383[79]61/],
  ["webp", /^52494646[0-9a-f]{8}57454250/],
] as const;

function rasterPreview(bytes: Buffer) {
  if (bytes.length > 1024 * 1024) return undefined;
  const header = bytes.subarray(0, 12).toString("hex");
  const mime = rasterSignatures.find(([, pattern]) =>
    pattern.test(header),
  )?.[0];
  return mime && `data:image/${mime};base64,${bytes.toString("base64")}`;
}

const kernelUrl = (id: string) => "api/kernels/" + encodeURIComponent(id);

interface Kernel {
  path: string | null;
  lifetime: AbortController;
  browser: BrowserExecutions<
    Awaited<ReturnType<typeof runBrowserNotebookCell>>
  >;
  name: string;
  needsReady: boolean;
  session: string;
  interruptGeneration?: number;
  chatId?: string;
  execution?: {
    controller: AbortController;
    sent: boolean;
    browserMutationId?: string;
    run: CellExecution;
  };
  completion?: AbortController;
  inspection?: AbortController;
  control?: Promise<unknown>;
  closing?: Promise<void>;
}

function cancelEditorRequests(kernel: Kernel) {
  kernel.completion?.abort();
  kernel.inspection?.abort();
}

function assertKernelReady(kernel: Kernel) {
  if (kernel.control || kernel.closing)
    throw problem(409, "Дождитесь завершения операции с ядром.");
}

async function controlKernel<T>(kernel: Kernel, action: () => Promise<T>) {
  assertKernelReady(kernel);
  const pending = action();
  kernel.control = pending;
  try {
    return await pending;
  } finally {
    kernel.control = undefined;
  }
}
interface MutationReceipt {
  execution?: AgentCellExecutionState;
  chatId: string;
  hash: string;
  promise: Promise<unknown>;
  done: boolean;
}
interface AgentKernel {
  path: string | null;
  name: string;
  started: Promise<{ id: string }>;
}
interface Connection {
  profileScope?: string;
  search?: AbortController;
  sources: NotebookSourceCache;
  mentionSearch?: AbortController;
  fileSearch?: AbortController;
  receipts: Map<string, MutationReceipt>;
  host: string;
  transport: "direct" | "ssh";
  fileScope: string;
  tunnel: JupyterTunnel;
  specs: JupyterKernelSpec[];
  kernels: Map<string, Kernel>;
  starting: Map<Promise<{ id: string }>, string>;
  agentKernels: Map<string, Set<AgentKernel>>;
  lastUsed: number;
}

/** One runtime belongs to one open Miracle project. Only browser routes can open a tunnel. */
export class JupyterService {
  constructor(private readonly store?: ProjectStore) {}

  claimNotebook(connectionId: string, path: string, cellId?: string, signal?: AbortSignal, onQueued?: () => void) {
    this.connection(connectionId);
    contentsPath(path);
    return this.store?.work.claimNotebookMutation(cellId
      ? { kind: "notebook-cell", connectionId, path, id: cellId }
      : { kind: "notebook", connectionId, id: path }, signal, onQueued);
  }
  private writeNotebook<T>(connectionId: string, paths: string[], write: () => Promise<T>) {
    return this.store ? this.store.work.duringNotebookWrite(connectionId, paths, write) : write();
  }
  // Jupyter notebooks and their adjacent files share one Contents API
  // namespace. Both use the server + path identity across open connections.
  private reserveContentsPaths(connectionId: string, paths: string[]) {
    this.connection(connectionId);
    const store = this.store;
    if (!store) return;
    store.atomic(() => store.work.write(paths.map((id) => ({
      kind: "notebook" as const, connectionId, id,
    }))));
  }

  notebookFileScope(connectionId: string) { return this.connection(connectionId).fileScope; }

  // Standalone route instances have no project claims but still serialize kernel work.
  private readonly localExecutions = new NotebookExecution(() => [], () => false);

  duringNotebookExecution<T>(connectionId: string, path: string, cellId: string | undefined, kernelKey: string,
    signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>, onQueued?: () => void) {
    const item = this.connection(connectionId);
    this.checkDirectoryChange([JSON.stringify([item.tunnel.serverKey, path])]);
    const kernel = item.kernels.get(kernelKey);
    if (!kernel || kernel.path !== path) throw problem(409, "Ядро не связано с этим ноутбуком.");
    assertKernelReady(kernel);
    const active = signal ? AbortSignal.any([signal, kernel.lifetime.signal]) : kernel.lifetime.signal;
    if (this.store) return this.store.work.duringNotebookExecution(connectionId, path, cellId, kernelKey, active, run, onQueued);
    return this.localExecutions.during({
      targets: [{ notebook: JSON.stringify([item.fileScope, path]), cell: cellId && notebookCellLockId(cellId) }],
      kernel: JSON.stringify([item.fileScope, kernelKey]), connections: [connectionId], onQueued,
    }, active, run);
  }

  runBrowserCell(connectionId: string, id: string, request: BrowserCellRequest) {
    const { kernel } = this.kernel(connectionId, id);
    if (kernel.path !== request.path) throw problem(409, "Ядро не связано с этим ноутбуком.");
    return kernel.browser.run(request, (signal, report) =>
      runBrowserNotebookCell(this, connectionId, id, request, signal, report),
      status => this.store?.publish("jupyter.execution", connectionId, { ...request, kernelId: id, status }));
  }

  browserExecutionStatus(connectionId: string, id: string, mutationId: string) {
    const { kernel } = this.kernel(connectionId, id);
    const status = kernel.browser.status(mutationId);
    if (kernel.execution?.browserMutationId !== mutationId) return status;
    const preview = kernel.execution.run.streamPreview();
    return preview ? { ...status, preview } : status;
  }
  cancelBrowserExecution(connectionId: string, id: string, mutationId: string) {
    return this.kernel(connectionId, id).kernel.browser.cancel(mutationId);
  }

  executeBrowserCode(connectionId: string, id: string, code: string) {
    const { kernel } = this.kernel(connectionId, id);
    // Older clients send arbitrary code without a cell identity. Reserve the entire file.
    if (!kernel.path) throw problem(409, "Откройте ноутбук заново перед запуском.");
    if (kernel.execution) throw problem(409, "Дождитесь завершения текущей ячейки.");
    return this.duringNotebookExecution(connectionId, kernel.path, undefined, id, undefined,
      signal => this.execute(connectionId, id, code, undefined, signal));
  }

  private readonly scopeKey = randomUUID();
  private connections = new Map<string, Connection>();
  private saves = new Map<string, Promise<void>>();
  private readonly changingDirectories = new Set<(key: string) => boolean>();
  private opening = 0;

  async connect(input: JupyterConnectionInput, profileScope?: string) {
    if (this.connections.size + this.opening >= 12)
      throw problem(429, "Закройте одно из подключений Jupyter.");
    ++this.opening;
    try {
      const direct = input.transport === "direct";
      const host = direct ? jupyterBaseUrl(input.baseUrl).host : input.sshHost;
      if (!host) throw problem(400, "Введите SSH-хост Jupyter.");
      const tunnel = direct ? openDirectJupyter(input) : await openJupyterTunnel(input);
      try {
        const response = specs.safeParse(await tunnel.json("api/kernelspecs"));
        if (!response.success)
          throw problem(422, "Jupyter вернул некорректный список ядер.");
        const kernels = Object.entries(response.data.kernelspecs)
          .filter(([, entry]) => entry.spec.language.toLowerCase() === "python")
          .map(([name, entry]) => ({
            name,
            displayName: entry.spec.display_name,
          }));
        const id = randomUUID();
        // Scope aliases to one project, transport endpoint, base URL and Jupyter identity.
        const fileScope = createHmac("sha256", this.scopeKey)
          .update(JSON.stringify([tunnel.serverKey, input.token ?? ""]))
          .digest("hex");
        this.store?.work.registerNotebookConnection(id, fileScope);
        this.connections.set(id, {
          profileScope,
          transport: direct ? "direct" : "ssh",
          host,
          fileScope,
          tunnel,
          specs: kernels,
          kernels: new Map(),
          starting: new Map(),
          agentKernels: new Map(),
          receipts: new Map(),
          sources: new NotebookSourceCache(),
          lastUsed: Date.now(),
        });
        return { id, kernels, fileScope, profileScope };
      } catch (error) {
        await tunnel.close();
        throw error;
      }
    } finally {
      --this.opening;
    }
  }

  listConnections() {
    return Array.from(this.connections, ([id, item]) => ({
      id,
      ...(item.transport === "direct" ? { transport: "direct" as const, host: item.host } : { sshHost: item.host }),
      kernels: item.specs,
    }));
  }
  profileScopeForConnection(id: string) {
    return this.connections.get(id)?.profileScope;
  }
  private connection(id: string) {
    const item = this.connections.get(id);
    if (!item) throw problem(404, "Подключитесь к Jupyter заново.");
    item.lastUsed = Date.now();
    return item;
  }
  private kernel(connectionId: string, id: string, chatId?: string) {
    const item = this.connection(connectionId);
    const kernel = item.kernels.get(id);
    if (!kernel || kernel.chatId !== chatId)
      throw problem(404, "Ядро не найдено. Откройте ноутбук заново.");
    return { item, kernel };
  }
  async disconnect(id: string) {
    const item = this.connections.get(id);
    if (!item) return;
    for (const row of item.receipts.values())
      if (!row.done && row.execution) this.notifyAgentExecution(row.execution);
    this.connections.delete(id);
    for (const kernel of item.kernels.values()) kernel.lifetime.abort(problem(409, "Подключение Jupyter закрыто."));
    this.store?.work.releaseNotebookConnection(id);
    item.sources.clear();
    item.search?.abort();
    item.mentionSearch?.abort();
    item.fileSearch?.abort();
    for (const kernel of item.kernels.values()) cancelEditorRequests(kernel);
    try {
      await Promise.allSettled(item.starting.keys());
      await Promise.allSettled(
        Array.from(item.kernels, ([key, kernel]) =>
          this.shutdown(item, key, kernel),
        ),
      );
    } finally {
      await item.tunnel.close();
    }
  }
  async close() {
    await Promise.all(
      Array.from(this.connections.keys(), (id) => this.disconnect(id)),
    );
  }
  reapIdle() {
    for (const [id, item] of this.connections)
      if (Date.now() - item.lastUsed > 4 * 60 * 60 * 1000)
        void this.disconnect(id).catch(() => {});
  }
  getContents(connectionId: string, path: string, includeContent = true) {
    const target = contentsPath(path) + (includeContent ? "" : "?content=0");
    return this.connection(connectionId).tunnel.json(target);
  }
  async openFile(
    connectionId: string,
    path: string,
  ): Promise<JupyterFileDocument> {
    const { tunnel } = this.connection(connectionId);
    const target = contentsPath(path);
    const metadata = fileMetadata.safeParse(
      await tunnel.json(target + "?content=0"),
    );
    if (!metadata.success || metadata.data.path !== path)
      throw problem(415, "Jupyter не вернул данные обычного файла.");
    const name = path.split("/").at(-1)!;
    const size = metadata.data.size ?? null;
    const large = {
      kind: "large" as const,
      path,
      name,
      size,
      lastModified: metadata.data.last_modified,
    };
    if (size !== null && size > MAX_JUPYTER_TEXT_FILE_BYTES) return large;
    let response: unknown;
    try {
      response = await tunnel.json(target + "?content=1&type=file");
    } catch (error) {
      if (
        error instanceof Error &&
        "statusCode" in error &&
        error.statusCode === 413
      )
        return large;
      throw error;
    }
    const result = fileModel.safeParse(response);
    if (!result.success || result.data.path !== path)
      throw problem(422, "Jupyter вернул некорректное содержимое файла.");
    const model = result.data;
    const bytes = Buffer.from(
      model.content,
      model.format === "base64" ? "base64" : "utf8",
    );
    const info = {
      ...large,
      size: model.size ?? size ?? bytes.length,
      lastModified: model.last_modified,
    };
    if (
      bytes.length > MAX_JUPYTER_TEXT_FILE_BYTES ||
      info.size > MAX_JUPYTER_TEXT_FILE_BYTES
    )
      return info;
    if (model.format !== "text" || nonTextControls.test(model.content)) {
      const imagePreview = rasterPreview(bytes);
      return { ...info, kind: "binary", imagePreview };
    }
    return {
      ...info,
      kind: "text",
      content: model.content,
      writable: model.writable ?? metadata.data.writable ?? false,
    };
  }
  async createFile(connectionId: string, path: string): Promise<JupyterEntry> {
    const item = this.connection(connectionId);
    const target = contentsPath(path);
    return this.updateContents(item, path, async () => {
      await assertContentsAbsent(item.tunnel, target);
      const type = path.endsWith(".ipynb") ? "notebook" : "file";
      this.reserveContentsPaths(connectionId, [path]);
      const model =
        type === "file"
          ? { type, format: "text", content: "" }
          : {
              type,
              format: "json",
              content: {
                nbformat: 4,
                nbformat_minor: 5,
                cells: [],
                metadata: {},
              },
            };
      const saved = contentMetadata.parse(
        await this.writeNotebook(connectionId, [path], () => item.tunnel.json(target, "PUT", model)),
      );
      if (saved.path !== path)
        throw problem(422, "Jupyter вернул неожиданный путь созданного файла.");
      return { type, path, name: path.split("/").at(-1)! };
    });
  }
  /** The caller cannot choose or reuse a destination filename. The notebook
   * must exist on this already-open connection and only JSON data is copied. */
  async createSnapshotFile(connectionId: string, notebook: string, content: string, signal?: AbortSignal) {
    const item = this.connection(connectionId);
    const byteCount = Buffer.byteLength(content);
    if (byteCount > JUPYTER_MAX_BYTES / 2)
      throw problem(413, "Снимок SQL превышает 8 МиБ. Сначала сократите выборку.");
    const directory = contentsDirectory(notebook);
    const name = `miracle-${randomUUID()}.json`;
    const path = directory ? directory + "/" + name : name;
    const target = contentsPath(path);
    return this.updateContents(item, path, async () => {
      signal?.throwIfAborted();
      const current = notebookMetadata.safeParse(await item.tunnel.json(contentsPath(notebook) + "?content=0"));
      if (!current.success || current.data.path !== notebook)
        throw problem(404, "Выберите существующий ноутбук Jupyter.");
      await assertContentsAbsent(item.tunnel, target);
      signal?.throwIfAborted();
      this.connection(connectionId);
      this.reserveContentsPaths(connectionId, [path]);
      const saved = fileMetadata.parse(await this.writeNotebook(connectionId, [path], () =>
        item.tunnel.json(target, "PUT", {
          type: "file", format: "base64", content: Buffer.from(content).toString("base64"),
        }),
      ));
      if (saved.path !== path) throw problem(422, "Jupyter не подтвердил путь снимка.");
      for (const id of this.store?.work.notebookConnections(connectionId) ?? [])
        this.store?.publish("jupyter.changed", id, { path, created: true, lastModified: saved.last_modified });
      return { name, path, byteCount, lastModified: saved.last_modified };
    });
  }
  async deleteFile(connectionId: string, path: string, expectedLastModified: string) {
    const item = this.connection(connectionId);
    const target = contentsPath(path);
    this.store?.work.check([{ kind: "notebook", connectionId, id: path }]);
    await this.updateContents(item, path, async () => {
      const metadata = contentMetadata.extend({
        type: z.enum(["file", "notebook"]), writable: z.boolean(),
      }).safeParse(await item.tunnel.json(target + "?content=0"));
      if (!metadata.success || metadata.data.path !== path)
        throw problem(400, "Выберите файл или ноутбук Jupyter.");
      if (!metadata.data.writable)
        throw problem(403, "Файл Jupyter доступен только для чтения.");
      if (metadata.data.last_modified !== expectedLastModified)
        throw problem(409, "Файл изменён на сервере. Обновите каталог перед удалением.");
      this.connection(connectionId);
      this.reserveContentsPaths(connectionId, [path]);
      await this.writeNotebook(connectionId, [path], () => item.tunnel.json(target, "DELETE"));
      for (const [id, peer] of this.connections) {
        if (peer.fileScope !== item.fileScope) continue;
        if (metadata.data.type === "notebook") this.moveKernelPaths(peer, path, null);
        this.store?.publish("jupyter.changed", id, { path, deleted: true });
      }
    });
  }
  private async updateDirectories<T>(connectionId: string, paths: string[], change: (item: Connection) => Promise<T>) {
    const item = this.connection(connectionId);
    const contains = inNotebookDirectories(item.tunnel.serverKey, paths);
    if ([...this.saves.keys()].some(contains))
      throw problem(409, "Дождитесь завершения изменений в папке Jupyter.");
    for (const peer of this.connections.values()) {
      if (peer.fileScope === item.fileScope && [...peer.starting.values()].some(child =>
        paths.some(path => child === path || child.startsWith(path + "/"))))
        throw problem(409, "В папке запускается ядро Jupyter. Дождитесь завершения запуска.");
    }
    if (!this.store && this.localExecutions.hasJobs(inNotebookDirectories(item.fileScope, paths)))
      throw problem(409, "В папке выполняется ноутбук. Дождитесь завершения работы.");
    return this.updateContents(item, paths, async () => {
      this.changingDirectories.add(contains);
      try {
        return this.store
          ? await this.store.work.duringNotebookDirectoryChange(connectionId, paths, () => change(item))
          : await change(item);
      } finally {
        this.changingDirectories.delete(contains);
      }
    });
  }
  private async directoryAtRevision(item: Connection, path: string, expectedLastModified: string) {
    const metadata = directoryMetadata.safeParse(await item.tunnel.json(contentsPath(path) + "?content=0"));
    if (!metadata.success || metadata.data.path !== path)
      throw problem(400, "Выберите папку Jupyter.");
    if (!metadata.data.writable)
      throw problem(403, "Папка Jupyter доступна только для чтения.");
    if (metadata.data.last_modified !== expectedLastModified)
      throw problem(409, "Папка изменилась на сервере. Обновите каталог.", "REVISION_CONFLICT");
    return metadata.data;
  }
  async createDirectory(connectionId: string, path: string): Promise<JupyterEntry> {
    const name = path.slice(path.lastIndexOf("/") + 1);
    validateDirectoryName(name);
    const target = contentsPath(path);
    return this.updateDirectories(connectionId, [path], async item => {
      await assertContentsAbsent(item.tunnel, target);
      this.connection(connectionId);
      const saved = directoryMetadata.safeParse(await item.tunnel.json(target, "PUT", { type: "directory" }));
      if (!saved.success || saved.data.path !== path)
        throw problem(422, "Jupyter не подтвердил создание папки. Обновите каталог.");
      for (const [id, peer] of this.connections) {
        if (peer.fileScope !== item.fileScope) continue;
        this.store?.publish("jupyter.changed", id, {
          path, created: true, directory: true, lastModified: saved.data.last_modified,
        });
      }
      return { ...saved.data, name };
    });
  }
  async renameDirectory(connectionId: string, path: string, name: string, expectedLastModified: string): Promise<JupyterDirectoryRename> {
    if (!path) throw problem(400, "Нельзя переименовать корневую папку Jupyter.");
    validateDirectoryName(name);
    const source = contentsPath(path);
    const destination = path.slice(0, path.lastIndexOf("/") + 1) + name;
    const target = contentsPath(destination);
    const paths = path === destination ? [path] : [path, destination];
    return this.updateDirectories(connectionId, paths, async item => {
      const current = await this.directoryAtRevision(item, path, expectedLastModified);
      const result: JupyterDirectoryRename = {
        path: destination, name, directory: true, previousPath: path,
        previousLastModified: current.last_modified, lastModified: current.last_modified,
      };
      if (path === destination) return result;
      await assertContentsAbsent(item.tunnel, target);
      this.connection(connectionId);
      const moved = directoryMetadata.safeParse(await item.tunnel.json(source, "PATCH", { path: destination }));
      if (!moved.success || moved.data.path !== destination)
        throw problem(422, "Jupyter не подтвердил переименование папки. Обновите каталог.");
      result.lastModified = moved.data.last_modified;
      for (const [id, peer] of this.connections) {
        if (peer.fileScope !== item.fileScope) continue;
        this.moveKernelPaths(peer, path, destination);
        peer.sources.invalidateDirectory(path);
        peer.sources.invalidateDirectory(destination);
        this.store?.publish("jupyter.changed", id, result);
      }
      return result;
    });
  }
  async deleteDirectory(connectionId: string, path: string, expectedLastModified: string) {
    if (!path) throw problem(400, "Нельзя удалить корневую папку Jupyter.");
    const target = contentsPath(path);
    await this.updateDirectories(connectionId, [path], async item => {
      await this.directoryAtRevision(item, path, expectedLastModified);
      this.connection(connectionId);
      // Let the server enforce its own directory and trash policy. Never
      // fall back to deleting individual children if it rejects the request.
      await item.tunnel.json(target, "DELETE");
      for (const [id, peer] of this.connections) {
        if (peer.fileScope !== item.fileScope) continue;
        this.moveKernelPaths(peer, path, null);
        peer.sources.invalidateDirectory(path);
        this.store?.publish("jupyter.changed", id, { path, deleted: true });
      }
    });
  }
  async saveFile(
    connectionId: string,
    path: string,
    content: string,
    expectedLastModified: string,
  ) {
    if (Buffer.byteLength(content) > MAX_JUPYTER_TEXT_FILE_BYTES)
      throw problem(413, "Текстовый файл превышает 2 МиБ.");
    if (nonTextControls.test(content) || /[\uD800-\uDFFF]/u.test(content))
      throw notText();
    const item = this.connection(connectionId);
    const target = contentsPath(path);
    this.store?.work.check([{ kind: "notebook", connectionId, id: path }]);
    return this.updateContents(item, path, async () => {
      const previous = await this.openFile(connectionId, path);
      if (previous.kind !== "text") throw notText();
      if (!previous.writable)
        throw problem(403, "Файл Jupyter доступен только для чтения.");
      if (expectedLastModified !== previous.lastModified)
        throw problem(
          409,
          "Файл изменён на сервере. Откройте его заново перед сохранением.",
        );
      this.reserveContentsPaths(connectionId, [path]);
      const saved = contentMetadata.parse(
        await this.writeNotebook(connectionId, [path], () => item.tunnel.json(target, "PUT", {
          type: "file",
          format: "text",
          content,
        })),
      );
      return { ok: true, lastModified: saved.last_modified };
    });
  }
  downloadFile(connectionId: string, path: string, signal: AbortSignal) {
    const target = contentsPath(path).replace(/^api\/contents\//, "files/");
    return this.connection(connectionId).tunnel.download(target, signal);
  }
  async downloadToProject(connectionId: string, path: string, directory: string, signal: AbortSignal) {
    const store = this.store;
    if (!store) throw problem(409, "Откройте проект для скачивания файла.");
    assertProjectGitIdle(store.context);
    const source = await this.downloadFile(connectionId, path, signal);
    const name = path.split("/").at(-1)!;
    return importProjectFile(store.context, { directory, name }, source, (destination) => {
      signal.throwIfAborted();
      assertProjectGitIdle(store.context);
      store.work.checkProjectFileEntries([destination], false);
      if (store.documents?.lookup(destination))
        throw problem(409, "Имя занято документом проекта", "FILE_ALREADY_EXISTS");
    });
  }
  async searchNotebooks(
    connectionId: string,
    query: string,
    path: string,
    excludePath: string | undefined,
    signal: AbortSignal,
    mode: JupyterSearchMode = "content",
  ) {
    const item = this.connection(connectionId);
    const channel = mode === "files" ? "fileSearch" : mode === "names" ? "mentionSearch" : "search";
    item[channel]?.abort();
    const search = new AbortController();
    item[channel] = search;
    try {
      return await searchRemoteNotebooks(
        item.tunnel,
        connectionId,
        item.host,
        query,
        path,
        excludePath,
        AbortSignal.any([search.signal, signal]),
        mode,
        item.sources,
      );
    } finally {
      if (item[channel] === search) item[channel] = undefined;
    }
  }
  async createNotebook(connectionId: string, path: string, name?: string, signal?: AbortSignal) {
    const item = this.connection(connectionId);
    const directory = contentsPath(path);
    const post = async () => {
      signal?.throwIfAborted();
      this.connection(connectionId);
      return contentMetadata.parse(await item.tunnel.json(directory, "POST", { type: "notebook" }));
    };
    // Jupyter chooses its Untitled filename during POST. Serialize creation in the same directory.
    if (name === undefined)
      return this.updateContents(item, path, async () => {
        const created = await post();
        this.reserveContentsPaths(connectionId, [created.path]);
        return this.loadCreatedNotebook(item, created);
      }, true);

    const destination = namedNotebookPath(path, name);
    const target = contentsPath(destination);
    return this.updateContents(item, path, () =>
      this.updateContents(item, destination, async () => {
        signal?.throwIfAborted();
        const work = [{ kind: "notebook" as const, connectionId, id: destination }];
        await assertContentsAbsent(item.tunnel, target);
        this.reserveContentsPaths(connectionId, [destination]);
        const staged = await this.writeNotebook(connectionId, [destination], post);
        if (contentsDirectory(staged.path) !== path || !staged.path.endsWith(".ipynb"))
          throw problem(422, "Jupyter вернул неожиданный путь созданного ноутбука.");
        if (staged.path === destination)
          return this.loadCreatedNotebook(item, staged);

        let moved: z.infer<typeof contentMetadata>;
        try {
          moved = await this.updateContents(item, staged.path, async () => {
            signal?.throwIfAborted();
            await this.notebookAtRevision(item, staged.path, staged.last_modified,
              "Временный ноутбук Jupyter изменён на сервере.");
            this.connection(connectionId);
            this.store?.work.check([...work, { kind: "notebook", connectionId, id: staged.path }]);
            signal?.throwIfAborted();
            const result = contentMetadata.safeParse(await this.writeNotebook(
              connectionId, [staged.path, destination],
              () => item.tunnel.json(contentsPath(staged.path), "PATCH", { path: destination }),
            ));
            if (!result.success || result.data.path !== destination)
              throw problem(422, "Jupyter не подтвердил имя созданного ноутбука.");
            return result.data;
          });
        } catch (error) {
          try {
            await this.removeStagedNotebook(item, connectionId, staged, destination);
          } catch (cleanupError) {
            if (hasContentsStatus(cleanupError, 409, 423)) throw cleanupError;
            // The PATCH may have succeeded before the connection failed.
            if (!hasContentsStatus(cleanupError, 404))
              throw problem(422, "Не удалось удалить временный ноутбук Jupyter " + staged.path + ".");
          }
          throw error;
        }
        return this.loadCreatedNotebook(item, moved);
      }),
    true);
  }
  private async removeStagedNotebook(
    item: Connection, connectionId: string, staged: z.infer<typeof contentMetadata>, destination: string,
  ) {
    await this.updateContents(item, staged.path, async () => {
      if (staged.path.normalize().toLowerCase() === destination.normalize().toLowerCase()) {
        // A case-only rename may still resolve at the old spelling after PATCH.
        const directory = contentsDirectory(staged.path);
        const listing = z.object({
          path: z.literal(directory), type: z.literal("directory"),
          content: z.array(z.object({ path: z.string() })),
        }).parse(await item.tunnel.json(contentsPath(directory)));
        if (!listing.content.some(entry => entry.path === staged.path)) return;
      }
      await this.notebookAtRevision(item, staged.path, staged.last_modified,
        "Временный ноутбук Jupyter изменён на сервере.");
      this.store?.work.checkStagedNotebookCleanup(connectionId, staged.path);
      await this.writeNotebook(connectionId, [staged.path],
        () => item.tunnel.json(contentsPath(staged.path), "DELETE"));
    });
  }
  private async notebookAtRevision(item: Connection, path: string, revision: string, conflictMessage: string) {
    const current = notebookMetadata.safeParse(await item.tunnel.json(contentsPath(path) + "?content=0"));
    if (!current.success || current.data.path !== path)
      throw problem(400, "Выберите ноутбук Jupyter.");
    if (!current.data.writable)
      throw problem(403, "Ноутбук Jupyter доступен только для чтения.");
    if (current.data.last_modified !== revision)
      throw problem(409, conflictMessage, "REVISION_CONFLICT");
    return current.data;
  }
  private loadCreatedNotebook(item: Connection, created: z.infer<typeof contentMetadata>) {
    const target = contentsPath(created.path);
    for (const [id, peer] of this.connections) {
      if (peer.fileScope !== item.fileScope) continue;
      this.store?.publish("jupyter.changed", id, {
        path: created.path, lastModified: created.last_modified, created: true,
      });
    }
    return item.tunnel.json(target);
  }
  async renameNotebook(
    connectionId: string,
    path: string,
    name: string,
    expectedLastModified: string,
    signal?: AbortSignal,
  ): Promise<JupyterNotebookRename> {
    const item = this.connection(connectionId);
    const source = contentsPath(path);
    if (!path.endsWith(".ipynb"))
      throw problem(400, "Введите имя ноутбука с расширением .ipynb.");
    const destination = namedNotebookPath(contentsDirectory(path), name);
    contentsPath(destination);
    const paths = path === destination ? [path] : [path, destination];
    const targets = paths.map((id) => ({
      kind: "notebook" as const, connectionId, id,
    }));
    this.store?.work.check(targets);
    return this.updateContents(item, paths, async () => {
      signal?.throwIfAborted();
      const current = await this.notebookAtRevision(item, path, expectedLastModified,
        "Ноутбук изменён на сервере. Обновите каталог перед переименованием.");
      const result: JupyterNotebookRename = {
        path: destination, name,
        previousPath: path,
        previousLastModified: current.last_modified,
        lastModified: current.last_modified,
      };
      if (path === destination) return result;

      this.connection(connectionId);
      this.reserveContentsPaths(connectionId, paths);
      signal?.throwIfAborted();
      const moved = notebookMetadata.safeParse(
        await this.writeNotebook(connectionId, paths, () => item.tunnel.json(source, "PATCH", { path: destination })),
      );
      if (!moved.success || moved.data.path !== destination)
        throw problem(422, "Jupyter вернул некорректные данные переименованного ноутбука. Обновите каталог.");
      result.lastModified = moved.data.last_modified;
      for (const [id, peer] of this.connections) {
        if (peer.fileScope !== item.fileScope) continue;
        this.moveKernelPaths(peer, path, destination);
        this.store?.publish("jupyter.changed", id, result);
      }
      return result;
    });
  }
  // A kernel can outlive a file. Never run old queued requests against a
  // replacement notebook later created at that same path.
  private moveKernelPaths(peer: Connection, previous: string, destination: string | null) {
    const move = (path: string | null) => {
      if (path === null) return null;
      if (path === previous || path.startsWith(previous + "/"))
        return destination === null ? null : destination + path.slice(previous.length);
      if (destination && (path === destination || path.startsWith(destination + "/"))) return null;
      return path;
    };
    for (const kernel of peer.kernels.values()) {
      const path = move(kernel.path);
      if (path === kernel.path) continue;
      kernel.path = path;
      kernel.lifetime.abort(problem(409, "Путь ноутбука изменился. Проверьте ячейку перед запуском."));
      kernel.lifetime = new AbortController();
    }
    for (const entries of peer.agentKernels.values())
      for (const kernel of entries) kernel.path = move(kernel.path);
  }

  async saveNotebook(
    connectionId: string,
    path: string,
    content: unknown,
    expectedLastModified: string,
    waitForWrite = false,
    signal?: AbortSignal,
  ) {
    const item = this.connection(connectionId);
    const target = contentsPath(path);
    const guards = () => this.store?.work.notebookSaveGuards(connectionId, path) ?? [];
    const hasGuardedCells = guards().length > 0;
    const serialized = JSON.stringify(content);
    if (Buffer.byteLength(serialized) >= JUPYTER_MAX_BYTES)
      throw problem(
        413,
        "Ноутбук с сохранёнными результатами превышает 16 МиБ.",
      );
    return this.updateContents(item, path, async () => {
      signal?.throwIfAborted();
      let previous = await item.tunnel.json(target + (hasGuardedCells ? "" : "?content=0"));
      let currentGuards = guards();
      if (!hasGuardedCells && currentGuards.length) {
        previous = await item.tunnel.json(target);
        currentGuards = guards();
      }
      const metadata = contentMetadata.parse(previous);
      if (metadata.path !== path || expectedLastModified !== metadata.last_modified)
        throw problem(
          409,
          "Ноутбук изменён на сервере. Откройте его заново перед сохранением.",
          "REVISION_CONFLICT",
        );
      // A claim, kernel restart or disconnect can arrive during the remote read.
      signal?.throwIfAborted();
      this.connection(connectionId);
      if (currentGuards.length)
        assertGuardedCells((previous as { content?: unknown }).content, content, metadata.last_modified, currentGuards);
      // Cell edits and executions already acquired their exact target. PUT is
      // notebook-wide only at the transport layer. Keep its guard transient.
      const saved = contentMetadata.parse(
        await this.writeNotebook(connectionId, [path], () => item.tunnel.json(target, "PUT", {
          type: "notebook",
          format: "json",
          content,
        }, undefined, `{"type":"notebook","format":"json","content":${serialized}}`)),
      );
      for (const peer of this.connections.values())
        if (peer.fileScope === item.fileScope) peer.sources.invalidate(path);
      recordGuardedNotebookSave(this, item.fileScope, path, expectedLastModified, saved.last_modified, currentGuards);
      for (const id of this.store?.work.notebookConnections(connectionId) ?? [])
        this.store?.publish("jupyter.changed", id, {
          path, lastModified: saved.last_modified,
        });
      return { ok: true, lastModified: saved.last_modified };
    }, waitForWrite);
  }
  private checkDirectoryChange(keys: string[]) {
    for (const contains of this.changingDirectories)
      if (keys.some(contains)) throw problem(409, "Дождитесь завершения изменений в папке Jupyter.");
  }
  private async updateContents<T>(
    item: Connection,
    paths: string | string[],
    update: () => Promise<T>,
    waitForWrite = false,
  ) {
    const keys = (Array.isArray(paths) ? paths : [paths]).map(
      (path) => JSON.stringify([item.tunnel.serverKey, path]),
    );
    this.checkDirectoryChange(keys);
    const pending = keys.flatMap(key => this.saves.get(key) ?? []);
    if (!waitForWrite && pending.length)
      throw problem(409, "Изменение файла Jupyter уже выполняется.");
    let release!: () => void;
    const finished = new Promise<void>(resolve => { release = resolve; });
    for (const key of keys) this.saves.set(key, finished);
    try {
      if (pending.length) await Promise.all(pending);
      return await update();
    } finally {
      release();
      for (const key of keys) if (this.saves.get(key) === finished) this.saves.delete(key);
    }
  }
  async startKernel(
    connectionId: string,
    name: string,
    path: string,
    chatId?: string,
  ) {
    const item = this.connection(connectionId);
    contentsPath(path);
    this.checkDirectoryChange([JSON.stringify([item.tunnel.serverKey, path])]);
    if (!item.specs.some((spec) => spec.name === name))
      throw problem(400, "Выберите доступное ядро Python.");
    if (item.kernels.size + item.starting.size >= 8)
      throw problem(429, "Закройте одно из ядер Jupyter.");
    const start = async () => {
      const result = kernelModel.parse(
        await item.tunnel.json("api/kernels", "POST", { name, path }),
      );
      if (item.kernels.has(result.id))
        throw problem(422, "Jupyter вернул уже используемое ядро.");
      item.kernels.set(result.id, {
        name, path,
        lifetime: new AbortController(),
        browser: new BrowserExecutions(),
        needsReady: true,
        session: randomUUID(),
        chatId,
      });
      return result;
    };
    const pending = start();
    item.starting.set(pending, path);
    try {
      return await pending;
    } finally {
      item.starting.delete(pending);
    }
  }
  private agentKernelEntry(
    connectionId: string,
    chatId: string,
    name: string,
    path: string,
    create = true,
  ) {
    const item = this.connection(connectionId);
    const owned = item.agentKernels.get(chatId) ?? new Set<AgentKernel>();
    let kernel = [...owned].find((entry) => entry.path === path && entry.name === name);
    if (!kernel) {
      if (!create)
        throw problem(404, "Для этого чата и ноутбука ядро не запущено.");
      kernel = { path, name, started: this.startKernel(connectionId, name, path, chatId) };
      item.agentKernels.set(chatId, owned);
      owned.add(kernel);
    }
    return { owned, kernel };
  }
  async agentKernel(
    connectionId: string,
    chatId: string,
    name: string,
    path: string,
    create = true,
  ) {
    const { owned, kernel } = this.agentKernelEntry(connectionId, chatId, name, path, create);
    try {
      return await kernel.started;
    } catch (error) {
      owned.delete(kernel);
      throw error;
    }
  }
  async closeAgentKernel(
    connectionId: string,
    chatId: string,
    name: string,
    path: string,
  ) {
    const { owned, kernel } = this.agentKernelEntry(connectionId, chatId, name, path, false);
    const { id } = await kernel.started;
    await this.closeKernel(connectionId, id, chatId);
    owned.delete(kernel);
  }
  async execute(
    connectionId: string,
    id: string,
    code: string,
    chatId?: string,
    signal?: AbortSignal,
    progress?: (message: string) => void,
  ) {
    const { item, kernel } = this.kernel(connectionId, id, chatId);
    assertKernelReady(kernel);
    if (signal?.aborted) throw problem(409, "Выполнение отменено.");
    if (kernel.execution)
      throw problem(409, "Дождитесь завершения текущей ячейки.");
    const execution = {
      controller: new AbortController(), sent: false,
      browserMutationId: kernel.browser.currentId(), run: new CellExecution(randomUUID()),
    };
    const session = kernel.session;
    const lifetime = kernel.lifetime.signal;
    kernel.execution = execution;
    cancelEditorRequests(kernel);
    const runSignal = execution.controller.signal;
    try {
      const outcome = await executeRemoteCell(
        item.tunnel,
        id,
        code,
        session,
        signal ? AbortSignal.any([runSignal, signal]) : runSignal,
        // Every cell opens a new WebSocket. A warm kernel can still miss
        // the first message while Jupyter reconnects its shell and IOPub.
        true,
        () => {
          execution.sent = true;
          progress?.("execute_request");
        },
        progress,
        execution.run,
      ).then(
        (result) => ({ ok: true as const, result }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      // Discard the old process's reply only after Jupyter confirms a restart or shutdown.
      if (kernel.control) await kernel.control.catch(() => {});
      if (kernel.closing) await kernel.closing.catch(() => {});
      if (kernel.session !== session || lifetime.aborted) {
        const cause = lifetime.reason instanceof Error ? lifetime.reason.message : "Сеанс ядра завершён.";
        throw problem(409, cause + (execution.sent
          ? " Код был отправлен в ядро. Miracle не сохранил результат этого запуска. Проверьте состояние данных перед повторным выполнением."
          : " Код ячейки не был отправлен."), "JUPYTER_KERNEL_SESSION_ENDED");
      }
      if (!outcome.ok) {
        if (
          execution.sent &&
          !runSignal.aborted &&
          kernel.execution === execution
        )
          await this.interrupt(connectionId, id, chatId).catch(() => {});
        throw outcome.error;
      }
      kernel.needsReady = false;
      return outcome.result;
    } finally {
      if (kernel.execution === execution) kernel.execution = undefined;
    }
  }
  complete(
    connectionId: string, id: string, code: string, cursorPos: number,
    signal: AbortSignal | undefined, chatId?: string,
  ) {
    return this.editorRequest(connectionId, id, chatId, "completion", signal, (item, kernel, active) =>
      completeRemoteCell(item.tunnel, id, code, cursorPos, kernel.session, active, kernel.needsReady));
  }

  inspect(
    connectionId: string, id: string, code: string, cursorPos: number, signal?: AbortSignal,
  ) {
    return this.editorRequest(connectionId, id, undefined, "inspection", signal, (item, kernel, active) =>
      inspectRemoteCell(item.tunnel, id, code, cursorPos, kernel.session, active, kernel.needsReady));
  }

  private async editorRequest<T>(
    connectionId: string, id: string, chatId: string | undefined, kind: "completion" | "inspection",
    signal: AbortSignal | undefined, request: (item: Connection, kernel: Kernel, active: AbortSignal) => Promise<T>,
  ) {
    const { item, kernel } = this.kernel(connectionId, id, chatId);
    assertKernelReady(kernel);
    if (kernel.execution) throw problem(409, "Подсказки появятся после выполнения ячейки.");
    kernel[kind]?.abort();
    const controller = new AbortController();
    kernel[kind] = controller;
    const active = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    try {
      const result = await request(item, kernel, active);
      if (!active.aborted) kernel.needsReady = false;
      return result;
    } finally {
      if (kernel[kind] === controller) kernel[kind] = undefined;
    }
  }
  async interruptBrowserCell(connectionId: string, id: string, mutationId: string) {
    const { kernel } = this.kernel(connectionId, id);
    if (kernel.execution?.browserMutationId !== mutationId) return { interrupted: false };
    await this.interrupt(connectionId, id);
    return { interrupted: true };
  }
  // An interrupt received between two code cells must also stop the batch.
  watchKernelInterrupt(connectionId: string, id: string, chatId: string) {
    const { kernel } = this.kernel(connectionId, id, chatId);
    const generation = kernel.interruptGeneration;
    return () => {
      if (kernel.interruptGeneration !== generation)
        throw problem(409, "Выполнение ноутбука прервано.", "JUPYTER_BATCH_INTERRUPTED");
    };
  }
  async interrupt(connectionId: string, id: string, chatId?: string) {
    const { item, kernel } = this.kernel(connectionId, id, chatId);
    return controlKernel(kernel, () => {
      kernel.interruptGeneration = (kernel.interruptGeneration ?? 0) + 1;
      cancelEditorRequests(kernel);
      if (kernel.execution && !kernel.execution.sent) {
        kernel.execution.controller.abort();
        return Promise.resolve(null);
      }
      return item.tunnel.json(kernelUrl(id) + "/interrupt", "POST");
    });
  }
  async restartKernel(connectionId: string, id: string, chatId?: string) {
    const { item, kernel } = this.kernel(connectionId, id, chatId);
    return controlKernel(kernel, async () => {
      cancelEditorRequests(kernel);
      if (kernel.execution && !kernel.execution.sent)
        kernel.execution.controller.abort();
      const result = kernelModel.safeParse(
        await item.tunnel.json(kernelUrl(id) + "/restart", "POST"),
      );
      if (!result.success || result.data.id !== id)
        throw problem(422, "Jupyter не подтвердил перезапуск выбранного ядра.");
      kernel.lifetime.abort(problem(409, "Ядро перезапущено."));
      kernel.lifetime = new AbortController();
      kernel.session = randomUUID();
      kernel.needsReady = true;
      kernel.execution?.controller.abort();
      kernel.execution = undefined;
      return { id, name: kernel.name };
    });
  }
  async closeKernel(connectionId: string, id: string, chatId?: string) {
    const { item, kernel } = this.kernel(connectionId, id, chatId);
    return this.shutdown(item, id, kernel);
  }
  private async shutdown(item: Connection, id: string, kernel: Kernel) {
    if (kernel.closing) return kernel.closing;
    cancelEditorRequests(kernel);
    if (kernel.execution && !kernel.execution.sent)
      kernel.execution.controller.abort();
    const pending = async () => {
      // Leaving a notebook/chat while a restart is pending must still release its kernel.
      if (kernel.control) await kernel.control.catch(() => {});
      try {
        await item.tunnel.json(kernelUrl(id), "DELETE");
      } catch (error) {
        if (!(
          error instanceof Error &&
          "statusCode" in error &&
          error.statusCode === 404
        ))
          throw error;
      }
      kernel.lifetime.abort(problem(409, "Ядро остановлено."));
      kernel.session = randomUUID();
      kernel.execution?.controller.abort();
      item.kernels.delete(id);
    };
    kernel.closing = pending();
    try {
      await kernel.closing;
    } finally {
      kernel.closing = undefined;
    }
  }
  agentCellExecutions(connectionId: string, path: string) {
    const scope = this.notebookFileScope(connectionId);
    return [...this.connections.values()].filter(item => item.fileScope === scope)
      .flatMap(item => [...item.receipts.values()])
      .flatMap(row => !row.done && row.execution?.path === path
        ? [{
            cellId: row.execution.cellId,
            status: row.execution.phase === "preparing" ? "preparing" : row.execution.status,
          }] : []);
  }

  notifyAgentExecution(state: AgentCellExecutionState) {
    const scope = this.connections.get(state.connectionId)?.fileScope;
    if (!scope) return;
    for (const [id, item] of this.connections)
      if (item.fileScope === scope) this.store?.publish("jupyter.execution", id, { path: state.path, agent: true });
  }

  async agentExecutionStatus(connectionId: string, chatId: string, path: string, mutationId: string, waitMs: number) {
    if (!this.connections.has(connectionId))
      throw problem(404, "Подключение Jupyter закрыто. Статус запуска недоступен. Подключитесь заново и проверьте сохранённый результат ячейки перед повторным запуском.", "JUPYTER_CONNECTION_CLOSED");
    const row = this.connection(connectionId).receipts.get(JSON.stringify([chatId, mutationId]));
    if (!row?.execution || row.execution.path !== path)
      throw problem(404, "Запуск ячейки не найден. Проверьте подключение и mutationId.");
    return this.waitForAgentExecution(row.promise, row.execution, waitMs);
  }

  private async waitForAgentExecution(promise: Promise<unknown>, state: AgentCellExecutionState, waitMs: number) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([promise, new Promise(resolve => {
        timer = setTimeout(() => resolve({
          ...state, elapsedMs: Date.now() - state.startedAt, silentMs: Date.now() - state.lastActivityAt,
          nextAction: state.phase === "waiting"
            ? "Inspect notebook claims if the queue persists. Poll jupyter_execution_status with the same connectionId, path, mutationId and waitMs=10000."
            : "Poll jupyter_execution_status with the same connectionId, path, mutationId and waitMs=10000. Silence alone does not establish a hang. Use jupyter_interrupt_kernel only if interruption is intended.",
        }), waitMs);
      })]);
    } finally { clearTimeout(timer); }
  }

  async mutateOnce(
    connectionId: string,
    chatId: string,
    mutationId: string,
    serialized: string,
    perform: () => Promise<unknown>,
    execution?: AgentCellExecutionState,
  ) {
    // Successful and failed mutations are remembered only while their authorized tunnel exists.
    const entries = this.connection(connectionId).receipts;
    const key = JSON.stringify([chatId, mutationId]);
    const hash = createHash("sha256").update(serialized).digest("hex");
    const previous = entries.get(key);
    if (previous) {
      if (previous.hash !== hash)
        throw problem(409, "mutationId уже использован для другой операции.");
      return previous.execution ? this.waitForAgentExecution(previous.promise, previous.execution, 5000) : previous.promise;
    }
    if (entries.size >= 256) {
      const oldest = Array.from(entries).find(([, e]) => e.done);
      if (!oldest)
        throw problem(429, "Слишком много одновременных изменений ноутбука.");
      entries.delete(oldest[0]);
    }
    const receipt: MutationReceipt = {
      chatId,
      hash,
      execution,
      promise: perform(),
      done: false,
    };
    entries.set(key, receipt);
    receipt.promise = receipt.promise.finally(() => {
      receipt.done = true;
      if (execution) this.notifyAgentExecution(execution);
    });
    if (execution) {
      this.notifyAgentExecution(execution);
      return this.waitForAgentExecution(receipt.promise, execution, 5000);
    }
    return receipt.promise;
  }
  async closeChat(chatId: string) {
    await Promise.all(
      Array.from(this.connections, async ([connectionId, item]) => {
        for (const [key, record] of item.receipts)
          if (record.chatId === chatId) item.receipts.delete(key);
        // Starting promises are included so closing a chat cannot orphan a new kernel.
        const pendingKernels = item.agentKernels.get(chatId);
        if (!pendingKernels) return;
        item.agentKernels.delete(chatId);
        await Promise.allSettled(
          Array.from(pendingKernels, async (kernel) => {
            const { id } = await kernel.started;
            await this.closeKernel(connectionId, id, chatId);
          }),
        );
      }),
    );
  }
}
