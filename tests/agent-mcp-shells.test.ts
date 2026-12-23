import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { AgentMcpSettings, AgentProvider } from "../src/shared/agents.js";
import { startClaudeTurn } from "../src/server/agents/claude.js";
import { startCodexTurn } from "../src/server/agents/codex.js";

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const miracle = {
  url: "http://127.0.0.1/agent/mcp",
  token: "fixture-miracle-token",
};
const settings: AgentMcpSettings = {
  disabled: [],
  servers: [
    {
      type: "http",
      enabled: true,
      name: "docs",
      url: "https://docs.example.test/mcp",
      tokenEnv: "DOCS_TOKEN",
    },
    {
      type: "stdio",
      enabled: true,
      name: "local",
      command: 'node "local toolkit.mjs" --read-only',
      env: ["DOCS_REGION"],
    },
    {
      type: "http",
      enabled: false,
      name: "omitted",
      url: "https://omitted.example.test/mcp",
      tokenEnv: "OMITTED_NOT_CONFIGURED",
    },
  ],
};

// Capture the real process boundary, then complete a synthetic turn using
// the same local JSON protocol fixture as the context adapter tests.
async function launch(
  provider: AgentProvider,
  options: { workerMode?: "read" | "edit"; exclusive?: boolean; approvalPolicy?: string } = {},
) {
  const cwd = await mkdtemp(join(tmpdir(), "miracle-shells-"));
  try {
    const wrapper = join(cwd, "cli.mjs");
    const fixture = new URL(
      "./fixtures/agents/context-provider.mjs",
      import.meta.url,
    );
    await writeFile(join(cwd, "messages.json"), "{}");
    await writeFile(
      wrapper,
      `
      import { writeFileSync } from "node:fs";
      if (process.env.MIRACLE_AGENT_MCP_TOKEN !== "fixture-miracle-token" ||
          process.env.DOCS_TOKEN !== "fixture-docs-token" ||
          process.env.DOCS_REGION !== "fixture-env-value") process.exit(8);
      writeFileSync("args.json", JSON.stringify(process.argv.slice(2)));
      await import(${JSON.stringify(fixture.href)});
    `,
    );
    const start = provider === "codex" ? startCodexTurn : startClaudeTurn;
    const turn = start({
      provider,
      command: [
        "FIXTURE_PROVIDER=" + provider,
        "FIXTURE_MESSAGES=messages.json",
        "CODEX_HOME=" + quote(cwd),
        "DOCS_TOKEN=fixture-docs-token",
        "DOCS_REGION=fixture-env-value",
        quote(process.execPath),
        quote(wrapper),
        ...(options.approvalPolicy ? ["-a", options.approvalPolicy] : []),
      ].join(" "),
      cwd,
      prompt: "Fixture",
      workerMode: options.workerMode,
      mcp: miracle,
      mcpSettings: { ...settings, exclusive: options.exclusive },
      onEvent() {},
    });
    await turn.completion;
    const args: string[] = JSON.parse(
      await readFile(join(cwd, "args.json"), "utf8"),
    );
    expect(args.join(" ")).not.toMatch(
      /omitted|fixture-miracle-token|fixture-docs-token|fixture-env-value/,
    );
    return args;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

function codexServers(args: string[]) {
  const servers: Record<string, unknown> = {};
  args.forEach((value, i) => {
    if (args[i - 1] !== "-c" || !value.startsWith("mcp_servers.")) return;
    const split = value.indexOf("=");
    servers[value.slice("mcp_servers.".length, split)] = JSON.parse(
      value.slice(split + 1),
    );
  });
  expect(servers).toMatchObject({
    "miracle.url": miracle.url,
    "miracle.bearer_token_env_var": "MIRACLE_AGENT_MCP_TOKEN",
    "miracle.enabled": true,
    "miracle.required": true,
  });
  return servers;
}

function claudeServers(args: string[]) {
  expect(args.filter((arg) => arg === "--mcp-config")).toHaveLength(1);
  const { mcpServers } = JSON.parse(args[args.indexOf("--mcp-config") + 1]);
  expect(mcpServers.miracle).toMatchObject({
    type: "http",
    url: miracle.url,
    headers: { Authorization: "Bearer ${MIRACLE_AGENT_MCP_TOKEN}" },
  });
  return mcpServers;
}

it("configures Codex HTTP and stdio servers with environment names and quoted arguments", async () => {
  const args = await launch("codex");
  expect(codexServers(args)).toMatchObject({
    "docs.enabled": true,
    "docs.url": "https://docs.example.test/mcp",
    "docs.bearer_token_env_var": "DOCS_TOKEN",
    "local.enabled": true,
    "local.command": "node",
    "local.args": ["local toolkit.mjs", "--read-only"],
    "local.env_vars": ["DOCS_REGION"],
  });
});

it.each([false, true])(
  "loads Claude profile servers with exclusive mode set to %s",
  async (exclusive) => {
    const args = await launch("claude", { exclusive });
    expect(args.includes("--strict-mcp-config")).toBe(exclusive);
    expect(claudeServers(args)).toMatchObject({
      docs: {
        type: "http",
        url: "https://docs.example.test/mcp",
        headers: { Authorization: "Bearer ${DOCS_TOKEN}" },
      },
      local: {
        command: "node",
        args: ["local toolkit.mjs", "--read-only"],
        env: { DOCS_REGION: "${DOCS_REGION}", MIRACLE_AGENT_MCP_TOKEN: "" },
      },
    });
  },
);

it.each(["codex", "claude"] as const)(
  "keeps added MCP servers out of %s writers",
  async (provider) => {
    const args = await launch(provider, { workerMode: "edit" });
    if (provider === "claude") {
      expect(args).toContain("--strict-mcp-config");
      expect(Object.keys(claudeServers(args))).toEqual(["miracle"]);
    } else {
      expect(
        Object.keys(codexServers(args)).every((key) =>
          key.startsWith("miracle."),
        ),
      ).toBe(true);
    }
  },
);

it.each([undefined, "on-request"] as const)(
  "inherits the parent Codex approval policy (%s) without granting native editing tools",
  async approvalPolicy => {
    const root = await launch("codex", { approvalPolicy });
    const writer = await launch("codex", { approvalPolicy, workerMode: "edit" });
    const reader = await launch("codex", { approvalPolicy, workerMode: "read" });
    const policies = (args: string[]) => args.filter(arg => arg.startsWith("approval_policy="));
    expect(policies(root)).toEqual(approvalPolicy ? ['approval_policy="on-request"'] : []);
    expect(policies(writer)).toEqual(policies(root));
    expect(policies(reader).at(-1)).toBe('approval_policy="never"');
    for (const args of [reader, writer]) {
      expect(args).toEqual(expect.arrayContaining([
        'sandbox_mode="read-only"', "features.shell_tool=false", "features.unified_exec=false",
        "features.multi_agent=false", "features.multi_agent_v2=false", 'web_search="disabled"',
      ]));
    }
  },
);
