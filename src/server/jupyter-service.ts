import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type {
  JupyterConnectionInput,
  JupyterKernelSpec,
} from "../shared/jupyter.js";
import { problem } from "./project-store.js";
import {
  contentsPath,
  JUPYTER_MAX_BYTES,
  openJupyterTunnel,
  type JupyterTunnel,
} from "./jupyter-ssh.js";
import { completeRemoteCell, executeRemoteCell } from "./jupyter-kernel.js";
import { searchRemoteNotebooks } from "./jupyter-search.js";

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
const kernelUrl = (id: string) => "api/kernels/" + encodeURIComponent(id);

interface Kernel {
  name: string;
  needsReady: boolean;
  session: string;
  chatId?: string;
  execution?: { controller: AbortController; sent: boolean };
  completion?: AbortController;
  control?: Promise<unknown>;
  closing?: Promise<void>;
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
  chatId: string;
  hash: string;
  promise: Promise<unknown>;
  done: boolean;
}
interface Connection {
  search?: AbortController;
  receipts: Map<string, MutationReceipt>;
  sshHost: string;
  tunnel: JupyterTunnel;
  specs: JupyterKernelSpec[];
  kernels: Map<string, Kernel>;
  starting: Set<Promise<{ id: string }>>;
  agentKernels: Map<string, Map<string, Promise<{ id: string }>>>;
  lastUsed: number;
}

/** One runtime belongs to one open Miracle project. Only browser routes can open a tunnel. */
export class JupyterService {
  private connections = new Map<string, Connection>();
  private saves = new Set<string>();
  private opening = 0;

  async connect(input: JupyterConnectionInput) {
    if (this.connections.size + this.opening >= 12)
      throw problem(429, "Закройте одно из подключений Jupyter.");
    ++this.opening;
    try {
      const tunnel = await openJupyterTunnel(input);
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
        this.connections.set(id, {
          sshHost: input.sshHost,
          tunnel,
          specs: kernels,
          kernels: new Map(),
          starting: new Set(),
          agentKernels: new Map(),
          receipts: new Map(),
          lastUsed: Date.now(),
        });
        return { id, kernels };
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
      sshHost: item.sshHost,
      kernels: item.specs,
    }));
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
    this.connections.delete(id);
    item.search?.abort();
    for (const kernel of item.kernels.values()) kernel.completion?.abort();
    try {
      await Promise.allSettled(item.starting);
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
  getContents(connectionId: string, path: string) {
    return this.connection(connectionId).tunnel.json(contentsPath(path));
  }
  async searchNotebooks(
    connectionId: string,
    query: string,
    path: string,
    excludePath: string | undefined,
    signal: AbortSignal,
  ) {
    const item = this.connection(connectionId);
    item.search?.abort();
    const search = new AbortController();
    item.search = search;
    try {
      return await searchRemoteNotebooks(
        item.tunnel,
        connectionId,
        item.sshHost,
        query,
        path,
        excludePath,
        AbortSignal.any([search.signal, signal]),
      );
    } finally {
      if (item.search === search) item.search = undefined;
    }
  }
  async createNotebook(connectionId: string, path: string) {
    const item = this.connection(connectionId);
    const created = contentMetadata.parse(
      await item.tunnel.json(contentsPath(path), "POST", { type: "notebook" }),
    );
    return item.tunnel.json(contentsPath(created.path));
  }
  async saveNotebook(
    connectionId: string,
    path: string,
    content: unknown,
    expectedLastModified: string,
  ) {
    const item = this.connection(connectionId);
    const target = contentsPath(path);
    if (Buffer.byteLength(JSON.stringify(content)) >= JUPYTER_MAX_BYTES)
      throw problem(
        413,
        "Ноутбук с сохранёнными результатами превышает 16 МиБ.",
      );
    const lockKey = JSON.stringify([item.tunnel.serverKey, path]);
    if (this.saves.has(lockKey))
      throw problem(409, "Сохранение ноутбука уже выполняется.");
    this.saves.add(lockKey);
    try {
      const previous = contentMetadata.parse(
        await item.tunnel.json(target + "?content=0"),
      );
      if (expectedLastModified !== previous.last_modified)
        throw problem(
          409,
          "Ноутбук изменён на сервере. Откройте его заново перед сохранением.",
        );
      const saved = contentMetadata.parse(
        await item.tunnel.json(target, "PUT", {
          type: "notebook",
          format: "json",
          content,
        }),
      );
      return { ok: true, lastModified: saved.last_modified };
    } finally {
      this.saves.delete(lockKey);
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
        name,
        needsReady: true,
        session: randomUUID(),
        chatId,
      });
      return result;
    };
    const pending = start();
    item.starting.add(pending);
    try {
      return await pending;
    } finally {
      item.starting.delete(pending);
    }
  }
  async agentKernel(
    connectionId: string,
    chatId: string,
    name: string,
    path: string,
    create = true,
  ) {
    const item = this.connection(connectionId),
      key = JSON.stringify([path, name]);
    const owned =
      item.agentKernels.get(chatId) ??
      new Map<string, Promise<{ id: string }>>();
    let pending = owned.get(key);
    if (!pending) {
      if (!create)
        throw problem(404, "Для этого чата и ноутбука ядро не запущено.");
      pending = this.startKernel(connectionId, name, path, chatId);
      item.agentKernels.set(chatId, owned);
      owned.set(key, pending);
    }
    try {
      return await pending;
    } catch (error) {
      if (owned.get(key) === pending) owned.delete(key);
      throw error;
    }
  }
  async closeAgentKernel(
    connectionId: string,
    chatId: string,
    name: string,
    path: string,
  ) {
    const { id } = await this.agentKernel(
      connectionId,
      chatId,
      name,
      path,
      false,
    );
    await this.closeKernel(connectionId, id, chatId);
    this.connection(connectionId)
      .agentKernels.get(chatId)
      ?.delete(JSON.stringify([path, name]));
  }
  async execute(
    connectionId: string,
    id: string,
    code: string,
    chatId?: string,
    signal?: AbortSignal,
  ) {
    const { item, kernel } = this.kernel(connectionId, id, chatId);
    assertKernelReady(kernel);
    if (signal?.aborted) throw problem(409, "Выполнение отменено.");
    if (kernel.execution)
      throw problem(409, "Дождитесь завершения текущей ячейки.");
    const execution = { controller: new AbortController(), sent: false };
    const session = kernel.session;
    kernel.execution = execution;
    kernel.completion?.abort();
    const runSignal = execution.controller.signal;
    try {
      const outcome = await executeRemoteCell(
        item.tunnel,
        id,
        code,
        session,
        signal ? AbortSignal.any([runSignal, signal]) : runSignal,
        kernel.needsReady,
        () => {
          execution.sent = true;
        },
      ).then(
        (result) => ({ ok: true as const, result }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      // Discard the old process's reply only after Jupyter confirms a restart or shutdown.
      if (kernel.control) await kernel.control.catch(() => {});
      if (kernel.closing) await kernel.closing.catch(() => {});
      if (kernel.session !== session)
        throw problem(409, "Сеанс выполнения ядра завершён.");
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
  async complete(
    connectionId: string,
    id: string,
    code: string,
    cursorPos: number,
    signal: AbortSignal | undefined,
    chatId?: string,
  ) {
    const { item, kernel } = this.kernel(connectionId, id, chatId);
    assertKernelReady(kernel);
    if (kernel.execution)
      throw problem(409, "Подсказки появятся после выполнения ячейки.");
    kernel.completion?.abort();
    const completion = new AbortController();
    kernel.completion = completion;
    try {
      return await completeRemoteCell(
        item.tunnel,
        id,
        code,
        cursorPos,
        kernel.session,
        signal
          ? AbortSignal.any([completion.signal, signal])
          : completion.signal,
      );
    } finally {
      if (kernel.completion === completion) kernel.completion = undefined;
    }
  }
  async interrupt(connectionId: string, id: string, chatId?: string) {
    const { item, kernel } = this.kernel(connectionId, id, chatId);
    return controlKernel(kernel, () => {
      kernel.completion?.abort();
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
      kernel.completion?.abort();
      if (kernel.execution && !kernel.execution.sent)
        kernel.execution.controller.abort();
      const result = kernelModel.safeParse(
        await item.tunnel.json(kernelUrl(id) + "/restart", "POST"),
      );
      if (!result.success || result.data.id !== id)
        throw problem(422, "Jupyter не подтвердил перезапуск выбранного ядра.");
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
    kernel.completion?.abort();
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
  async mutateOnce(
    connectionId: string,
    chatId: string,
    mutationId: string,
    serialized: string,
    perform: () => Promise<unknown>,
  ) {
    // Successful and failed mutations are remembered only while their authorized tunnel exists.
    const entries = this.connection(connectionId).receipts;
    const key = JSON.stringify([chatId, mutationId]);
    const hash = createHash("sha256").update(serialized).digest("hex");
    const previous = entries.get(key);
    if (previous) {
      if (previous.hash !== hash)
        throw problem(409, "mutationId уже использован для другой операции.");
      return previous.promise;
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
      promise: perform(),
      done: false,
    };
    entries.set(key, receipt);
    try {
      return await receipt.promise;
    } finally {
      receipt.done = true;
    }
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
          Array.from(pendingKernels.values(), async (pending) => {
            const { id } = await pending;
            await this.closeKernel(connectionId, id, chatId);
          }),
        );
      }),
    );
  }
}
