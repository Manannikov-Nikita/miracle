import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const run = promisify(execFile);

function binary(name) {
  const dirs = [
    ...process.env.PATH.split(delimiter),
    "/usr/sbin",
    "/opt/homebrew/sbin",
  ];
  const file = dirs.map((dir) => resolve(dir, name)).find(existsSync);
  if (!file)
    throw new Error(
      `Install OpenSSH (${name} is required for the Jupyter profile).`,
    );
  return file;
}

async function pythonEnvironment(root, signal) {
  const localPython = join(root, "venv", "bin", "python");
  const python = process.env.MIRACLE_STAND_PYTHON || localPython;
  try {
    await run(python, ["-Ic", "import jupyter_server, ipykernel"], { signal });
    return python;
  } catch {
    signal.throwIfAborted();
  }
  if (process.env.MIRACLE_STAND_PYTHON)
    throw new Error(
      "MIRACLE_STAND_PYTHON must contain jupyter_server and ipykernel.",
    );
  console.log("Preparing the stand's Python environment…");
  await run("python3", ["-m", "venv", join(root, "venv")], { signal });
  await run(
    localPython,
    [
      "-Im",
      "pip",
      "install",
      "--disable-pip-version-check",
      "--quiet",
      "jupyter-server==2.21.1",
      "ipykernel==7.3.0",
    ],
    { signal },
  );
  return python;
}

const quotePath = (path) =>
  '"' + path.replaceAll("\\", "\\\\").replaceAll('"', '\\"') + '"';

export async function startJupyter({
  root,
  project,
  repo,
  freePort,
  startChild,
  signal,
}) {
  const python = await pythonEnvironment(root, signal);
  const dir = join(root, "jupyter");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const settings = join(dir, "server.json");
  const old = existsSync(settings)
    ? JSON.parse(await readFile(settings, "utf8"))
    : {};
  const notebook = await freePort(old.notebook);
  let ssh = await freePort(old.ssh);
  while (ssh === notebook) ssh = await freePort();
  const token = old.token || randomBytes(32).toString("hex");
  await writeFile(settings + ".tmp", JSON.stringify({ notebook, ssh, token }), {
    mode: 0o600,
  });
  await rename(settings + ".tmp", settings);
  for (const key of ["client", "host"]) {
    if (!existsSync(join(dir, key))) {
      await run(
        "ssh-keygen",
        ["-q", "-t", "ed25519", "-N", "", "-f", join(dir, key)],
        { signal },
      );
    }
  }
  const alias = "miracle-stand-local";
  const hostKey = await readFile(join(dir, "host.pub"), "utf8");
  await writeFile(join(dir, "known_hosts"), alias + " " + hostKey, {
    mode: 0o600,
  });
  const clientConfig = join(dir, "client.conf");
  await writeFile(
    clientConfig,
    [
      "Host " + alias,
      "  HostName 127.0.0.1",
      "  User " + userInfo().username,
      "  Port " + ssh,
      "  HostKeyAlias " + alias,
      "  IdentitiesOnly yes",
      "  IdentityFile " + quotePath(join(dir, "client")),
      "  UserKnownHostsFile " + quotePath(join(dir, "known_hosts")),
    ].join("\n") + "\n",
    { mode: 0o600 },
  );
  const serverConfig = join(dir, "sshd.conf");
  await writeFile(
    serverConfig,
    [
      "ListenAddress 127.0.0.1",
      "Port " + ssh,
      "HostKey " + quotePath(join(dir, "host")),
      "PidFile " + quotePath(join(dir, "sshd.pid")),
      "AllowUsers " + userInfo().username,
      "AuthorizedKeysFile " + quotePath(join(dir, "client.pub")),
      "AuthenticationMethods publickey",
      "PasswordAuthentication no",
      "KbdInteractiveAuthentication no",
      "AllowTcpForwarding local",
      "AllowStreamLocalForwarding no",
      "PermitOpen 127.0.0.1:" + notebook,
      "AllowAgentForwarding no",
      "X11Forwarding no",
      "MaxSessions 0",
    ].join("\n") + "\n",
    { mode: 0o600 },
  );

  // Give only this process tree a stand SSH alias; the user's SSH config stays private.
  process.env.MIRACLE_STAND_SSH = binary("ssh");
  process.env.MIRACLE_STAND_SSH_CONFIG = clientConfig;
  process.env.PATH =
    join(repo, "infra", "test-stand", "bin") + delimiter + process.env.PATH;
  startChild(binary("sshd"), ["-D", "-e", "-f", serverConfig], "sshd");
  const baseUrl = "http://127.0.0.1:" + notebook + "/";
  const env = {
    ...process.env,
    JUPYTER_TOKEN: token,
    JUPYTER_CONFIG_DIR: join(dir, "config"),
    JUPYTER_RUNTIME_DIR: join(dir, "runtime"),
    JUPYTER_DATA_DIR: join(dir, "data"),
    IPYTHONDIR: join(dir, "ipython"),
  };
  startChild(
    python,
    [
      "-Im",
      "jupyter_server",
      "--no-browser",
      "--ServerApp.ip=127.0.0.1",
      "--ServerApp.port=" + notebook,
      "--ServerApp.port_retries=0",
      "--ServerApp.root_dir=" + project,
      "--ServerApp.answer_yes=True",
    ],
    "jupyter",
    env,
  );
  for (let attempt = 0; attempt < 120; attempt++) {
    signal.throwIfAborted();
    const response = await fetch(baseUrl + "api/kernelspecs", {
      headers: { authorization: "token " + token },
      redirect: "error",
      signal: AbortSignal.timeout(800),
    }).catch(() => undefined);
    if (response?.ok && (await response.json()).kernelspecs?.python3)
      return {
        name: "Jupyter · тестовый стенд",
        sshHost: alias,
        sshPort: ssh,
        baseUrl,
        token,
      };
    await delay(250, undefined, { signal });
  }
  throw new Error(
    "Jupyter did not start a Python kernel. See .local/test-stand/jupyter.log.",
  );
}
