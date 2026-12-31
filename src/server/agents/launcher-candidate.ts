import { basename, isAbsolute } from "node:path";
import {
  isLauncherWord,
  parseCommandWords,
  quoteArg,
} from "../../shared/agent-command.js";
import type { AgentProvider } from "../../shared/agents.js";

const simpleName = /^[a-z0-9][a-z0-9._-]{0,80}$/i;
const unrelated =
  /^(?:(?:ssh|gpg|gpg-connect|polkit|osx|security|systemd|launch|git-credential|keychain|qemu-guest)[-_.]agent|(?:docker|kubectl|git|systemd)[-_.]proxy)$/i;

export function isLauncherName(name: string) {
  return (
    simpleName.test(name) &&
    !unrelated.test(name) &&
    /codex|claude|(?:^|[-_.])(?:agent|proxy)(?:$|[-_.])/i.test(name)
  );
}

export function launcherProvider(command: string): AgentProvider | undefined {
  const { executable, args } = parseCommandWords(command);
  const name = basename(executable.value);
  const codex = /codex/i.test(name) || args.includes("codex");
  const claude = /claude/i.test(name) || args.includes("claude");
  if (codex !== claude) return codex ? "codex" : "claude";
}

// History can contain prompts, tokens and arbitrary programs. Recognize entire
// launch forms only. Never return free-form arguments or a truncated invocation.
const model =
  /^(?:gpt-\d+(?:\.\d+)?(?:-(?:codex|mini|nano|pro|max|spark))*|o[134](?:-mini)?|(?:claude-)?(?:opus|sonnet|haiku)(?:-\d{1,8}){0,3})$/;
const banned =
  /^(?:cd|ls|cat|echo|printf|read|open|which|where|whereis|type|command|sudo|doas|env|exec|alias|unalias|export|history|man|help|kill|pkill|killall|rm|mv|cp|touch|mkdir|rmdir|chmod|chown|git|grep|rg|find|vi|vim|nano|code|curl|wget|ssh|sh|bash|zsh|fish|node|python3?|npx|npm|pnpm|brew)$/i;

export function parseLauncherCandidate(line: string, alias?: string) {
  if (
    !line ||
    line.length > 512 ||
    /[\0-\x08\x0a-\x1f\x7f$`;&|<>()[\]{}!*?#]/.test(line) ||
    (alias !== undefined && !simpleName.test(alias))
  )
    return;
  try {
    const { executable, args, env } = parseCommandWords(line);
    const file = executable.value;
    const name = basename(file);
    if (
      Object.keys(env).length ||
      !simpleName.test(name) ||
      banned.test(name) ||
      (file !== name &&
        ((!isAbsolute(file) && !file.startsWith("~/")) ||
          !/^[a-z0-9~ /._-]+$/i.test(file) ||
          file.endsWith("/")))
    )
      return;
    const positional: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (arg === "-m" || arg === "--model") {
        if (!model.test(args[++i] ?? "")) return;
      } else if (arg === "--effort") {
        if (!/^(low|medium|high|xhigh|max)$/.test(args[++i] ?? "")) return;
      } else if (i === positional.length && isLauncherWord(arg)) {
        positional.push(arg);
      } else return;
    }
    if (positional.length) {
      if (name === "codex" || name === "claude") return;
      if (
        !/^(?:(?:agent )?(?:codex|claude)(?: (?:start|run))?|start|run)$/.test(
          positional.join(" "),
        )
      )
        return;
    }
    if (
      !isLauncherName(name) &&
      !positional.some((p) => p === "codex" || p === "claude") &&
      !(alias && /codex|claude/i.test(alias))
    )
      return;
    if (!alias && !args.length && (file === "codex" || file === "claude"))
      return;
    const command = [file, ...args].map(quoteArg).join(" ");
    const provider =
      launcherProvider(command) ??
      (alias ? launcherProvider(alias) : undefined);
    return { command, provider };
  } catch {
    return;
  }
}
