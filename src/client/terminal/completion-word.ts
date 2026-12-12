const unsafe = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

function escapeSuffix(text: string, quote: string) {
  if (quote === "'") return text.replaceAll("'", "'\\''");
  if (quote === '"') {
    // History expansion can still be active inside double quotes.
    return text.replace(/["\\$`!]/g, (c) => (c === "!" ? '"\\!"' : "\\" + c));
  }
  return text.replace(/[^\p{L}\p{M}\p{N}_.,:@%+/-]/gu, "\\$&");
}

// Only complete a simple word at the end of the line. Leave shell expansions
// and ambiguous syntax to the shell's own Tab binding.
export function terminalWord(line: string) {
  if (unsafe.test(line)) return;
  let command = true;
  let started = false;
  let quote = "";
  let prefix = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (!quote && c === " ") {
      if (started) command = false;
      started = false;
      prefix = "";
      continue;
    }
    if (!quote && (c === "|" || c === "&")) {
      if (command && !started) return;
      if (line[i + 1] === c) i++;
      else if (c === "&") return;
      command = true;
      started = false;
      prefix = "";
      continue;
    }
    started = true;
    if (quote === c) {
      quote = "";
    } else if (!quote && (c === "'" || c === '"')) {
      quote = c;
    } else if (quote !== "'" && c === "\\") {
      const next = line[++i];
      if (!next || (!prefix && next === "~")) return;
      if (quote && !'"\\$`'.includes(next)) prefix += "\\";
      prefix += next;
    } else {
      if (quote !== "'" && "$`!".includes(c)) return;
      if (!quote && ";<>(){}*?[]#^=".includes(c)) return;
      if (quote && !prefix && c === "~") return;
      prefix += c;
    }
  }
  if (command && !prefix) return;
  if (prefix.startsWith("-") || /^~[^/]/.test(prefix)) return;
  const kind: "command" | "directory" =
    command && !prefix.includes("/") && prefix !== "~"
      ? "command"
      : "directory";

  function suffix(candidate: string) {
    if (!candidate.startsWith(prefix) || unsafe.test(candidate)) return;
    if (candidate.startsWith("-")) return;
    const rest = candidate.slice(prefix.length);
    if (kind === "command") {
      if (candidate.includes("/")) return;
      return escapeSuffix(rest, quote) + quote + " ";
    }
    if (!rest.endsWith("/") || rest.slice(0, -1).includes("/")) return;
    return escapeSuffix(rest, quote);
  }
  return { kind, prefix, suffix };
}
