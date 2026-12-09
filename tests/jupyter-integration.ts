/** Run against a disposable Jupyter service, directly or over SSH. */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { buildApp } from "../src/server/app.js";
import { connectionInput, openDirectJupyter, openJupyterTunnel } from "../src/server/jupyter-ssh.js";
import type {
  JupyterConnection,
  JupyterCompletion,
  JupyterEntry,
  JupyterExecution,
  JupyterNotebookModel,
} from "../src/shared/jupyter.js";

const {
  JUPYTER_SSH_HOST: sshHost,
  JUPYTER_BASE_URL: baseUrl,
  JUPYTER_TEST_KERNEL: kernelName,
} = process.env;
assert.ok(
  baseUrl && kernelName,
  "Set JUPYTER_BASE_URL and JUPYTER_TEST_KERNEL. Set JUPYTER_SSH_HOST to connect through SSH.",
);
const connectionSettings = {
  transport: sshHost ? "ssh" : "direct",
  sshHost, baseUrl, token: process.env.JUPYTER_TOKEN,
};
const root = await mkdtemp(join(tmpdir(), "miracle-jupyter-integration-"));
const origin = "http://127.0.0.1:5178";
const app = await buildApp({
  dataDir: root,
  appOrigin: origin,
  serveStatic: false,
});
try {
  const session = await app.inject({
    method: "GET",
    url: "/api/session",
    headers: { host: new URL(origin).host },
  });
  assert.equal(session.statusCode, 200);
  const headers = {
    host: new URL(origin).host,
    origin,
    cookie: String(session.headers["set-cookie"]).split(";")[0]!,
    "x-csrf-token": session.json().csrfToken as string,
  };
  async function request<T>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    url: string,
    payload?: object,
  ): Promise<T> {
    const response = await app.inject({ method, url, headers, payload });
    assert.ok(
      response.statusCode >= 200 && response.statusCode < 300,
      method + " " + url + " " + response.statusCode + " " + response.body,
    );
    return response.json();
  }
  const connection = await request<JupyterConnection>(
    "POST",
    "/api/jupyter/connections",
    connectionSettings,
  );
  const base = "/api/jupyter/connections/" + connection.id;
  try {
    assert.ok(
      connection.kernels.some((k) => k.name === kernelName),
      "Remote kernelspec is available",
    );
    const directory = await request<{ content: JupyterEntry[] }>(
      "GET",
      base + "/contents?path=",
    );
    assert.ok(
      Array.isArray(directory.content),
      "Remote directory is available",
    );
    const notebook = await request<JupyterNotebookModel>(
      "POST",
      base + "/contents",
      { path: "" },
    );
    const example = JSON.parse(
      await readFile(
        new URL("../examples/jupyter/analytics.ipynb", import.meta.url),
        "utf8",
      ),
    );
    const kernel = await request<{ id: string }>("POST", base + "/kernels", {
      name: kernelName,
      path: notebook.path,
    });
    const kernelUrl = base + "/kernels/" + kernel.id;
    try {
      const execute = (code: string) =>
        request<JupyterExecution>("POST", kernelUrl + "/execute", { code });
      const importPrefix = "from pandas import read_c";
      const cold = await request<JupyterCompletion>(
        "POST",
        kernelUrl + "/complete",
        {
          code: importPrefix,
          cursorPos: importPrefix.length,
        },
      );
      assert.ok(
        cold.matches.some(
          (match) =>
            importPrefix.slice(0, cold.cursorStart) +
              match +
              importPrefix.slice(cold.cursorEnd) ===
            "from pandas import read_csv",
        ),
        "The new Conda kernel completes an installed package before the first execution",
      );
      console.log("PASS cold kernel import completion");
      const environment = await execute(
        'import os, sys, platform\nprint(platform.node(), sys.prefix, os.path.isdir(os.path.join(sys.prefix, "conda-meta")))',
      );
      const marker = (environment.outputs[0] as { text: string | string[] })
        .text;
      assert.match(
        Array.isArray(marker) ? marker.join("") : marker,
        / True\s*$/,
      );
      console.log("Conda kernel:", String(marker).trim());
      const mimes = [
        "text/html",
        "application/vnd.plotly.v1+json",
        "image/png",
      ];
      for (const [index, cell] of example.cells.entries()) {
        const execution = await execute(cell.source.join(""));
        assert.ok(
          execution.outputs.some(
            (o) =>
              o &&
              typeof o === "object" &&
              "data" in o &&
              Object.hasOwn(o.data as object, mimes[index]!),
          ),
          "Expected " + mimes[index] + " from cell " + index,
        );
        cell.outputs = execution.outputs;
        cell.execution_count = execution.executionCount;
        console.log("PASS", mimes[index]);
      }
      const prefix = "# 🐍\nsales.hea";
      const completion = await request<{
        matches: string[];
        cursorStart: number;
        cursorEnd: number;
      }>("POST", kernelUrl + "/complete", {
        code: prefix,
        cursorPos: prefix.length,
      });
      assert.ok(
        completion.matches.some(
          (match) =>
            prefix.slice(0, completion.cursorStart) +
              match +
              prefix.slice(completion.cursorEnd) ===
            "# 🐍\nsales.head",
        ),
        "Previously created dataframe completes sales.hea to sales.head",
      );
      console.log("PASS remote dataframe completion");
      await request("PUT", base + "/contents", {
        path: notebook.path,
        content: example,
        expectedLastModified: notebook.last_modified,
      });
      const saved = await request<JupyterNotebookModel>(
        "GET",
        base + "/contents?path=" + encodeURIComponent(notebook.path),
      );
      assert.deepEqual(
        saved.content.cells.map((cell) => cell.outputs),
        example.cells.map((cell: { outputs: unknown[] }) => cell.outputs),
      );
      console.log("PASS notebook outputs saved on remote service");
      const endpoint = connectionInput.parse(connectionSettings);
      const observer = sshHost ? await openJupyterTunnel(endpoint) : openDirectJupyter(endpoint);
      try {
        async function waitForBusy() {
          const deadline = Date.now() + 15_000;
          do {
            const state = (await observer.json("api/kernels/" + kernel.id)) as {
              execution_state: string;
            };
            if (state.execution_state === "busy") return;
            await delay(50);
          } while (Date.now() < deadline);
          throw Error("Kernel did not start executing");
        }
        const long = execute("import time\ntime.sleep(60)");
        await waitForBusy();
        await request("POST", kernelUrl + "/interrupt");
        const stopped = await long;
        assert.equal(stopped.status, "error");
        assert.ok(
          stopped.outputs.some(
            (value) =>
              (value as { ename?: string }).ename === "KeyboardInterrupt",
          ),
        );
        assert.equal(
          (await execute("assert 'sales' in globals()")).status,
          "ok",
        );
        console.log("PASS interrupt running cell and retain kernel variables");

        const stuck = app
          .inject({
            method: "POST",
            url: kernelUrl + "/execute",
            headers,
            payload: {
              code: "import signal, time\nsignal.signal(signal.SIGINT, signal.SIG_IGN)\ntime.sleep(60)",
            },
          })
          .then((r) => r.statusCode);
        await waitForBusy();
        const restart = await request<{ id: string }>(
          "POST",
          kernelUrl + "/restart",
        );
        assert.equal(restart.id, kernel.id);
        assert.equal(await stuck, 409);
        const fresh = await execute("assert 'sales' not in globals()");
        assert.equal(fresh.status, "ok");
        assert.equal(fresh.executionCount, 1);
        console.log(
          "PASS restart busy kernel in place with a fresh Python process",
        );
      } finally {
        await observer.close();
      }
    } finally {
      await request("DELETE", kernelUrl);
    }
  } finally {
    await request("DELETE", base);
  }
} finally {
  await app.close();
  await rm(root, { recursive: true, force: true });
}
