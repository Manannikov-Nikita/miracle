import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { stripVTControlCharacters } from "node:util";
import { WebSocket } from "ws";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildApp } from "../src/server/app";

let project: string, origin: string, cookie: string, csrf: string;
let app: Awaited<ReturnType<typeof buildApp>>;
const clients: WebSocket[] = [];
beforeEach(async () => {
  vi.stubEnv("SHELL", "/bin/sh");
  project = realpathSync(mkdtempSync(join(tmpdir(), "miracle terminal ")));
  origin = "http://127.0.0.1:3001";
  app = await buildApp({
    projectRoot: project,
    dataDir: join(project, ".miracle"),
    runtimeOrigin: () => origin,
  });
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const session = await app.inject({
    url: "/api/session",
    headers: { host: new URL(origin).host },
  });
  cookie = `${session.cookies[0].name}=${session.cookies[0].value}`;
  csrf = session.json().csrfToken;
});
afterEach(async () => {
  clients.splice(0).forEach((client) => client.terminate());
  await app.close();
  rmSync(project, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
function ticket(headers = {}) {
  return app.inject({
    method: "POST",
    url: "/api/terminal/tickets",
    payload: { cols: 86, rows: 24 },
    headers: {
      host: new URL(origin).host,
      origin,
      cookie,
      "x-csrf-token": csrf,
      ...headers,
    },
  });
}
function connect(token: string, wsOrigin = origin, wsCookie = cookie) {
  const socket = new WebSocket(
    origin.replace("http:", "ws:") + "/api/terminal/socket",
    ["miracle-terminal-v1", token],
    { origin: wsOrigin, headers: { cookie: wsCookie } },
  );
  clients.push(socket);
  return socket;
}

it("requires a local session and CSRF to issue a ticket and binds its single use to the browser and origin", async () => {
  expect((await ticket({ cookie: "" })).statusCode).toBe(401);
  expect((await ticket({ "x-csrf-token": "" })).statusCode).toBe(403);
  const issued = await ticket();
  expect(issued.statusCode).toBe(201);
  const { token } = issued.json();
  await expect(
    once(connect(token, "https://example.org"), "open"),
  ).rejects.toThrow(/403/);
  await expect(once(connect(token, origin, ""), "open")).rejects.toThrow(/403/);
  await once(connect(token), "open");
  await expect(once(connect(token), "open")).rejects.toThrow(/403/);
});

it("starts a project shell in its own PTY, accepts resize and reports its exit code", async () => {
  const issued = await ticket();
  expect(issued.statusCode).toBe(201);
  const socket = connect(issued.json().token);
  let output = "";
  socket.on("message", (data) => {
    output += data.toString();
  });
  const closed = once(socket, "close");
  await once(socket, "open");
  socket.send(JSON.stringify({ type: "resize", cols: 99, rows: 31 }));
  socket.send(
    Buffer.from("test -t 0 && test -t 1 && pwd && stty size; exit 7\r"),
  );
  const [code, reason] = await closed;
  expect([code, reason.toString()]).toEqual([1000, "exit:7"]);
  expect(output).toContain(project);
  expect(output).toContain("31 99");
});

it.each(["/bin/bash", "/bin/zsh"].filter((shell) => existsSync(shell)))(
  "uses a single Tab in %s to complete a command or list command and directory matches",
  async (shell) => {
    const home = join(project, "test home;%");
    const dot = join(home, "zsh");
    mkdirSync(dot, { recursive: true });
    mkdirSync(join(home, "bin"));
    mkdirSync(join(project, "report-east"));
    mkdirSync(join(project, "report-west"));
    vi.stubEnv("SHELL", shell);
    vi.stubEnv("HOME", home);
    vi.stubEnv("ZDOTDIR", dot);
    vi.stubEnv("HISTFILE", join(home, "history"));
    vi.stubEnv("INPUTRC", join(home, ".inputrc"));
    writeFileSync(join(home, ".inputrc"), "");
    vi.stubEnv("PROMPT_COMMAND", "");
    vi.stubEnv("CDPATH", "");
    // The user's .zshenv may change where the interactive .zshrc is found.
    writeFileSync(join(dot, ".zshenv"), 'ZDOTDIR="$HOME"\n');
    const rc = shell.endsWith("zsh") ? ".zshrc" : ".bashrc";
    writeFileSync(
      join(home, rc),
      // macOS derives HISTFILE from ZDOTDIR before the user's .zshrc.
      '[[ "$HISTFILE" != */terminal-shell/* ]] && export PATH="$HOME/bin:/usr/bin:/bin"\nPS1="fixture-ready> "\n',
    );
    for (const command of ["fixture-alpha", "fixture-beta"]) {
      writeFileSync(join(home, "bin", command), '#!/bin/sh\n: > "$HOME/ran"\n', {
        mode: 0o700,
      });
    }

    const { token } = (await ticket()).json();
    const socket = connect(token);
    let output = "";
    socket.on("message", (chunk, binary) => {
      if (binary) output += chunk.toString();
    });
    await once(socket, "open");
    await vi.waitFor(() => expect(output).toContain("fixture-ready>"));
    async function tab(prefix: string, ...matches: string[]) {
      output = "";
      // Ctrl+U clears the previous line without submitting it.
      socket.send(Buffer.from("\x15" + prefix + "\t"));
      await vi.waitFor(() => {
        const text = stripVTControlCharacters(output);
        for (const match of matches) expect(text).toContain(match);
      });
    }

    // A shell may redraw only the missing suffix for a unique completion.
    await tab("fixture-a", "lpha");
    await tab("fixture-", "fixture-alpha", "fixture-beta");
    await tab("cd report-", "report-east", "report-west");
    expect(existsSync(join(home, "ran"))).toBe(false);
  },
);

it("reaps a running foreground job and shell when their browser tab closes", async () => {
  const issued = await ticket();
  const socket = connect(issued.json().token);
  await once(socket, "open");
  socket.send(
    Buffer.from(
      "echo $$ > shell.pid; sh -c 'echo $$ > job.pid; exec sleep 15'\r",
    ),
  );
  await vi.waitFor(() =>
    expect(existsSync(join(project, "job.pid"))).toBe(true),
  );
  const pids = ["shell.pid", "job.pid"].map((file) =>
    Number(readFileSync(join(project, file), "utf8").trim()),
  );
  socket.close();
  await vi.waitFor(
    () => {
      for (const pid of pids)
        expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
    },
    { timeout: 3500 },
  );
});

it("declines excess paste as a whole while a foreground program holds stdin", async () => {
  const issued = await ticket();
  const socket = connect(issued.json().token);
  await once(socket, "open");
  socket.send(Buffer.from("stty raw -echo; touch hold.ready; exec sleep 15\r"));
  await vi.waitFor(() =>
    expect(existsSync(join(project, "hold.ready"))).toBe(true),
  );
  const rejected = new Promise((resolve) => {
    socket.on("message", (data, binary) => {
      if (!binary) resolve(data.toString());
    });
    socket.once("close", () => resolve("closed"));
  });
  const paste = Buffer.alloc(1024 * 1024, 97);
  for (let i = 0; i < 4; i++) socket.send(paste);
  expect(await rejected).toBe("input-full");
  expect(socket.readyState).toBe(WebSocket.OPEN);
});
