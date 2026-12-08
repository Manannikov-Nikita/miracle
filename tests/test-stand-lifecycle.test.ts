import { execFile, spawn, type ChildProcess } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const run = promisify(execFile);
const instanceId = "9".repeat(32);
async function fixture() {
  const checkout = await mkdtemp(join(tmpdir(), "miracle-stand-test-"));
  const root = join(checkout, ".local/test-stand");
  const scripts = join(checkout, "scripts");
  const bin = join(checkout, "bin");
  await Promise.all([
    mkdir(root, { recursive: true }),
    mkdir(scripts),
    mkdir(bin),
  ]);
  await Promise.all([
    cp("scripts/test-stand.mjs", join(scripts, "test-stand.mjs")),
    cp("scripts/test-stand", join(scripts, "test-stand"), { recursive: true }),
  ]);
  const script = join(scripts, "test-stand.mjs");
  const env = {
    ...process.env,
    PATH: bin + ":" + process.env.PATH,
    DOCKER_CONTEXT: "",
    DOCKER_HOST: "unix:///unused-fixture.sock",
    MIRACLE_STAND_PYTHON: join(bin, "python"),
    STAND_FIXTURE: checkout,
  };
  const cli = (...args: string[]) =>
    run(process.execPath, [script, ...args], { env });
  return { checkout, root, bin, script, scripts, env, cli };
}

async function until(test: () => Promise<boolean>, description: string) {
  for (let i = 0; i < 200; i++) {
    if (await test()) return;
    await delay(25);
  }
  throw new Error(description);
}

it("reuses only a ready stand with the requested engines and supports scoped status/stop", async () => {
  const f = await fixture();
  const lock = new DatabaseSync(join(f.root, "stand.lock.sqlite"));
  try {
    lock.exec("BEGIN IMMEDIATE");
    const state = {
      id: instanceId,
      phase: "ready",
      origin: "http://127.0.0.1:5182",
      connectors: false,
    };
    await writeFile(join(f.root, "running.json"), JSON.stringify(state));
    expect(JSON.parse((await f.cli("status", "--json")).stdout)).toEqual(state);
    await expect(f.cli()).rejects.toThrow("running offline");
    await expect(f.cli("--connectors")).rejects.toThrow("running offline");
    expect((await f.cli("--offline")).stdout).toContain(state.origin);
    expect((await f.cli("stop", "--if-id", "8".repeat(32))).stdout).toContain(
      "requested stand",
    );
    await writeFile(
      join(f.root, "running.json"),
      JSON.stringify({ ...state, connectors: true }),
    );
    await expect(f.cli()).rejects.toThrow("stand:stop");
    await writeFile(
      join(f.root, "running.json"),
      JSON.stringify({ ...state, connectors: true, jupyter: "docker" }),
    );
    expect((await f.cli()).stdout).toContain(state.origin);
    await expect(f.cli("--offline")).rejects.toThrow("full stand is running");
  } finally {
    lock.close();
    await rm(f.checkout, { recursive: true, force: true });
  }
});

it("retains ownership until Compose cleanup succeeds and preserves other owners", async () => {
  const f = await fixture();
  new DatabaseSync(join(f.root, "stand.lock.sqlite")).close();
  try {
    await writeFile(
      join(f.root, "docker.json"),
      JSON.stringify({ id: instanceId, endpoint: "unix:///previous.sock" }),
    );
    const binary = join(f.bin, "docker");
    await writeFile(binary, "#!/bin/sh\nexit 19\n", { mode: 0o700 });
    // A previous release can finish after a different owner failed its cleanup.
    await f.cli("stop", "--if-id", "8".repeat(32));
    await expect(f.cli("stop", "--if-id", instanceId)).rejects.toThrow();
    expect(JSON.parse((await f.cli("status", "--json")).stdout)).toEqual({
      phase: "cleanup_required",
      id: instanceId,
    });
    await writeFile(
      binary,
      '#!/bin/sh\ntest "$DOCKER_HOST" = unix:///previous.sock\n',
    );
    await f.cli("stop", "--if-id", instanceId);
    expect(JSON.parse((await f.cli("status", "--json")).stdout)).toEqual({
      phase: "stopped",
    });
  } finally {
    await rm(f.checkout, { recursive: true, force: true });
  }
});

// Pause full startup inside Compose, or offline startup inside the native Jupyter
// readiness check. The real stand retains ownership of its fake child processes.
it.each([
  "partial failure",
  "failure after Compose startup",
  "explicit stop",
  "lost parent",
  "caller IPC closed",
  "offline explicit stop",
])(
  "cleans one instance after %s while a second start waits",
  async (scenario) => {
    const f = await fixture();
    const offline = scenario === "offline explicit stop";
    const startArgs = offline ? [f.script, "--offline"] : [f.script];
    const eventsFile = join(f.checkout, "events.jsonl");
    const events = async (): Promise<
      { name: string; pid: number; args: string[] }[]
    > =>
      (await readFile(eventsFile, "utf8").catch(() => ""))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    let parent: ChildProcess | undefined;
    try {
      const vite = join(f.checkout, "node_modules/vite");
      await mkdir(vite, { recursive: true });
      await writeFile(
        join(vite, "package.json"),
        JSON.stringify({ name: "vite", type: "module", exports: "./index.js" }),
      );
      await writeFile(
        join(vite, "index.js"),
        "export const createServer = async () => ({listen:async()=>{},close:async()=>{}})",
      );
      await writeFile(
        join(f.scripts, "generate-test-project.mjs"),
        "import {mkdir} from 'node:fs/promises';await mkdir(process.argv[3],{recursive:true})",
      );
      const fake = `#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path');
const root=process.env.STAND_FIXTURE,name=path.basename(process.argv[1]),args=process.argv.slice(2);
fs.appendFileSync(path.join(root,'events.jsonl'),JSON.stringify({name,pid:process.pid,args})+'\\n');
if(name==='ssh-keygen'){
 const file=args.at(-1);fs.writeFileSync(file,'fixture');fs.writeFileSync(file+'.pub','ssh-ed25519 fixture');
} else if(name==='sshd'||name==='python'&&!args.includes('-Ic')){
 setInterval(()=>{},1000);
} else if(name==='docker'&&args.includes('up')){
 setInterval(()=>{
   const outcome=path.join(root,'compose-exit');
   if(fs.existsSync(outcome))process.exit(Number(fs.readFileSync(outcome,'utf8')));
 },10);
} else if(name==='docker'&&args.includes('port')){
 console.log('127.0.0.1:5182');
}
`;
      for (const name of [
        "docker",
        "python",
        "python3",
        "sshd",
        "ssh",
        "ssh-keygen",
      ])
        await writeFile(join(f.bin, name), fake, { mode: 0o700 });
      parent = spawn(process.execPath, startArgs, {
        env: f.env,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      const finished = new Promise<number | null>((ok, fail) => {
        parent!.once("error", fail);
        parent!.once("exit", ok);
      });
      await until(
        async () => {
          const list = await events();
          if (offline)
            return (
              list.some((e) => e.name === "sshd") &&
              list.some(
                (e) => e.name === "python" && e.args.includes("jupyter_server"),
              )
            );
          return list.some((e) => e.name === "docker" && e.args.includes("up"));
        },
        offline ? "Native Jupyter startup" : "Docker Compose startup",
      );
      const owner = JSON.parse((await f.cli("status", "--json")).stdout);
      expect(owner.phase).toBe("starting");
      expect(owner.jupyter).toBe(offline ? "local" : "docker");
      const borrower = spawn(process.execPath, startArgs, {
        env: f.env,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      const duplicate = new Promise((ok, fail) => {
        borrower.once("error", fail);
        borrower.once("exit", ok);
      });
      const joined = await new Promise((ok, fail) => {
        borrower.once("error", fail);
        borrower.once("message", ok);
      });
      expect(joined).toEqual({
        type: "miracle-stand",
        role: "borrower",
        id: owner.id,
      });
      const failed =
        scenario === "partial failure" ||
        scenario === "failure after Compose startup";
      if (failed)
        // After a successful up, absence of the real app in this checkout forces a later failure.
        await writeFile(
          join(f.checkout, "compose-exit"),
          scenario === "partial failure" ? "17" : "0",
        );
      else if (scenario === "lost parent") parent.kill("SIGKILL");
      else if (scenario === "caller IPC closed") parent.disconnect();
      else await f.cli("stop", "--if-id", owner.id);
      expect(await finished).toBe(
        failed ? 1 : scenario === "lost parent" ? null : 0,
      );
      expect(await duplicate).toBe(1);
      await until(
        async () =>
          JSON.parse((await f.cli("status", "--json")).stdout).phase ===
          "stopped",
        "Stand teardown",
      );
      const list = await events();
      if (offline) {
        expect(list.some((e) => e.name === "docker")).toBe(false);
        const daemons = list.filter(
          (e) =>
            e.name === "sshd" ||
            (e.name === "python" && e.args.includes("jupyter_server")),
        );
        expect(daemons.map((e) => e.name).sort()).toEqual(["python", "sshd"]);
        for (const daemon of daemons)
          expect(() => process.kill(daemon.pid, 0)).toThrow();
        return;
      }
      const up = list.filter(
        (e) => e.name === "docker" && e.args.includes("up"),
      );
      const down = list.filter(
        (e) => e.name === "docker" && e.args.includes("down"),
      );
      expect(up).toHaveLength(1);
      expect(down).toHaveLength(1);
      if (scenario === "failure after Compose startup") {
        expect(
          list.some(
            (e) =>
              e.name === "docker" &&
              e.args.includes("port") &&
              e.args.includes("jupyter") &&
              e.args.includes("2222"),
          ),
        ).toBe(true);
      }
      expect(up[0].args).toEqual(
        expect.arrayContaining(["clickhouse", "trino", "jupyter"]),
      );
      expect(
        list.filter((e) => ["sshd", "python", "python3"].includes(e.name)),
      ).toEqual([]);
      expect(down[0].args[down[0].args.indexOf("--project-name") + 1]).toBe(
        up[0].args[up[0].args.indexOf("--project-name") + 1],
      );
      expect(down[0].args).not.toContain("-v");
    } finally {
      parent?.kill("SIGTERM");
      await f.cli("stop").catch(() => {});
      await rm(f.checkout, { recursive: true, force: true });
    }
  },
  15000,
);
