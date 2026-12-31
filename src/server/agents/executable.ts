import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { parseAgentCommand } from "./command.js";

/** Never propagate the spawn error's path, arguments or environment. */
export class AgentLaunchError extends Error {
  readonly statusCode = 400;
  readonly code = "AGENT_LAUNCH_FAILED";

  constructor(readonly reason: "ENOENT" | "EACCES") {
    super(
      reason === "ENOENT"
        ? "Не удалось запустить программу агента (ENOENT). Откройте настройки профиля и нажмите «Сохранить и проверить»."
        : "Нет доступа к программе агента или папке проекта. Проверьте права на запуск и доступ к папке.",
    );
  }
}

export async function executableFile(path: string) {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function agentInstallDirectories() {
  const home = homedir();
  return [
    ".local/share/npm/bin",
    ".npm-global/bin",
    ".npm/bin",
    ".bun/bin",
    ".volta/bin",
    ".nvm/current/bin",
    ".asdf/shims",
    "Library/pnpm",
    ".local/share/pnpm",
    ".yarn/bin",
    ".local/bin",
    "bin",
  ]
    .map((dir) => join(home, dir))
    .concat("/opt/homebrew/bin", "/usr/local/bin");
}

/** Only called after a trusted profile fails to spawn. Never try a second binary. */
export async function diagnoseMissingExecutable(
  command: string,
  cwd: string,
  platform = process.platform,
) {
  if (!(await stat(cwd).catch(() => undefined))?.isDirectory())
    return {
      code: "AGENT_PROJECT_UNAVAILABLE",
      error:
        "Папка проекта недоступна. Проверьте, что она существует и открывается.",
    };
  const { executable, env } = parseAgentCommand(command);
  const bare = !executable.includes("/");
  const path = env.PATH ?? process.env.PATH ?? "/usr/bin:/bin";
  const locations = bare
    ? path.split(delimiter).map((dir) => resolve(cwd, dir, executable))
    : [resolve(cwd, executable)];
  // An existing script with a missing interpreter also makes spawn report ENOENT.
  for (const file of new Set(locations)) {
    if (await executableFile(file))
      return {
        code: "AGENT_EXECUTABLE_UNAVAILABLE",
        error:
          "Файл программы найден. Проверьте, что доступен его интерпретатор и программа запускается из папки проекта.",
      };
  }

  const executablePaths: string[] = [];
  if (platform === "darwin" && bare && env.PATH === undefined) {
    for (const dir of agentInstallDirectories()) {
      const file = join(dir, executable);
      if (isAbsolute(file) && (await executableFile(file)))
        executablePaths.push(file);
    }
  }
  return {
    code: "AGENT_EXECUTABLE_NOT_FOUND",
    error: bare
      ? "Программа агента не найдена в PATH. Укажите полный путь к ней."
      : "Программа агента не найдена по указанному пути.",
    executablePaths,
  };
}
