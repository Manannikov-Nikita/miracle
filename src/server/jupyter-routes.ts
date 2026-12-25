import { z } from "zod";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { connectionInput, JUPYTER_MAX_BYTES } from "./jupyter-ssh.js";
import { JupyterService } from "./jupyter-service.js";
import { createJupyterAgentService } from "./jupyter-agent.js";

const pathInput = z.string().max(4096);
const filePath = pathInput.min(1);
const notebookPath = pathInput.refine(
  (path) => path.endsWith(".ipynb"),
  "Выберите файл .ipynb.",
);
const searchQuery = z.discriminatedUnion("filesOnly", [
  z.object({
    filesOnly: z.literal("1"),
    q: z.string().trim().max(200).default(""),
    path: pathInput.default(""),
    excludePath: filePath.optional(),
    namesOnly: z.undefined().optional(),
  }),
  z.object({
    filesOnly: z.undefined().optional(),
    q: z.string().trim().min(1).max(200),
    path: pathInput.default(""),
    excludePath: notebookPath.optional(),
    namesOnly: z.literal("1").optional(),
  }),
]);
export function registerJupyterRoutes(
  app: FastifyInstance,
  need: (req: FastifyRequest) => void,
  runtime = new JupyterService(),
) {
  const root = "/api/jupyter/connections",
    base = root + "/:id";
  const agent = createJupyterAgentService(runtime);
  const reap = setInterval(() => runtime.reapIdle(), 60_000).unref();
  app.addHook("onClose", async () => {
    clearInterval(reap);
    await runtime.close();
  });
  function params(req: FastifyRequest) {
    need(req);
    return req.params as { id: string; kid: string };
  }
  app.post(root, async (req) => {
    need(req);
    return runtime.connect(connectionInput.parse(req.body));
  });
  app.delete(base, async (req) => {
    await runtime.disconnect(params(req).id);
    return { ok: true };
  });
  app.get(base + "/contents", async (req) => {
    const { id } = params(req);
    const { path, content } = z.object({
      path: pathInput.default(""),
      content: z.enum(["0", "1"]).optional(),
    }).parse(req.query);
    return runtime.getContents(id, path, content !== "0");
  });
  app.get(base + "/files", async (req) => {
    const { id } = params(req);
    const { path } = z.object({ path: filePath }).parse(req.query);
    return runtime.openFile(id, path);
  });
  app.delete(base + "/files", async (req) => {
    const { id } = params(req);
    const { path, expectedLastModified } = z.object({
      path: filePath, expectedLastModified: z.string().min(1).max(128),
    }).parse(req.query);
    await runtime.deleteFile(id, path, expectedLastModified);
    return { ok: true };
  });
  app.post(base + "/directories", async (req) => {
    const { id } = params(req);
    const { path } = z.object({ path: pathInput }).parse(req.body);
    return runtime.createDirectory(id, path);
  });
  app.patch(base + "/directories", async (req) => {
    const { id } = params(req);
    const { path, name, expectedLastModified } = z.object({
      path: pathInput, name: z.string(), expectedLastModified: z.string().min(1).max(128),
    }).parse(req.body);
    return runtime.renameDirectory(id, path, name, expectedLastModified);
  });
  app.delete(base + "/directories", async (req) => {
    const { id } = params(req);
    const { path, expectedLastModified } = z.object({
      path: pathInput, expectedLastModified: z.string().min(1).max(128),
    }).parse(req.query);
    await runtime.deleteDirectory(id, path, expectedLastModified);
    return { ok: true };
  });
  app.post(base + "/files", async (req) => {
    const { id } = params(req);
    const { path } = z.object({ path: filePath }).parse(req.body);
    return runtime.createFile(id, path);
  });
  app.put(base + "/files", { bodyLimit: JUPYTER_MAX_BYTES }, async (req) => {
    const { id } = params(req);
    const { path, content, expectedLastModified } = z
      .object({
        path: filePath,
        content: z.string(),
        expectedLastModified: z.string().min(1).max(128),
      })
      .parse(req.body);
    return runtime.saveFile(id, path, content, expectedLastModified);
  });
  app.get(base + "/files/download", async (req, reply) => {
    const { id } = params(req);
    const { path } = z.object({ path: filePath }).parse(req.query);
    const controller = new AbortController();
    reply.raw.once("close", () => controller.abort());
    const asset = await runtime.downloadFile(id, path, controller.signal);
    const name = encodeURIComponent(path.split("/").at(-1)!).replace(
      /['()*]/g,
      (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase(),
    );
    return reply
      .header("Content-Disposition", "attachment; filename*=UTF-8''" + name)
      .header("X-Content-Type-Options", "nosniff")
      .type("application/octet-stream")
      .send(asset);
  });
  app.post(base + "/files/download", async (req, reply) => {
    const { id } = params(req);
    const { path, directory } = z.object({ path: filePath, directory: pathInput }).parse(req.body);
    const controller = new AbortController();
    reply.raw.once("close", () => controller.abort());
    const file = await runtime.downloadToProject(id, path, directory, controller.signal);
    reply.code(201);
    return file;
  });
  app.get(base + "/search", async (req, reply) => {
    const { id } = params(req);
    const { q, path, excludePath, namesOnly, filesOnly } = searchQuery.parse(req.query);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    reply.raw.once("close", cancel);
    try {
      return await runtime.searchNotebooks(
        id,
        q,
        path,
        excludePath,
        controller.signal,
        filesOnly ? "files" : namesOnly ? "names" : "content",
      );
    } finally {
      reply.raw.off("close", cancel);
    }
  });
  app.post(base + "/contents", async (req) => {
    const { id } = params(req),
      { path, name } = z.object({ path: pathInput, name: z.string().optional() }).parse(req.body);
    return runtime.createNotebook(id, path, name);
  });
  app.patch(base + "/contents", async (req) => {
    const { id } = params(req);
    const { path, name, expectedLastModified } = z.object({
      path: notebookPath,
      name: z.string(),
      expectedLastModified: z.string().min(1).max(128),
    }).parse(req.body);
    return runtime.renameNotebook(id, path, name, expectedLastModified);
  });
  app.put(base + "/contents", { bodyLimit: JUPYTER_MAX_BYTES }, async (req) => {
    const { id } = params(req);
    const { path, content, expectedLastModified } = z
      .object({
        path: notebookPath,
        content: z
          .object({ cells: z.array(z.unknown()), nbformat: z.literal(4) })
          .passthrough(),
        expectedLastModified: z.string().min(1).max(128),
      })
      .parse(req.body);
    return runtime.saveNotebook(id, path, content, expectedLastModified);
  });
  app.post(base + "/kernels", async (req) => {
    const { id } = params(req),
      { name, path } = z
        .object({ name: z.string().min(1).max(255), path: notebookPath })
        .parse(req.body);
    return runtime.startKernel(id, name, path);
  });
  app.get(base + "/agent-executions", async (req) => {
    const { id } = params(req);
    const { path } = z.object({ path: notebookPath }).parse(req.query);
    return runtime.agentCellExecutions(id, path);
  });
  const executionId = z.string().min(1).max(160);
  const executionInput = z.union([
    z.strictObject({ path: notebookPath, cellId: z.string().min(1).max(200), mutationId: executionId }),
    z.strictObject({ code: z.string().max(1024 * 1024) }),
  ]);
  app.post(base + "/kernels/:kid/execute", async (req) => {
    const { id, kid } = params(req);
    const input = executionInput.parse(req.body);
    return "code" in input
      ? runtime.executeBrowserCode(id, kid, input.code)
      : runtime.runBrowserCell(id, kid, input);
  });
  const execution = base + "/kernels/:kid/executions/:mutationId";
  function executionParams(req: FastifyRequest) {
    need(req);
    return z.object({ id: z.string(), kid: z.string(), mutationId: executionId }).parse(req.params);
  }
  app.get(execution, async (req) => {
    const { id, kid, mutationId } = executionParams(req);
    return runtime.browserExecutionStatus(id, kid, mutationId);
  });
  app.delete(execution, async (req) => {
    const { id, kid, mutationId } = executionParams(req);
    return runtime.cancelBrowserExecution(id, kid, mutationId);
  });
  const editorRequest = z.object({
    code: z.string().max(256 * 1024),
    cursorPos: z.number().int().nonnegative(),
  });
  for (const action of ["complete", "inspect"] as const) {
    app.post(base + "/kernels/:kid/" + action, async (req, reply) => {
      const { id, kid } = params(req);
      const { code, cursorPos } = editorRequest.parse(req.body);
      const controller = new AbortController();
      const cancel = () => controller.abort();
      reply.raw.once("close", cancel);
      try {
        return await runtime[action](id, kid, code, cursorPos, controller.signal);
      } finally {
        reply.raw.off("close", cancel);
      }
    });
  }
  app.post(base + "/kernels/:kid/interrupt", async (req) => {
    const { id, kid } = params(req);
    const input = z.strictObject({ mutationId: executionId.optional() }).parse(req.body ?? {});
    if (input.mutationId) return runtime.interruptBrowserCell(id, kid, input.mutationId);
    await runtime.interrupt(id, kid);
    return { ok: true };
  });
  app.delete(base + "/kernels/:kid", async (req) => {
    const { id, kid } = params(req);
    await runtime.closeKernel(id, kid);
    return { ok: true };
  });
  app.post(base + "/kernels/:kid/restart", async (req) => {
    const { id, kid } = params(req);
    return runtime.restartKernel(id, kid);
  });
  return agent;
}
