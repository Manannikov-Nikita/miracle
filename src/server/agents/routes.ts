import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AgentManager } from "./manager.js";
import { callMiracleTool } from "./tools.js";
import { resolveMcpCall } from "./tool-search.js";
import { toolDiagnostic } from "./tool-diagnostics.js";
import { readAgentImage } from "./images.js";
import { subagentIdPattern } from "./subagent-stop.js";
import { miracleVersion } from "./guide-pages.js";

export function registerAgentRoutes(
  app: FastifyInstance,
  manager: AgentManager,
  need: (req: FastifyRequest) => void,
) {
  const id = (req: FastifyRequest) =>
    z.uuid().parse((req.params as { id: string }).id);
  const windowRequest = z.object({ viewId: z.uuid(), id: z.uuid() });
  app.get("/api/agent-windows/:viewId/requests/:id", async (req, reply) => {
    need(req);
    const { viewId, id } = windowRequest.parse(req.params);
    reply.header("Cache-Control", "no-store");
    return manager.windows.action(viewId, id);
  });
  app.post("/api/agent-windows/:viewId/requests/:id", { bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    need(req);
    const { viewId, id } = windowRequest.parse(req.params);
    manager.windows.reply(viewId, id, req.body);
    return reply.code(204).send();
  });
  app.patch("/api/chats/:id", async (req) => {
    need(req);
    return manager.updateChat(id(req), req.body);
  });
  app.post(
    "/api/chats/:id/messages",
    { bodyLimit: 29 * 1024 * 1024 },
    async (req, reply) => {
      need(req);
      const turn = manager.start(id(req), req.body);
      reply.code(202);
      return turn;
    },
  );
  app.get("/api/chats/:chatId/images/:imageId", async (req, reply) => {
    need(req);
    const params = z
      .object({ chatId: z.uuid(), imageId: z.string().regex(/^[a-f0-9]{64}$/) })
      .parse(req.params);
    const image = readAgentImage(manager.store, params.chatId, params.imageId);
    reply
      .type(image.mimeType)
      .header("X-Content-Type-Options", "nosniff")
      .header("Cache-Control", "private, no-store");
    return reply.send(image.bytes);
  });
  app.post("/api/agent-turns/:id/cancel", async (req) => {
    need(req);
    return manager.cancel(id(req));
  });
  app.post("/api/chats/:chatId/turns/:turnId/workers/:workerId/cancel", async (req) => {
    need(req);
    const { chatId, turnId, workerId } = z.object({
      chatId: z.uuid(),
      turnId: z.uuid(),
      workerId: z.string().regex(subagentIdPattern),
    }).parse(req.params);
    const { stopId } = z.strictObject({ stopId: z.uuid() }).parse(req.body);
    return manager.cancelSubagent(chatId, turnId, workerId, stopId);
  });
  app.post(
    "/api/agent-turns/:id/steer",
    { bodyLimit: 29 * 1024 * 1024 },
    async (req) => {
      need(req);
      return manager.steer(id(req), req.body);
    },
  );
  app.post("/api/agent-questions/:id", async (req) => {
    need(req);
    return manager.answerQuestion(id(req), req.body);
  });
  app.post("/api/chats/:chatId/walkthroughs/:messageId", async (req) => {
    need(req);
    const { chatId, messageId } = z.object({ chatId: z.uuid(), messageId: z.uuid() }).parse(req.params);
    return manager.walkthroughs.interact(chatId, messageId, req.body);
  });
  app.post("/api/agent-approvals/:id", async (req) => {
    need(req);
    return manager.respond(
      id(req),
      z.object({ decision: z.enum(["allow", "deny"]) }).parse(req.body)
        .decision,
    );
  });
  // Allow bursts from parallel local tools. Never key the limit by a bearer
  // token supplied by an unauthenticated caller.
  const mcpRoute = { config: { rateLimit: { max: 240 } } };
  app.post("/agent/mcp", mcpRoute, async (req, reply) => {
    const active = manager.authenticate(req.headers.authorization);
    const body = z
      .object({
        jsonrpc: z.literal("2.0"),
        id: z.union([z.string(), z.number()]).optional(),
        method: z.string(),
        params: z.record(z.string(), z.unknown()).optional(),
      })
      .parse(req.body);
    if (body.id === undefined) {
      reply.code(202);
      return reply.send();
    }
    const response = (result: unknown) => ({
      jsonrpc: "2.0",
      id: body.id,
      result,
    });
    const readerSocket = req.headers["x-miracle-reader"] === "1";
    switch (body.method) {
      case "initialize":
        return response({
          protocolVersion: [
            "2024-11-05",
            "2025-03-26",
            "2025-06-18",
            "2025-11-25",
          ].includes(String(body.params?.protocolVersion))
            ? body.params!.protocolVersion
            : "2025-03-26",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "miracle", version: miracleVersion },
          instructions:
            'Use Miracle tools for this project. Never edit its internal database files. For guides bundled with this version, use search_tools({query:"guides"}), then read_tool with the guide name. Omit section for the index.',
        });
      case "ping":
        return response({});
      case "tools/list":
        return response({ tools: manager.exposedTools(active, readerSocket) });
      case "tools/call": {
        let diagnosticName = body.params?.name;
        const activityId = randomUUID();
        try {
          const params = z
            .object({
              name: z.string(),
              arguments: z.record(z.string(), z.unknown()).optional(),
            })
            .parse(body.params);
          const claudeReader = params.name === "read_as_helper" && active.nativeReaders?.provider === "claude";
          const reader = claudeReader || manager.nativeReader(active, body.params?._meta, readerSocket);
          const threadId = (body.params?._meta as { threadId?: unknown } | undefined)?.threadId;
          const children = active.nativeReaders?.children;
          const readerId = claudeReader && children?.size === 1 ? [...children][0]
            : reader && active.nativeReaders?.provider === "codex" && typeof threadId === "string" ? threadId : undefined;
          const action = resolveMcpCall(
            manager.availableTools(active, reader),
            claudeReader ? "read_tool" : params.name,
            params.arguments,
          );
          diagnosticName = action.name;
          const value = await callMiracleTool(
            manager,
            active,
            action.name,
            action.input,
            activityId,
            reader,
            readerId,
          );
          return response({
            content: [{ type: "text", text: JSON.stringify(value) }],
            isError: false,
            _meta: { "miracle/activityId": activityId },
          });
        } catch (error) {
          return response({
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  toolDiagnostic(active, error, diagnosticName),
                ),
              },
            ],
            isError: true,
            _meta: { "miracle/activityId": activityId },
          });
        }
      }
      default:
        return {
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32601, message: "Method not found" },
        };
    }
  });
  app.get("/agent/mcp", mcpRoute, async (req, reply) => {
    manager.authenticate(req.headers.authorization);
    reply.header("Allow", "POST, DELETE").code(405);
    return { error: "Use stateless POST requests" };
  });
  app.delete("/agent/mcp", mcpRoute, async (req, reply) => {
    manager.authenticate(req.headers.authorization);
    reply.code(204);
    return reply.send();
  });
  app.addHook("preClose", async () => {
    await manager.close();
  });
}
