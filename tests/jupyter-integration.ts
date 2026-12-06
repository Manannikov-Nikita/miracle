/** Run against a preconfigured SSH host and a disposable Jupyter service. */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "../src/server/app.js";
import type {
  JupyterConnection,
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
  sshHost && baseUrl && kernelName,
  "Set JUPYTER_SSH_HOST, JUPYTER_BASE_URL and JUPYTER_TEST_KERNEL",
);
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
    {
      sshHost,
      baseUrl,
      token: process.env.JUPYTER_TOKEN,
    },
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
