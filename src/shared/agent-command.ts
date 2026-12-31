/** A deliberately small argv grammar. Nothing is ever evaluated by a shell. */
export function parseCommandWords(command: string) {
  if (!command.trim() || command.length > 16_384 || /[\0\r\n]/.test(command))
    throw new Error("Enter a CLI command on one line");
  const words: { value: string; start: number; end: number }[] = [];
  let word = "",
    quote = "",
    start = 0;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote === "'") {
      if (c === "'") quote = "";
      else word += c;
      continue;
    }
    if (c === "\\") {
      const next = command[++i];
      if (next === undefined) throw new Error("Unfinished command escape");
      if (quote === '"' && !['"', "\\", "$", "`"].includes(next)) word += "\\";
      word += next;
      continue;
    }
    if (c === "$" || c === "`" || (!quote && /[|&;<>()[\]{}]/.test(c)))
      throw new Error(
        "Shell operators and substitutions are unsupported; use an executable wrapper script",
      );
    if (quote) {
      if (c === quote) quote = "";
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (/\s/.test(c)) {
      if (start < i) words.push({ value: word, start, end: i });
      start = i + 1;
      word = "";
    } else {
      word += c;
    }
  }
  if (quote) throw new Error("Unclosed command quote");
  if (start < command.length)
    words.push({ value: word, start, end: command.length });
  const env: Record<string, string> = {};
  let index = 0;
  while (
    index < words.length &&
    /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index]!.value)
  ) {
    const item = words[index++]!.value;
    const i = item.indexOf("=");
    env[item.slice(0, i)] = item.slice(i + 1);
  }
  const executable = words[index];
  if (!executable?.value) throw new Error("The command needs an executable");
  const argWords = words.slice(index + 1);
  return { executable, argWords, args: argWords.map((w) => w.value), env };
}

export const quoteArg = (value: string) =>
  /^[A-Za-z0-9_./:=@-]+$/.test(value)
    ? value
    : "'" + value.replaceAll("'", "'\\''") + "'";

export const isLauncherWord = (word: string) =>
  /^(agent|codex|claude|start|run)$/.test(word);

/** Never include saved variables, flags or free-form values in discovery results. */
export function savedLauncherLabel(command: string) {
  try {
    const { executable, args } = parseCommandWords(command);
    const name = executable.value.split("/").at(-1);
    if (!name || !/^[a-z0-9][a-z0-9._-]{0,80}$/i.test(name)) return;
    const words = [name];
    for (const arg of args) {
      if (!isLauncherWord(arg) || words.length >= 4) break;
      words.push(arg);
    }
    return words.join(" ");
  } catch {
    return;
  }
}

/** Change only the original executable, leaving every assignment and argument intact. */
export function replaceAgentExecutable(command: string, path: string): string {
  if (!path.startsWith("/") || /[\0\r\n]/.test(path))
    throw new Error("Укажите полный путь к программе, начиная с /.");
  const { start, end } = parseCommandWords(command).executable;
  const updated = command.slice(0, start) + quoteArg(path) + command.slice(end);
  if (updated.length > 16_384)
    throw new Error("С этим путём команда длиннее 16 384 символов.");
  return updated;
}
