import { homedir } from "node:os";
import { parseLauncherCandidate } from "./launcher-candidate.js";
import { readLauncherFile } from "./launcher-sources.js";

const zshStamp = /^: (\d{1,12}):\d{1,12};/;
const bashStamp = /^#(\d{1,12})$/;

// Plain Bash histories can store quoted arguments on separate physical lines.
// Skip all of their contents, even if a line looks exactly like a launcher.
function endingQuote(line: string, quote: string) {
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\" && quote !== "'") i++;
    else if (c === quote) quote = "";
    else if (!quote && (c === "'" || c === '"' || c === "`")) quote = c;
    else if (!quote && c === "#" && (!i || /\s/.test(line[i - 1]))) break;
  }
  return quote;
}

// Called only for an explicit history scan. Never cache or return the raw records.
export async function discoverLauncherHistory(
  projectRoot: string,
): Promise<string[]> {
  const found: { command: string; time: number }[] = [];
  for (const file of [".zsh_history", ".bash_history"] as const) {
    const data = await readLauncherFile(homedir(), projectRoot, file);
    if (!data) continue;
    const lines = data.text.replace(/\r?\n$/, "").split(/\r?\n/);
    const bash = file === ".bash_history";
    let timestamped = false;
    let continued = false;
    let quote = "";
    let heredoc: string | undefined;
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];
      let time = data.modifiedMs;
      if (bash && bashStamp.test(line)) {
        timestamped = true;
        continued = false;
        quote = "";
        heredoc = undefined;
        continue;
      }
      if (timestamped) {
        // A Bash record spans all physical lines between timestamps. Accept
        // only a complete single-line command, never fragments of a script.
        const stamp = bashStamp.exec(lines[i - 1]);
        if (!stamp || (i + 1 < lines.length && !bashStamp.test(lines[i + 1])))
          continue;
        time = Number(stamp[1]) * 1000;
      }
      const stamp = !bash && zshStamp.exec(line);
      if (stamp) {
        time = Number(stamp[1]) * 1000;
        line = line.slice(stamp[0].length);
        continued = false;
        quote = "";
        heredoc = undefined;
      }
      if (heredoc) {
        if (line.trim() === heredoc) heredoc = undefined;
        continue;
      }
      // Plain histories can also contain escaped newlines and here-documents.
      if (!quote) heredoc = /<<-?\s*['"]?([\w.-]+)['"]?/.exec(line)?.[1];
      const fragment = continued || (i === 0 && data.truncated);
      quote = endingQuote(line, quote);
      continued = !!quote || /(?:\\|&&|\|)\s*$/.test(line);
      if (
        fragment ||
        continued ||
        heredoc ||
        !line ||
        line.length > 1024 ||
        /^\s/.test(line)
      )
        continue;
      const candidate = parseLauncherCandidate(line);
      if (candidate) found.push({ command: candidate.command, time });
    }
  }
  // Without per-entry timestamps use file mtime, newest lines first on ties.
  found.reverse().sort((a, b) => b.time - a.time);
  return [...new Set(found.map((item) => item.command))].slice(0, 12);
}
