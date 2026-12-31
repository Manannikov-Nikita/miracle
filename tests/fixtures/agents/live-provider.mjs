#!/usr/bin/env node
// Copied to an executable named "codex" or "claude". Use the real stdio MCP
// configuration supplied by Miracle; the provider never gets an HTTP token.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const codex = basename(process.argv[1]) === "codex";
if (args.includes("--version")) {
  console.log(codex ? "codex-cli 0.167.0" : "2.1.200 (Claude Code)");
  process.exit(0);
}
if (args.includes("--help")) {
  console.log(
    "--stdio --input-format --output-format --include-partial-messages --permission-prompt-tool --mcp-config --resume",
  );
  process.exit(0);
}

const send = (data) => console.log(JSON.stringify(data));
const session = "live-session";
function children(prompt, turnId) {
  const item = (value, phase = "completed") =>
    send({
      method: "item/" + phase,
      params: { threadId: session, turnId, item: value },
    });
  const child = (id, done) => {
    if (codex) {
      item({
        type: "subAgentActivity",
        id: id + (done ? "-end" : "-start"),
        agentThreadId: id,
        kind: done ? "completed" : "started",
      });
    } else {
      send({
        type: "system",
        task_id: id,
        tool_use_id: "tool-" + id,
        ...(done
          ? { subtype: "task_notification", status: "completed" }
          : { subtype: "task_started", task_type: "local_agent" }),
      });
    }
  };
  child("one", false);
  child("two", false);
  child("one", true);
  if (prompt === "children-running") return;
  if (prompt === "children-foreground") {
    if (codex)
      send({
        method: "turn/completed",
        params: {
          threadId: "two",
          turn: { id: "child-turn", status: "completed" },
        },
      });
    else
      send({
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "tool-two" }],
        },
        tool_use_result: { status: "completed" },
      });
  } else child("two", true);
  if (prompt === "children-pending") {
    if (codex)
      item(
        { type: "collabAgentToolCall", tool: "spawnAgent", id: "spawn" },
        "started",
      );
    else
      send({
        type: "assistant",
        message: {
          content: [{ type: "tool_use", name: "Agent", id: "spawn" }],
        },
      });
  }
  if (prompt === "children-unknown") child(undefined, false);
  if (prompt === "children-restarted") {
    if (codex) {
      send({
        method: "turn/started",
        params: { threadId: "one", turn: { id: "new" } },
      });
      send({
        method: "turn/completed",
        params: {
          threadId: "one",
          turn: { id: "old", status: "completed" },
        },
      });
    } else send({ type: "system", subtype: "task_progress", task_id: "one" });
  }
  if (prompt === "children-late") setTimeout(() => child("late", false), 30);
}
let server,
  responses,
  turns = 0,
  init = 0,
  threads = 0;
let resumed = args.includes("--resume");
function option(key) {
  const prefix = "mcp_servers.miracle." + key + "=";
  return JSON.parse(
    args.find((a) => a.startsWith(prefix)).slice(prefix.length),
  );
}
async function ping(prompt) {
  if (!server) {
    if (
      process.env.MIRACLE_AGENT_MCP_TOKEN ||
      args.some((a) => a.includes("live-token-"))
    )
      throw new Error("credential passed to provider");
    const config = codex
      ? { command: option("command"), args: option("args") }
      : JSON.parse(args[args.indexOf("--mcp-config") + 1]).mcpServers.miracle;
    server = spawn(config.command, config.args, {
      stdio: ["pipe", "pipe", "inherit"],
    });
    responses = createInterface({ input: server.stdout })[
      Symbol.asyncIterator
    ]();
  }
  const params = {
    prompt,
    pid: process.pid,
    relay: server.pid,
    turns,
    init,
    threads,
    resumed,
  };
  server.stdin.write(
    JSON.stringify({ jsonrpc: "2.0", id: turns, method: "ping", params }) +
      "\n",
  );
  const reply = JSON.parse((await responses.next()).value);
  if (reply.id !== turns || !reply.result?.ok)
    throw new Error("MCP ping failed");
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, type, message } = JSON.parse(line);
  const respond = (result) => send({ id, result });
  if (method === "initialize") {
    init++;
    respond({ userAgent: "fixture/1.0" });
  } else if (method === "config/read") {
    if (existsSync("invalid-config"))
      send({ id, error: { code: -32602, message: "Invalid configuration" } });
    else respond({ config: {} });
  } else if (method === "thread/start" || method === "thread/resume") {
    threads++;
    resumed = params.threadId === session;
    respond({ thread: { id: session } });
  } else if (method === "turn/interrupt") process.exit(0);
  else if (method === "turn/start" || type === "user") {
    const prompt = codex ? params.input[0].text : message.content;
    const turnId = "turn-" + ++turns;
    if (codex) respond({ turn: { id: turnId } });
    else if (turns === 1)
      send({ type: "system", subtype: "init", session_id: session });
    await ping(prompt);
    if (prompt === "wait") continue;
    if (prompt === "crash") process.exit(3);
    if (prompt.startsWith("children-")) children(prompt, turnId);
    if (codex) {
      send({
        method: "item/completed",
        params: {
          threadId: session,
          turnId,
          item: { type: "agentMessage", id: turnId, text: prompt },
        },
      });
      send({
        method: "turn/completed",
        params: {
          threadId: session,
          turn: { id: turnId, status: "completed" },
        },
      });
    } else
      send({
        type: "result",
        subtype: "success",
        session_id: session,
        is_error: false,
        result: prompt,
      });
  }
}
server?.stdin.end();
