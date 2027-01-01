// Published supported installation -> candidate via the actual miracle update CLI.
// Usage: node tests/upgrade-smoke.mjs CANDIDATE.tar.gz PUBLISHED-0.30.0.tar.gz [--public]
// The accepted archive versions below also allow historical upgrade rehearsals.
// Every archive needs its adjacent .sha256 and rendered install.sh. No live user
// installation or workspace is read, stopped, or modified by this test.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createNativeFetch } from "./helpers/native-fetch.mjs";

const [candidateArgument, previousArgument, mode, ...extraArguments] =
  process.argv.slice(2);
const online = mode === "--public";
if (!candidateArgument || !previousArgument || (mode !== undefined && !online) || extraArguments.length)
  throw new Error(
    "Usage: node tests/upgrade-smoke.mjs candidate.tar.gz previous-0.30.0.tar.gz [--public] (also supports 0.10.0, 0.11.0, 0.11.1, 0.12.0, 0.13.0, 0.13.1, 0.14.0, 0.15.0, 0.16.0, 0.17.0, 0.17.1, 0.17.2, 0.17.3, 0.18.0, 0.18.1, 0.18.2, 0.18.3, 0.18.4, 0.18.5, 0.19.0, 0.20.0, 0.21.0, 0.21.1, 0.22.0, 0.23.0, 0.24.0, 0.24.1, 0.25.0, 0.25.1, 0.25.2, 0.25.3, 0.26.0, 0.26.1, 0.27.0, 0.28.0, 0.28.1, 0.28.2, and 0.29.0)",
  );
const candidate = resolve(candidateArgument);
const previousArchive = resolve(previousArgument);
const target = `${process.platform}-${process.arch}`;
const oldVersion = new RegExp(
  `^miracle-(0\\.10\\.0|0\\.11\\.[01]|0\\.12\\.0|0\\.13\\.[01]|0\\.1[456]\\.0|0\\.17\\.[0-3]|0\\.18\\.[0-5]|0\\.19\\.0|0\\.20\\.0|0\\.21\\.[01]|0\\.2[23]\\.0|0\\.24\\.[01]|0\\.25\\.[0-3]|0\\.26\\.[01]|0\\.27\\.0|0\\.28\\.[0-2]|0\\.29\\.0|0\\.30\\.0)-${target}\\.tar\\.gz$`,
).exec(basename(previousArchive))?.[1];
assert(
  oldVersion,
  "Previous release must be 0.10.0, 0.11.0, 0.11.1, 0.12.0, 0.13.0, 0.13.1, 0.14.0, 0.15.0, 0.16.0, 0.17.0, 0.17.1, 0.17.2, 0.17.3, 0.18.0, 0.18.1, 0.18.2, 0.18.3, 0.18.4, 0.18.5, 0.19.0, 0.20.0, 0.21.0, 0.21.1, 0.22.0, 0.23.0, 0.24.0, 0.24.1, 0.25.0, 0.25.1, 0.25.2, 0.25.3, 0.26.0, 0.26.1, 0.27.0, 0.28.0, 0.28.1, 0.28.2, 0.29.0, or 0.30.0 for this architecture",
);
const oldSchema = { "0.10.0": 7, "0.18.2": 10, "0.18.3": 10, "0.18.4": 10, "0.18.5": 10, "0.19.0": 11, "0.20.0": 11, "0.21.0": 11, "0.21.1": 11, "0.22.0": 12, "0.23.0": 12, "0.24.0": 12, "0.24.1": 12, "0.25.0": 13, "0.25.1": 13, "0.25.2": 13, "0.25.3": 13, "0.26.0": 13, "0.26.1": 13, "0.27.0": 13, "0.28.0": 13, "0.28.1": 13, "0.28.2": 13, "0.29.0": 13, "0.30.0": 13 }[oldVersion] ?? 8;
const candidateVersion = new RegExp(
  `^miracle-(\\d+\\.\\d+\\.\\d+(?:-beta\\.[1-9]\\d*)?)-${target}\\.tar\\.gz$`,
).exec(basename(candidate))?.[1];
assert(
  candidateVersion,
  "Candidate must target this operating system and architecture",
);
assert.notEqual(
  candidateVersion,
  oldVersion,
  "Candidate must advance the previous release",
);
const beta = candidateVersion.includes("-beta.");
const channel = beta ? ["--beta"] : [];
const pinned = ["update", ...channel, "--to", candidateVersion];
const releases = "https://api.github.com/repos/Manannikov-Nikita/miracle/releases";
const channelUrl = beta ? releases + "?per_page=100&page=1" : releases + "/latest";
for (const archive of [candidate, previousArchive]) {
  const expected = (await readFile(`${archive}.sha256`, "utf8"))
    .trim()
    .split(/\s+/)[0];
  assert.match(expected, /^[a-f0-9]{64}$/i);
  const actual = createHash("sha256")
    .update(await readFile(archive))
    .digest("hex");
  assert.equal(
    actual,
    expected.toLowerCase(),
    `Archive checksum: ${basename(archive)}`,
  );
  await readFile(join(dirname(archive), "install.sh"));
}

const root = await realpath(
  await mkdtemp(join(tmpdir(), "miracle upgrade Проверка ")),
);
const fixtures = [];
const cleanup = [];
const transport = createNativeFetch();
const { fetch } = transport;
const username = "upgrade-reader",
  password = "synthetic-upgrade-secret";
const expectedAuth = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
const row = [42, "upgrade-preserved"];
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const safePath = "/usr/bin:/bin";

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server.address().port;
}
async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise((r) => server.close(r));
  return port;
}
function fixture(req, res) {
  req.resume();
  if (req.url !== "/v1/statement" || req.method !== "POST")
    return res.writeHead(404).end();
  if (req.headers.authorization !== expectedAuth)
    return res.writeHead(401).end("Fixture credentials missing");
  res.setHeader("content-type", "application/json");
  res.end(
    JSON.stringify({
      columns: [
        { name: "answer", type: "integer" },
        { name: "label", type: "varchar" },
      ],
      data: [row],
    }),
  );
}

const preload = join(root, "release-http-fixture.mjs");
const fixtureTools = join(root, "fixture-tools");
const curlFixture = join(root, "release-curl-fixture.mjs");
await mkdir(fixtureTools);
await writeFile(
  preload,
  `
import { createRequire } from "node:module";
import { readFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
// Restrict the preload to the CLI update process, not its installer children.
if (process.argv.includes("update") || process.argv.includes("rollback")) {
  const undici = createRequire(process.env.MIRACLE_SMOKE_PACKAGE)("undici");
  const version = process.env.MIRACLE_SMOKE_VERSION;
  const metadata = "https://api.github.com/repos/Manannikov-Nikita/miracle/releases";
  const release = { tag_name: "v" + version, draft: false, prerelease: version.includes("-beta.") };
  const stable = release.prerelease
    ? { tag_name: "v" + process.env.MIRACLE_SMOKE_PREVIOUS, draft: false, prerelease: false }
    : release;
  const installer = "https://github.com/Manannikov-Nikita/miracle/releases/download/v" + version + "/install.sh";
  undici.fetch = async (url) => {
    if (process.env.MIRACLE_SMOKE_OFFLINE) throw new Error("Offline rollback attempted a download");
    appendFileSync(process.env.MIRACLE_SMOKE_REQUESTS, JSON.stringify(url) + "\\n");
    let body;
    if (url === metadata + "/latest")
      body = JSON.stringify(stable);
    else if (url === metadata + "/tags/v" + version)
      body = JSON.stringify(release);
    else if (url === metadata + "?per_page=100&page=1")
      body = JSON.stringify([stable, { tag_name: "v999.0.0", draft: true, prerelease: false }, release]);
    else if (url === installer)
      body = readFileSync(join(dirname(process.env.MIRACLE_SMOKE_ARCHIVE), "install.sh"));
    else throw new Error("Unexpected release request: " + url);
    const response = new undici.Response(body, { status: 200 });
    Object.defineProperty(response, "url", { value: url });
    return response;
  };
}
`,
);
await writeFile(
  curlFixture,
  `
import { copyFileSync, writeFileSync, appendFileSync } from "node:fs";
import { basename } from "node:path";
const args = process.argv.slice(2);
const output = args[args.indexOf("-o") + 1];
const url = args.find(value => value.startsWith("https://"));
const archive = process.env.MIRACLE_SMOKE_ARCHIVE;
const base = "https://github.com/Manannikov-Nikita/miracle/releases/download/v" + process.env.MIRACLE_SMOKE_VERSION + "/";
if (!output || ![base + basename(archive), base + basename(archive) + ".sha256"].includes(url))
  throw new Error("Unexpected curl arguments: " + JSON.stringify(args));
appendFileSync(process.env.MIRACLE_SMOKE_REQUESTS, JSON.stringify(url) + "\\n");
if (process.env.MIRACLE_SMOKE_DOWNLOAD_FAILURE === "1") {
  process.stderr.write("Synthetic release download failure\\n");
  process.exit(22);
}
if (url.endsWith(".sha256") && process.env.MIRACLE_SMOKE_BAD_CHECKSUM === "1")
  writeFileSync(output, "0".repeat(64) + "  " + basename(archive) + "\\n");
else copyFileSync(archive + (url.endsWith(".sha256") ? ".sha256" : ""), output);
`,
);
await writeFile(
  join(fixtureTools, "curl"),
  '#!/bin/sh\nexec "$MIRACLE_SMOKE_NODE" "$MIRACLE_SMOKE_CURL" "$@"\n',
  { mode: 0o755 },
);

try {
  const http = createServer(fixture);
  fixtures.push(http);
  const httpPort = await listen(http);
  const certFile = join(root, "fixture-ca.pem"),
    keyFile = join(root, "fixture-key.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=Miracle upgrade fixture",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      keyFile,
      "-out",
      certFile,
    ],
    { stdio: "ignore" },
  );
  const caCert = await readFile(certFile, "utf8");
  const https = createHttpsServer(
    { key: await readFile(keyFile), cert: caCert },
    fixture,
  );
  fixtures.push(https);
  const httpsPort = await listen(https);

  for (const [index, storage] of ["project", "custom"].entries()) {
    const project = join(root, `${oldVersion} ${storage} project`);
    const install = join(project, "installed code"),
      bin = join(project, "custom bin");
    const data =
      storage === "project"
        ? join(project, ".miracle")
        : join(project, "данные вне установки");
    await mkdir(project, { recursive: true });
    const env = {
      ...process.env,
      PATH: safePath,
      HOME: project,
      MIRACLE_MODIFY_PATH: "no",
      MIRACLE_INSTALL_ROOT: install,
      MIRACLE_BIN_DIR: bin,
    };
    for (const name of [
      "MIRACLE_DATA_DIR",
      "MIRACLE_CONTROL_TOKEN",
      "APP_ORIGIN",
      "PORT",
      "MIRACLE_RUNTIME_PORT",
      "MIRACLE_PROJECT_ROOT",
      "MIRACLE_INSTANCE_ID",
      "MIRACLE_ARCHIVE",
      "MIRACLE_CHECKSUM_FILE",
      "NODE_OPTIONS",
    ])
      delete env[name];
    async function command(
      executable,
      args,
      { extraEnv = {}, allowFailure = false } = {},
    ) {
      return await new Promise((resolve, reject) => {
        const child = spawn(executable, args, {
          cwd: project,
          env: { ...env, ...extraEnv },
        });
        let stdout = "",
          stderr = "";
        const timer = setTimeout(() => child.kill("SIGTERM"), online ? 240000 : 90000);
        child.stdout.on("data", (part) => (stdout += part));
        child.stderr.on("data", (part) => (stderr += part));
        child.on("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          if (code !== 0 && !allowFailure)
            reject(
              new Error(
                `${basename(executable)} ${args[0] ?? ""}: ${stderr || stdout}`,
              ),
            );
          else resolve({ stdout, stderr, code });
        });
      });
    }
    const launcher = join(bin, "miracle");
    const run = (...args) => command(launcher, args);
    const storageArgs = storage === "project" ? [] : ["--data-dir", data];
    const installArchive = (archive, extraEnv) =>
      command("/bin/sh", [join(dirname(archive), "install.sh")], {
        extraEnv: { MIRACLE_ARCHIVE: archive, ...extraEnv },
      });
    await installArchive(previousArchive);
    assert.equal((await run("--version")).stdout.trim(), oldVersion);
    cleanup.push(() => run("stop", ...storageArgs));
    const oldNode = join(install, "versions", oldVersion, "runtime/bin/node");
    const port = await freePort();
    await run("start", "--port", String(port), ...storageArgs);
    const oldState = JSON.parse(
      (await run("status", "--json", ...storageArgs)).stdout,
    );
    assert.equal(oldState.status, "running");
    assert.equal(oldState.dataDir, data);
    let browser;
    async function session(activePort = port) {
      const response = await fetch(
        `http://127.0.0.1:${activePort}/api/session`,
      );
      assert.equal(response.status, 200);
      browser = {
        port: activePort,
        body: await response.json(),
        cookie: response.headers.get("set-cookie").split(";")[0],
      };
      return browser.body;
    }
    async function api(path, payload, method) {
      const response = await fetch(`http://127.0.0.1:${browser.port}${path}`, {
        method: method ?? (payload === undefined ? "GET" : "POST"),
        headers: {
          cookie: browser.cookie,
          "x-csrf-token": browser.body.csrfToken,
          "content-type": "application/json",
        },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
      assert(
        response.ok,
        `${path}: ${response.status} ${await response.clone().text()}`,
      );
      return response.json();
    }
    const workspaceId = (await session()).workspaceId;
    const connection = await api("/api/connections", {
      name: `Upgrade ${oldVersion} ${storage}`,
      engine: "trino",
      username,
      password,
      url:
        index === 0
          ? `http://127.0.0.1:${httpPort}`
          : `https://127.0.0.1:${httpsPort}`,
      catalog: "fixture",
      schema: "public",
      ...(index === 1 ? { trino: { tls: { caCert } } } : {}),
    });
    const source = {
      connectionId: connection.id,
      sql: "SELECT 42 AS answer, 'upgrade-preserved' AS label",
      catalog: "fixture",
      schema: "public",
    };
    const query = await api("/api/queries", {
      name: "Сохранённый запрос.sql",
      ...source,
    });
    async function execute() {
      let result = await api("/api/query-runs", source);
      for (
        let attempt = 0;
        attempt < 100 && ["running", "cancelling"].includes(result.status);
        attempt++
      ) {
        await delay(30);
        result = await api(`/api/query-runs/${result.id}`);
      }
      assert.equal(result.status, "completed", result.error);
      assert.deepEqual(
        (await api(`/api/result-sets/${result.resultSetId}/rows`)).rows,
        [row],
      );
      return result;
    }
    const completed = await execute();
    const board = await api("/api/boards", {
      name: "Доска до обновления",
      document: {
        schemaVersion: 1,
        nodes: [
          {
            id: randomUUID(),
            type: "artifact",
            position: { x: 123, y: 456 },
            width: 480,
            height: 300,
            data: {
              title: "Сохранённый результат",
              kind: "result",
              view: "table",
              source,
              resultSetId: completed.resultSetId,
            },
          },
          {
            id: randomUUID(),
            type: "artifact",
            position: { x: 650, y: 456 },
            data: {
              kind: "markdown",
              title: "Формулы до обновления",
              text: "Строчная формула $a+b$ и блочная формула\n\n$$\na^2+b^2=c^2\n$$",
            },
          },
        ],
        edges: [],
        viewport: { x: 10, y: 20, zoom: 0.75 },
      },
    });
    const draft = await api("/api/editor-documents", {
      id: randomUUID(),
      name: "Browser draft.sql",
      ...source,
      sql: "SELECT 43",
    });
    const profile = await api("/api/agent-profiles", {
      name: "Configured locally before upgrade",
      provider: "codex",
      command: "not-installed-upgrade-fixture",
    });
    const hasPermissionMode = ["0.29.0", "0.30.0"].includes(oldVersion);
    const chat = await api("/api/chats", {
      profileId: profile.id,
      title: "Chat before upgrade",
      ...(hasPermissionMode ? { permissionMode: "auto" } : { autoApprove: true }),
    });
    await run("stop", ...storageArgs);
    // Seed a completed historical turn in this isolated fixture without ever
    // starting an agent or submitting a model request.
    const history = {
      chatId: chat.id,
      turnId: randomUUID(),
      requestId: randomUUID(),
      messageId: randomUUID(),
      time: "2026-11-09T12:00:00.000Z",
      content: "Synthetic conversation retained across the release update",
    };
    await command(oldNode, [
      "--input-type=module",
      "-e",
      `
        import { DatabaseSync } from 'node:sqlite';
        const db = new DatabaseSync(process.argv[1]);
        const fixture = JSON.parse(process.argv[2]);
        db.prepare("INSERT INTO agent_turns(id,chat_id,request_id,status,context_json,created_at,finished_at) VALUES(?,?,?,'completed','{}',?,?)")
          .run(fixture.turnId,fixture.chatId,fixture.requestId,fixture.time,fixture.time);
        db.prepare("INSERT INTO agent_messages(id,chat_id,turn_id,role,content,created_at) VALUES(?,?,?,'user',?,?)")
          .run(fixture.messageId,fixture.chatId,fixture.turnId,fixture.content,fixture.time);
        db.prepare("UPDATE agent_chats SET native_session_id='synthetic-upgrade-session' WHERE id=?").run(fixture.chatId);
        db.close();`,
      join(data, "miracle.sqlite"),
      JSON.stringify(history),
    ]);
    const key = await readFile(join(data, "encryption.key"));
    async function sqliteSnapshot(node, directory = data) {
      const result = await command(node, [
        "--input-type=module",
        "-e",
        `
          import { DatabaseSync } from 'node:sqlite';
          import { createHash } from 'node:crypto';
          const db = new DatabaseSync(process.argv[1], { readOnly: true });
          const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(r=>r.name);
          const contents = tables.map(name => [name, db.prepare('SELECT * FROM ' + JSON.stringify(name)).all().map(row => JSON.stringify(row)).sort()]);
          console.log(JSON.stringify({schema: db.prepare('PRAGMA user_version').get().user_version,
            connection: db.prepare('SELECT * FROM connections').get(),
            chatColumns: db.prepare('PRAGMA table_info(agent_chats)').all().map(row=>row.name),
            chats: db.prepare('SELECT * FROM agent_chats ORDER BY id').all(),
            tables, digest: createHash('sha256').update(JSON.stringify(contents)).digest('hex')}));
          db.close();`,
        join(directory, "miracle.sqlite"),
      ]);
      return JSON.parse(result.stdout);
    }
    async function protectedState() {
      const state = JSON.parse(
        (await run("status", "--json", ...storageArgs)).stdout,
      );
      assert.equal(state.status, "running");
      assert(
        Number.isInteger(state.pid) && state.pid > 0,
        "Live process has a PID",
      );
      return {
        pid: state.pid,
        instanceId: state.instanceId,
        version: (await run("--version")).stdout.trim(),
        // A running workspace owns an exclusive SQLite lock. Hash its persisted
        // database and journal bytes without opening a competing connection.
        database: await Promise.all(
          [
            "miracle.sqlite",
            "miracle.sqlite-wal",
            "miracle.sqlite-journal",
          ].map(async (name) => {
            const bytes = await readFile(join(data, name)).catch((error) => {
              if (error.code === "ENOENT") return undefined;
              throw error;
            });
            return bytes
              ? createHash("sha256").update(bytes).digest("hex")
              : null;
          }),
        ),
        key: (await readFile(join(data, "encryption.key"))).toString("hex"),
      };
    }
    const before = await sqliteSnapshot(oldNode);
    assert.equal(
      before.schema,
      oldSchema,
      "Published release has the supported project schema",
    );
    assert(before.chatColumns.includes("model_settings_json"));
    assert(before.chatColumns.includes("native_session_reset"));
    assert.equal(before.tables.includes("board_images"), oldSchema >= 8);
    assert.notEqual(before.connection.password_encrypted, password);
    const oldBackup = join(project, "backup before upgrade");
    await run("backup", oldBackup, ...storageArgs);
    assert.equal(
      JSON.parse(await readFile(join(oldBackup, "manifest.json"), "utf8"))
        .schemaVersion,
      before.schema,
    );
    await run("start", "--port", String(port), ...storageArgs);
    await session();
    const savedConversation = await api(`/api/chats/${chat.id}`);
    if (hasPermissionMode) assert.equal(savedConversation.chat.permissionMode, "auto");
    assert.equal(savedConversation.messages[0].content, history.content);
    const protectedBefore = await protectedState();

    // Test-only HTTP/curl fixtures supply this unpublished candidate at the
    // official URLs. CLI validation, downloaded installer, checksum validation,
    // lifecycle and activation all run unchanged, using the bundled Node.
    const updateEnv = {
      NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
      PATH: `${fixtureTools}:${safePath}`,
      MIRACLE_SMOKE_PACKAGE: join(
        install,
        "versions",
        oldVersion,
        "package.json",
      ),
      MIRACLE_SMOKE_NODE: oldNode,
      MIRACLE_SMOKE_CURL: curlFixture,
      MIRACLE_SMOKE_REQUESTS: join(project, "release-requests.jsonl"),
      MIRACLE_SMOKE_VERSION: candidateVersion,
      MIRACLE_SMOKE_PREVIOUS: oldVersion,
      MIRACLE_SMOKE_ARCHIVE: candidate,
      // The updater must discard unrelated manual-install overrides.
      MIRACLE_ARCHIVE: join(project, "unrelated-manual-archive.tar.gz"),
      MIRACLE_CHECKSUM_FILE: join(project, "unrelated-manual-checksum"),
    };
    const checked = await command(launcher, ["update", ...channel, "--check"], {
      extraEnv: online ? {} : updateEnv,
    });
    assert(checked.stdout.includes(`Miracle ${candidateVersion} is available`), checked.stdout);
    assert.deepEqual(await protectedState(), protectedBefore);
    if (!online) {
      assert.equal(JSON.parse(await readFile(updateEnv.MIRACLE_SMOKE_REQUESTS, "utf8")), channelUrl);
    }
    if (beta) {
      // The stable channel must not propose or install a prerelease.
      const stable = await command(launcher, ["update", "--check"], {
        extraEnv: online ? {} : updateEnv,
      });
      assert.match(stable.stdout, /already up to date/);
      const refused = await command(launcher, ["update", "--to", candidateVersion], {
        extraEnv: updateEnv, allowFailure: true,
      });
      assert.notEqual(refused.code, 0);
      assert.match(refused.stderr, /requires --beta/);
      assert.deepEqual(await protectedState(), protectedBefore);
    }
    // Failed downloads and rejected artifacts preserve the same process and data.
    const failedDownload = await command(
      launcher,
      pinned,
      {
        allowFailure: true,
        extraEnv: { ...updateEnv, MIRACLE_SMOKE_DOWNLOAD_FAILURE: "1" },
      },
    );
    assert.notEqual(failedDownload.code, 0);
    assert.match(failedDownload.stderr, /release download failed/i);
    assert.deepEqual(await protectedState(), protectedBefore);
    const rejected = await command(
      launcher,
      pinned,
      {
        allowFailure: true,
        extraEnv: { ...updateEnv, MIRACLE_SMOKE_BAD_CHECKSUM: "1" },
      },
    );
    assert.notEqual(rejected.code, 0);
    assert.match(rejected.stderr, /checksum mismatch/i);
    assert.deepEqual(await protectedState(), protectedBefore);

    const upgraded = await command(
      launcher,
      storage === "project" ? ["update", ...channel] : pinned,
      { extraEnv: online ? {} : updateEnv },
    );
    assert.match(upgraded.stdout, /Updating Miracle/);
    const installation = JSON.parse(
      await readFile(join(install, "installation.json"), "utf8"),
    );
    assert.equal(installation.version, 1);
    assert.equal(installation.binDir, bin);
    assert.equal((await run("--version")).stdout.trim(), candidateVersion);
    assert.equal(
      JSON.parse((await run("status", "--json", ...storageArgs)).stdout).status,
      "stopped",
    );
    await assert.rejects(
      fetch(`http://127.0.0.1:${port}/api/session`, {
        signal: AbortSignal.timeout(1000),
      }),
    );
    assert.deepEqual(await readFile(join(data, "encryption.key")), key);
    const newNode = join(
      install,
      "versions",
      candidateVersion,
      "runtime/bin/node",
    );
    // Installing code does not migrate or create user workspaces.
    assert.equal((await sqliteSnapshot(newNode)).schema, before.schema);
    if (storage === "custom")
      await assert.rejects(
        readFile(join(project, ".miracle", "miracle.sqlite")),
        { code: "ENOENT" },
      );
    await run("start", "--port", String(port), ...storageArgs);
    const state = JSON.parse(
      (await run("status", "--json", ...storageArgs)).stdout,
    );
    assert.equal(state.port, port);
    assert.equal(state.projectRoot, project);
    const currentUpdateEnv = {
      ...updateEnv,
      MIRACLE_SMOKE_PACKAGE: join(
        install,
        "versions",
        candidateVersion,
        "package.json",
      ),
      MIRACLE_SMOKE_NODE: newNode,
      MIRACLE_SMOKE_REQUESTS: join(project, "current-release-requests.jsonl"),
    };
    const protectedCurrent = await protectedState();
    for (const args of [["update", ...channel, "--check"], ["update", ...channel]]) {
      const unchanged = await command(launcher, args, {
        extraEnv: online ? {} : currentUpdateEnv,
      });
      assert.match(unchanged.stdout, /already up to date/);
      assert.deepEqual(await protectedState(), protectedCurrent);
    }
    if (!online) {
      assert.deepEqual(
        (await readFile(currentUpdateEnv.MIRACLE_SMOKE_REQUESTS, "utf8"))
          .trim()
          .split("\n")
          .map(JSON.parse),
        Array(2).fill(channelUrl),
      );
    }
    assert.equal((await session()).workspaceId, workspaceId);
    async function verifyStored(trusted = true, projectPath = project) {
      const connections = await api("/api/connections");
      assert.equal(connections.length, 2);
      const saved = connections.find((item) => item.id === connection.id);
      const local = connections.find((item) => item.engine === "duckdb");
      assert.ok(saved, "The saved connection survived the update");
      assert.equal(local?.id, "c3108a6e-3797-40ac-9845-b02e9777a85d");
      assert.equal(local.schema, "main");
      const folders = await api("/api/project/document-folders");
      for (const [kind, entity] of [
        ["query", query],
        ["board", board],
      ]) {
        const tree = await api(
          "/api/project/tree?path=" + encodeURIComponent(folders[kind]),
        );
        const file = tree.entries.find(
          (entry) => entry.document?.id === entity.id,
        );
        assert.equal(
          file?.document.kind,
          kind,
          "Upgrade preserves the native file's identity",
        );
        const content = await readFile(join(projectPath, file.path), "utf8");
        if (kind === "query") assert.equal(content, source.sql);
        else assert.deepEqual(JSON.parse(content).nodes, board.document.nodes);
      }
      assert.equal(saved.hasPassword, true);
      if (index === 1) assert.equal(saved.trino.tls.hasCaCert, true);
      assert(!JSON.stringify(connections).includes(password));
      assert(!JSON.stringify(connections).includes("BEGIN CERTIFICATE"));
      assert.deepEqual(await api("/api/queries"), [query]);
      assert.deepEqual(await api(`/api/boards/${board.id}`), board);
      assert.equal(
        (await api(`/api/query-runs/${completed.id}`)).resultSetId,
        completed.resultSetId,
      );
      assert.deepEqual(
        (await api(`/api/result-sets/${completed.resultSetId}/rows`)).rows,
        [row],
      );
      const editors = await api("/api/editor-documents");
      assert.deepEqual(editors, [draft]);
      const profiles = await api("/api/agent-profiles");
      assert.equal(profiles.length, 1);
      assert.equal(profiles[0].id, profile.id);
      assert.equal(profiles[0].command, profile.command);
      assert.equal(profiles[0].trusted, trusted);
      // Only a permission explicitly set in this workspace survives the update.
      // Restored copies and legacy approvals cannot grant native CLI permissions.
      const permissionMode = hasPermissionMode && projectPath === project ? "auto" : "manual";
      const { autoApprove, ...originalChat } = savedConversation.chat;
      assert.deepEqual(await api(`/api/chats/${chat.id}`), {
        ...savedConversation, chat: { ...originalChat, permissionMode },
      });
      const previousChat = (await api("/api/chats")).find(
        (item) => item.id === chat.id,
      );
      assert.equal(previousChat.permissionMode, permissionMode);
      assert.equal(previousChat.modelSettings, undefined);
      await execute(); // Proves the encrypted password/CA remain usable.
    }
    await verifyStored();
    const modelSettings = { model: "synthetic-model", reasoningEffort: "high" };
    const configuredChat = await api("/api/chats", {
      profileId: profile.id,
      title: "Chat with per-dialog model settings",
      modelSettings,
    });
    assert.deepEqual(configuredChat.modelSettings, modelSettings);
    const updatedChat = await api(
      `/api/chats/${configuredChat.id}`,
      {
        modelSettings: { ...modelSettings, reasoningEffort: "ultra" },
      },
      "PATCH",
    );
    assert.equal(updatedChat.modelSettings.reasoningEffort, "ultra");
    await run("stop", ...storageArgs);
    const after = await sqliteSnapshot(newNode);
    assert.equal(
      after.schema,
      13,
      "Updated release supports JDBC connections",
    );
    assert.equal(after.connection.jdbc_options_encrypted, null);
    assert(after.tables.includes("board_images"));
    for (const column of ["model_settings_json", "native_session_reset"])
      assert(
        after.chatColumns.includes(column),
        `Missing migrated chat column ${column}`,
      );
    const retainedChat = after.chats.find((item) => item.id === chat.id);
    assert.equal(retainedChat.native_session_id, "synthetic-upgrade-session");
    assert.equal(retainedChat.model_settings_json, null);
    assert.equal(retainedChat.native_session_reset, 0);
    assert.deepEqual(
      JSON.parse(
        after.chats.find((item) => item.id === configuredChat.id)
          .model_settings_json,
      ),
      updatedChat.modelSettings,
    );
    assert.equal(
      after.connection.password_encrypted,
      before.connection.password_encrypted,
    );
    if (index === 1)
      assert.equal(
        after.connection.trino_options_encrypted,
        before.connection.trino_options_encrypted,
      );
    for (const table of [
      "editor_documents",
      "agent_profiles",
      "agent_chats",
      "agent_turns",
      "agent_messages",
      "agent_query_runs",
      "project_events",
    ])
      assert(after.tables.includes(table), `Missing migrated table ${table}`);
    const newBackup = join(project, "backup after upgrade");
    await run("backup", newBackup, ...storageArgs);

    for (const [label, backup] of [
      ["old backup", oldBackup],
      ["new backup", newBackup],
    ]) {
      const restored = join(project, `restored ${label}`);
      await mkdir(restored);
      cleanup.push(() => run("stop", "--project-dir", restored));
      await run("restore", backup, "--project-dir", restored);
      await run("start", "--project-dir", restored);
      const restoredState = JSON.parse(
        (await run("status", "--json", "--project-dir", restored)).stdout,
      );
      assert.equal(restoredState.dataDir, join(restored, ".miracle"));
      assert.equal(
        (await session(restoredState.port)).workspaceId,
        workspaceId,
      );
      await verifyStored(false, restored);
      const restoredChats = await api("/api/chats");
      assert.equal(restoredChats.length, label === "new backup" ? 2 : 1);
      if (label === "new backup") {
        assert.deepEqual(
          restoredChats.find((item) => item.id === configuredChat.id)
            .modelSettings,
          updatedChat.modelSettings,
        );
      }
      await run("stop", "--project-dir", restored);
    }
    if (beta && oldVersion === "0.25.3") {
      // Exercise real rollback with a live project. Reopening must preserve
      // both the original fixture and the chat added after the upgrade.
      await run("start", "--port", String(port), ...storageArgs);
      assert.equal((await session()).workspaceId, workspaceId);
      await command(launcher, ["rollback"], {
        extraEnv: { ...currentUpdateEnv, MIRACLE_SMOKE_OFFLINE: "1" },
      });
      assert.equal((await run("--version")).stdout.trim(), oldVersion);
      assert.equal(
        JSON.parse((await run("status", "--json", ...storageArgs)).stdout).status,
        "stopped",
      );
      await assert.rejects(
        fetch(`http://127.0.0.1:${port}/api/session`, { signal: AbortSignal.timeout(1000) }),
      );
      assert.deepEqual(await readFile(join(data, "encryption.key")), key);
      assert.equal((await sqliteSnapshot(oldNode)).schema, before.schema);
      await run("start", "--port", String(port), ...storageArgs);
      const rolledBack = JSON.parse((await run("status", "--json", ...storageArgs)).stdout);
      assert.equal(rolledBack.dataDir, data);
      assert.equal(rolledBack.projectRoot, project);
      assert.equal((await session()).workspaceId, workspaceId);
      await verifyStored();
      const chats = await api("/api/chats");
      assert.equal(chats.length, 2);
      assert.deepEqual(
        chats.find((item) => item.id === configuredChat.id)?.modelSettings,
        updatedChat.modelSettings,
      );
      await run("stop", ...storageArgs);
      console.log(
        `PASS rollback ${candidateVersion} -> ${oldVersion} (${storage}): stopped live project, reopened same workspace and verified old data and beta-created chat`,
      );
      if (storage === "project") {
        // A clean beta has no prior version to activate. Test the download
        // fallback in a separate installation so we keep the first one intact.
        const fresh = join(root, "чистая beta");
        const freshRoot = join(fresh, "installation");
        const freshBin = join(fresh, "bin");
        const freshProject = join(fresh, "project");
        await mkdir(freshProject, { recursive: true });
        const freshEnv = {
          HOME: fresh, MIRACLE_INSTALL_ROOT: freshRoot, MIRACLE_BIN_DIR: freshBin,
        };
        await command("/bin/sh", [join(dirname(candidate), "install.sh"), "--beta"], {
          extraEnv: { ...freshEnv, MIRACLE_ARCHIVE: candidate },
        });
        const freshLauncher = join(freshBin, "miracle");
        const freshRun = (...args) => command(freshLauncher, args, { extraEnv: freshEnv });
        const target = ["--project-dir", freshProject];
        const freshState = async () => JSON.parse((await freshRun("status", "--json", ...target)).stdout);
        assert.equal((await freshRun("--version")).stdout.trim(), candidateVersion);
        await assert.rejects(readFile(join(freshRoot, "versions", oldVersion, "package.json")), { code: "ENOENT" });
        cleanup.push(() => freshRun("stop", ...target));
        await freshRun("start", "--port", String(port), ...target);
        const first = await freshState();
        const identity = (await session()).workspaceId;
        const freshCode = join(freshRoot, "versions", candidateVersion);
        const fallbackEnv = {
          ...currentUpdateEnv, ...freshEnv,
          MIRACLE_SMOKE_PACKAGE: join(freshCode, "package.json"),
          MIRACLE_SMOKE_NODE: join(freshCode, "runtime/bin/node"),
          MIRACLE_SMOKE_VERSION: oldVersion,
          MIRACLE_SMOKE_ARCHIVE: previousArchive,
        };
        const failed = await command(freshLauncher, ["rollback"], {
          extraEnv: { ...fallbackEnv, MIRACLE_SMOKE_BAD_CHECKSUM: "1" },
          allowFailure: true,
        });
        assert.notEqual(failed.code, 0);
        assert.match(failed.stderr, /checksum mismatch/i);
        assert.equal((await freshRun("--version")).stdout.trim(), candidateVersion);
        assert.equal((await freshState()).pid, first.pid);
        assert.equal((await session()).workspaceId, identity);
        await command(freshLauncher, ["rollback"], {
          extraEnv: online ? freshEnv : fallbackEnv,
        });
        assert.equal((await freshRun("--version")).stdout.trim(), oldVersion);
        assert.equal((await freshState()).status, "stopped");
        await freshRun("start", "--port", String(port), ...target);
        assert.equal((await session()).workspaceId, identity);
        await freshRun("stop", ...target);
        console.log(`PASS clean beta rollback: rejected bad checksum, then downloaded ${oldVersion} and reopened the same project`);
      }
    }
    console.log(
      `PASS ${oldVersion} -> ${candidateVersion} (${storage}): CLI update, schema ${before.schema} -> ${after.schema}, check-only, failed download, checksum rejection, current-version no-op, same PID/data on no-op/failure, preserved secrets/query/board/result/editor/profile/chat/history, model settings, old/new backup restore`,
    );
  }
  console.log(
    `PASS upgrade matrix: ${target}, ${oldVersion} -> ${candidateVersion} × project/custom storage, ${online ? "public GitHub" : "local assets"}, bundled Node only`,
  );
} finally {
  await transport.destroy();
  for (const stop of cleanup.reverse()) await stop().catch(() => {});
  for (const server of fixtures) {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
  await rm(root, { recursive: true, force: true });
}
