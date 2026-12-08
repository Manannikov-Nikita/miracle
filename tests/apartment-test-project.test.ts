import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { buildApp } from "../src/server/app";
import { executeEngine } from "../src/server/connectors";
import { localDuckDBConnection } from "../src/server/local-duckdb";

const run = promisify(execFile);
const generate = (project: string, ...args: string[]) =>
  run(process.execPath, [
    "scripts/generate-test-project.mjs",
    "--project",
    project,
    ...args,
  ]);

it.each([false, true])(
  "opens the generated project, executes its notebooks and runs its queries (by district: %s)",
  async (byDistrict) => {
    const root = await mkdtemp(join(tmpdir(), "miracle-apartment-"));
    const project = join(root, "project");
    let app: Awaited<ReturnType<typeof buildApp>> | undefined;
    try {
      await generate(project, ...(byDistrict ? ["--by-district"] : []));
      const host = "127.0.0.1:5182";
      app = await buildApp({
        projectRoot: project,
        dataDir: join(root, "state"),
        serveStatic: false,
        appOrigin: `http://${host}`,
      });
      const session = await app.inject({
        url: "/api/session",
        headers: { host },
      });
      const headers = {
        host,
        origin: `http://${host}`,
        cookie: String(session.headers["set-cookie"]).split(";")[0],
        "x-csrf-token": session.json().csrfToken,
      };
      const tree = await app.inject({ url: "/api/project/tree", headers });
      expect(
        tree
          .json()
          .entries.map((entry: { name: string }) => entry.name)
          .sort(),
      ).toEqual([
        "boards",
        "data",
        "exports",
        "notebooks",
        "presentations",
        "queries",
      ]);
      for (const [directory, count] of [
        ["boards", byDistrict ? 8 : 2],
        ["presentations", byDistrict ? 7 : 1],
      ] as const) {
        const files = await readdir(join(project, directory));
        expect(files).toHaveLength(count);
        for (const name of files) {
          const opened = await app.inject({
            method: "POST",
            url: "/api/project/document/open",
            headers,
            payload: { path: `${directory}/${name}` },
          });
          expect(opened.statusCode, opened.body).toBe(200);
          const board = await app.inject({
            url: `/api/boards/${opened.json().document.id}`,
            headers,
          });
          expect(board.statusCode, board.body).toBe(200);
          const { document } = board.json();
          expect(document.nodes.length).toBeGreaterThanOrEqual(10);
          if (directory === "presentations")
            expect(document.slides).toHaveLength(
              name.startsWith("Район") ? 6 : 7,
            );
        }
      }
      // Re-execute each notebook from the directory in which Jupyter starts its kernel.
      const notebooks = await readdir(join(project, "notebooks"));
      expect(notebooks).toHaveLength(byDistrict ? 7 : 1);
      for (const notebook of notebooks)
        await run(
          "python3",
          [
            "-c",
            [
              "import contextlib, io, json, pathlib, sys",
              "scope = {}",
              "path = pathlib.Path(sys.argv[1])",
              "cells = json.loads(path.read_text(encoding='utf-8'))['cells']",
              "assert len(cells) >= 20",
              "for cell in cells:",
              "    if cell['cell_type'] == 'code':",
              "        output = io.StringIO()",
              "        with contextlib.redirect_stdout(output): exec(cell['source'], scope)",
              "        assert output.getvalue() == cell['outputs'][0]['text']",
              "if path.stem.startswith('Район · '):",
              "    assert {s['district'] for s in scope['sales']} == {path.stem.split(' · ')[1]}",
            ].join("\n"),
            notebook,
          ],
          { cwd: join(project, "notebooks") },
        );
      const connection = {
        ...localDuckDBConnection,
        password: "",
        projectRoot: project,
      };
      const query = (sql: string) =>
        executeEngine(
          connection,
          { connectionId: localDuckDBConnection.id, sql },
          randomUUID(),
          { timeoutMs: 10000, maxRows: 100, maxBytes: 1024 * 1024 },
          AbortSignal.timeout(10000),
          () => {},
        );
      const total = await query("SELECT count(*) FROM apartments");
      expect(Number(total.rows[0][0])).toBe(4800);
      const queries = await readdir(join(project, "queries"));
      expect(queries).toHaveLength(5);
      for (const name of queries) {
        const sql = await readFile(join(project, "queries", name), "utf8");
        expect((await query(sql)).rows.length).toBeGreaterThan(1);
      }
    } finally {
      await app?.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  30000,
);

it("reproduces independent projects, preserves edits on reuse and refuses incompatible destinations", async () => {
  const root = await mkdtemp(join(tmpdir(), "miracle-apartment-reuse-"));
  try {
    const first = join(root, "one");
    const second = join(root, "two");
    const options = ["--rows", "240", "--seed", "987"];
    // Exercise two simultaneous stand starts as well as a separate reproducible checkout.
    await Promise.all([
      generate(first, ...options),
      generate(first, ...options),
      generate(second, ...options),
    ]);
    for (const file of [
      "data/apartments.csv",
      "exports/apartments.parquet",
      "data/apartments.sqlite",
      "notebooks/apartments.ipynb",
    ]) {
      expect(
        (await readFile(join(first, file))).equals(
          await readFile(join(second, file)),
        ),
      ).toBe(true);
    }
    const path = join(first, "queries/01-monthly.sql");
    await writeFile(path, "select 42");
    await generate(first, ...options);
    expect(await readFile(path, "utf8")).toBe("select 42");
    await expect(generate(first, "--rows", "241")).rejects.toThrow(
      "different project",
    );
    await expect(generate(root)).rejects.toThrow("different project");
    await expect(generate(first, ...options, "--by-district")).rejects.toThrow(
      "different project",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
