import { z } from "zod";
import type { AgentMcpSettings, AgentProvider } from "../../shared/agents.js";
import { parseAgentCommand } from "./command.js";

const reserved = /^(miracle|__proto__|constructor|prototype)$/i;
const serverName = z
  .string()
  .trim()
  .refine(
    (value) =>
      /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/.test(value) && !reserved.test(value),
    "Задайте уникальное имя MCP латиницей, без точек и пробелов. Имя miracle зарезервировано.",
  );
const variable = z
  .string()
  .trim()
  .refine(
    (value) =>
      /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(value) &&
      !/^MIRACLE_/i.test(value) &&
      !reserved.test(value),
    "Укажите имя переменной окружения без значения. Переменные MIRACLE_ зарезервированы.",
  );
const url = z
  .string()
  .trim()
  .max(2048)
  .refine((raw) => {
    if (!/^https?:\/\//i.test(raw) || /[\s\\?#$@]/.test(raw)) return false;
    try {
      const endpoint = new URL(raw);
      return !!endpoint.hostname && !endpoint.username && !endpoint.password;
    } catch {
      return false;
    }
  }, "Нужен адрес MCP по HTTP или HTTPS без логина, пароля, параметров и якоря.");
const command = z
  .string()
  .trim()
  .max(2048)
  .refine((raw) => {
    try {
      const parsed = parseAgentCommand(raw);
      return (
        !!parsed.executable &&
        !parsed.executable.startsWith("-") &&
        !Object.keys(parsed.env).length &&
        [parsed.executable, ...parsed.args].every(
          (arg) =>
            !/[\x00-\x1f\x7f]|\$\{|MIRACLE_|:\/\/[^/\s]*@/i.test(arg) &&
            !/^(?:--?)?(?:api[_-]?key|token|password|secret|access[_-]?token|authorization)(?:[=:]|$)/i.test(
              arg,
            ) &&
            !/^[a-z_]\w*=|^Bearer\s/i.test(arg),
        )
      );
    } catch {
      return false;
    }
  }, "Проверьте команду MCP. Укажите программу и аргументы одной строкой, без секретов, подстановок и присваивания переменных.");
const fields = { name: serverName, enabled: z.boolean() };
export const mcpSettingsSchema = z
  .strictObject({
    servers: z
      .array(
        z.discriminatedUnion("type", [
          z.strictObject({
            ...fields,
            type: z.literal("http"),
            url,
            tokenEnv: variable.optional(),
          }),
          z.strictObject({
            ...fields,
            type: z.literal("stdio"),
            command,
            env: z
              .array(variable)
              .max(20)
              .refine(
                (names) => new Set(names).size === names.length,
                "Уберите повторяющиеся переменные.",
              )
              .optional(),
          }),
        ]),
      )
      .max(20),
    disabled: z.array(serverName).max(128),
    exclusive: z.boolean().optional(),
  })
  .refine((value) => {
    const names = [...value.servers.map((s) => s.name), ...value.disabled].map(
      (s) => s.toLowerCase(),
    );
    return new Set(names).size === names.length;
  }, "Имена подключений MCP не должны повторяться, в том числе в списке отключённых серверов CLI.");

export const mcpSettingsKey = (id: string) => "agent-mcp:" + id;

export function normalizeMcpSettings(
  provider: AgentProvider,
  value?: AgentMcpSettings,
): AgentMcpSettings | undefined {
  if (!value) return;
  const settings = mcpSettingsSchema.parse(value);
  if (provider === "codex" && settings.exclusive)
    throw Object.assign(
      new Error("В Codex отключайте серверы CLI по отдельности."),
      { statusCode: 400 },
    );
  if (
    !settings.servers.length &&
    !settings.disabled.length &&
    !settings.exclusive
  )
    return;
  return {
    servers: settings.servers,
    disabled: settings.disabled,
    ...(settings.exclusive && { exclusive: true }),
  };
}
