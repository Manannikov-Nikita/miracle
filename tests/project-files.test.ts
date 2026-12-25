import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import Fastify from "fastify";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  copyProjectFile,
  importProjectFile,
  listProjectTree,
  searchProjectFiles,
  validateProjectFiles,
} from "../src/server/project-files";
import { Database, migrate } from "../src/server/db";
import { ProjectDocuments } from "../src/server/project-documents";
import { registerProjectRoutes } from "../src/server/project-routes";
import { ProjectStore, problem } from "../src/server/project-store";
import { SecretBox } from "../src/server/secrets";
import { WorkspaceOperations } from "../src/server/workspace-operations";
import { formatMarkdownResult } from "../src/shared/markdown-result";
import { MAX_PROJECT_FILE_BYTES } from "../src/shared/project-files";

let root: string, project: string, dataDir: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "miracle-file-references-")));
  project = join(root, "project");
  dataDir = join(project, "private-state");
  mkdirSync(dataDir, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const file = (name: string, content = "not automatically read") => {
  const path = join(project, name);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
  return path;
};
const context = () => ({ projectRoot: project, dataDir });

it("streams notebook, CSV and binary downloads without text conversions or editor limits", async () => {
  mkdirSync(join(project, "downloads"));
  for (const [name, bytes] of [
    ["Отчёт.ipynb", Buffer.from('{"cells":[],"nbformat":4}\n')],
    ["rows.csv", Buffer.from("\ufeffid,имя\r\n")],
    ["big.parquet", Buffer.alloc(MAX_PROJECT_FILE_BYTES + 1, Buffer.from([255, 0, 7]))],
    ["empty", Buffer.alloc(0)],
  ] as const) {
    const path = "downloads/" + name;
    const source = Readable.from([bytes.subarray(0, 5), bytes.subarray(5)]);
    const saved = await importProjectFile(context(), { directory: "downloads", name }, source);
    expect(saved).toEqual({ path, name });
    const target = join(project, path);
    expect(readFileSync(target).equals(bytes)).toBe(true);
    expect(statSync(target).mode & 0o077).toBe(0);
  }
  expect(readdirSync(dataDir)).toEqual([]);
});

it("checks each free download name and never overwrites existing or competing entries", async () => {
  const input = { directory: "", name: "test.csv" };
  file(input.name, "original");
  symlinkSync(join(project, input.name), join(project, "test (копия).csv"));
  const checked: string[] = [];
  const saved = await importProjectFile(context(), input, Readable.from(["import"]), path => {
    checked.push(path);
    if (path === "test (копия 2).csv") throw problem(409, "Reserved", "FILE_ALREADY_EXISTS");
    if (path === "test (копия 3).csv") file(path, "race");
  });
  expect(checked).toEqual(["test (копия 2).csv", "test (копия 3).csv", "test (копия 4).csv"]);
  expect(saved).toEqual({ path: "test (копия 4).csv", name: "test (копия 4).csv" });
  expect(readFileSync(join(project, input.name), "utf8")).toBe("original");
  expect(readFileSync(join(project, "test (копия 3).csv"), "utf8")).toBe("race");
  expect(readFileSync(join(project, saved.path), "utf8")).toBe("import");
  expect(readdirSync(dataDir)).toEqual([]);
});

it("fits copy suffixes to the byte limit without splitting Unicode characters", async () => {
  const name = "📓".repeat(62) + ".ipynb";
  file(name);
  const copy = await importProjectFile(context(), { directory: "", name }, Readable.from(["{}"]));
  expect(copy.name).toMatch(/^📓+ \(копия\)\.ipynb$/u);
  expect(Buffer.byteLength(copy.name)).toBeLessThanOrEqual(255);
});

it("rejects unsafe download paths and managed formats and closes the unused source", async () => {
  symlinkSync(root, join(project, "outside"));
  for (const change of [
    { directory: "../" }, { directory: "private-state" }, { directory: "outside" },
    { directory: ".git" }, { name: "../test.csv" }, { name: ".miracle" },
    { name: "report.BOARD.JSON" }, { name: "report.presentation.json" },
  ]) {
    const source = new Readable({
      read() { throw new Error("Unexpected read"); },
      destroy(_error, done) { done(new Error("Request aborted")); },
    });
    const input = { directory: "", name: "test.csv", ...change };
    await expect(importProjectFile(context(), input, source))
      .rejects.toMatchObject({ statusCode: expect.any(Number) });
    expect(source.destroyed).toBe(true);
  }
  expect(existsSync(join(root, "test.csv"))).toBe(false);
  expect(readdirSync(project).sort()).toEqual(["outside", "private-state"]);
  expect(readdirSync(dataDir)).toEqual([]);
});

it("does not publish partial downloads or leak temporary files on failure or a late lock", async () => {
  const input = { directory: "", name: "test.csv" };
  const source = Readable.from((async function* () {
    yield Buffer.alloc(128 * 1024);
    expect(existsSync(join(project, input.name))).toBe(false);
    throw new Error("interrupted");
  })());
  await expect(importProjectFile(context(), input, source)).rejects.toThrow("interrupted");
  await expect(importProjectFile(context(), input, Readable.from(["ok"]), () => {
    throw problem(423, "Locked");
  })).rejects.toMatchObject({ statusCode: 423 });
  expect(readdirSync(project)).toEqual(["private-state"]);
  expect(readdirSync(dataDir)).toEqual([]);
});

it("revalidates the download folder after the transfer and permission check", async () => {
  const directory = join(project, "downloads");
  mkdirSync(directory);
  const input = { directory: "downloads", name: "test.csv" };
  await expect(importProjectFile(context(), input, Readable.from(["data"]), () => {
    renameSync(directory, join(project, "old"));
    mkdirSync(directory);
  })).rejects.toMatchObject({ code: "FILE_ENTRY_CHANGED" });
  for (const path of [directory, join(project, "old"), dataDir])
    expect(readdirSync(path)).toEqual([]);
});

it("copies saved UTF-8 bytes independently and never replaces an existing or competing file", () => {
  const source = file("queries/one.sql", "\ufeffSELECT 'тест'\r\n");
  const input = { path: "queries/one.sql", directory: "", name: "two.sql" };
  const target = join(project, input.name);
  expect(copyProjectFile(context(), input)).toEqual({ path: "two.sql", name: "two.sql" });
  expect(readFileSync(target)).toEqual(readFileSync(source));
  writeFileSync(target, "new");
  expect(readFileSync(source, "utf8")).toBe("\ufeffSELECT 'тест'\r\n");
  const conflict = expect.objectContaining({ statusCode: 409, code: "FILE_ALREADY_EXISTS" });
  expect(() => copyProjectFile(context(), input)).toThrow(conflict);
  expect(readFileSync(target, "utf8")).toBe("new");
  rmSync(target);
  expect(() => copyProjectFile(context(), input, () => file(input.name, "race"))).toThrow(conflict);
  expect(readFileSync(target, "utf8")).toBe("race");
});

it("applies the text editor, path and extension limits to file copies", () => {
  file("source.json", "{}");
  file("source.board.json");
  file("private-state/hidden.json");
  file("binary.json", "\0");
  file("large.json", "x".repeat(MAX_PROJECT_FILE_BYTES + 1));
  symlinkSync(join(project, "source.json"), join(project, "alias.json"));
  symlinkSync(root, join(project, "outside"));
  const input = { path: "source.json", directory: "", name: "copy.json" };
  for (const change of [
    { path: "private-state" },
    { path: "private-state/hidden.json" },
    { path: "source.board.json" },
    { path: "binary.json" },
    { path: "large.json" },
    { path: "alias.json" },
    { directory: "../" },
    { directory: "private-state" },
    { directory: "outside" },
    { name: "../copy.json" },
    { name: "copy.presentation.json" },
    { name: "copy.sql" },
  ]) {
    expect(() => copyProjectFile(context(), { ...input, ...change })).toThrow();
  }
  expect(existsSync(join(project, input.name))).toBe(false);
  expect(existsSync(join(root, input.name))).toBe(false);
});

it("checks copy permissions, pins Markdown results and resolves document paths within the session", async () => {
  const app = Fastify();
  const db = new Database(dataDir);
  migrate(db, () => {});
  const store = new ProjectStore(db, new SecretBox(Buffer.alloc(32, 1)), {
    ...context(),
    workspaceId: randomUUID(),
    instanceId: randomUUID(),
  });
  store.documents = new ProjectDocuments(store, new WorkspaceOperations(store, async () => {}));
  registerProjectRoutes(app, store, (request) => {
    if (!request.headers["x-session"]) throw problem(401, "Session required");
  });
  try {
    const id = randomUUID();
    const content = formatMarkdownResult({ resultSetId: id, view: "table" });
    file("notes.md", content);
    db.query(
      "INSERT INTO result_sets(id,columns,row_count,byte_count,source,created_at) VALUES(?1,?2,1,16,?3,'2000-01-01')",
      [id, [{ id: "c0", name: "n", type: "Int32" }], { connectionId: randomUUID(), sql: "SELECT 1" }],
    );
    const headers = { "x-session": "yes" };
    const payload = { path: "notes.md", directory: "", name: "copy.md" };
    const copy = { method: "POST" as const, url: "/api/project/file/copy", payload };
    expect((await app.inject(copy)).statusCode).toBe(401);
    for (const path of [payload.path, payload.name]) {
      store.work.runAs(
        { turnId: path, chatId: "test-chat", isActive: () => true },
        () => store.work.begin([{ kind: "file", id: path }]),
      );
      expect((await app.inject({ ...copy, headers })).statusCode).toBe(423);
      expect(existsSync(join(project, payload.name))).toBe(false);
      store.work.releaseTurn(path);
    }
    const response = await app.inject({ ...copy, headers });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ path: "copy.md", name: "copy.md" });
    expect(db.query(
      "SELECT result_set_id FROM markdown_result_refs WHERE path='copy.md'",
    ).rows).toEqual([{ result_set_id: id }]);
    expect((await app.inject({ ...copy, headers })).json().code).toBe("FILE_ALREADY_EXISTS");

    const documentId = randomUUID();
    const url = "/api/project/document-path?id=" + documentId;
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect((await app.inject({ url, headers })).json()).toEqual({ path: null });
    db.query(
      "INSERT INTO project_documents(id,kind,title,path) VALUES(?1,'board','Sales','boards/Sales.board.json')",
      [documentId],
    );
    expect((await app.inject({ url, headers })).json()).toEqual({ path: "boards/Sales.board.json" });
  } finally {
    await app.close();
    store.close();
    db.close();
  }
});

it("finds empty folders in the explorer and orders numeric suffixes naturally", async () => {
  mkdirSync(join(project,"docs","Empty"),{recursive:true});
  file("docs/file10.sql");
  file("docs/file2.sql");
  file(".codegraph/empty.md");
  expect(await searchProjectFiles(context(),"empty",{explorer:true})).toEqual({
    files:[], folders:["docs/Empty"],truncated:false
  });
  expect((await listProjectTree(context(),"docs")).entries.map(item => item.name))
    .toEqual(["Empty","file2.sql","file10.sql"]);
});

it("searches project-relative paths including spaces, Unicode, folders and ordinary dotfiles", async () => {
  file("AGENTS.md");
  file("sql/Отчёт за месяц.sql");
  file(".notes.md");
  expect(await searchProjectFiles(context(), "sql/отчёт")).toEqual({
    files: ["sql/Отчёт за месяц.sql"],
    truncated: false,
  });
  expect((await searchProjectFiles(context(), "")).files).toEqual([
    ".notes.md",
    "AGENTS.md",
    "sql/Отчёт за месяц.sql",
  ]);
  expect(
    validateProjectFiles(context(), [
      "sql/Отчёт за месяц.sql",
      "AGENTS.md",
      "AGENTS.md",
    ]),
  ).toEqual(["sql/Отчёт за месяц.sql", "AGENTS.md"]);
});

it("does not suggest internal state or dependencies, and cannot follow symlinks outside the project", async () => {
  file("visible.txt");
  for (const name of [
    ".miracle/key",
    ".git/config",
    "private-state/database.sqlite",
    "node_modules/pkg/index.js",
    "dist/bundle.js",
  ])
    file(name);
  const outside = join(root, "outside.txt");
  writeFileSync(outside, "outside");
  symlinkSync(outside, join(project, "escape.txt"));
  symlinkSync(root, join(project, "escape-directory"));
  symlinkSync(join(project, "visible.txt"), join(project, "alias.txt"));
  symlinkSync(dataDir, join(project, "state-alias"));
  symlinkSync(
    join(dataDir, "database.sqlite"),
    join(project, "state-alias.sqlite"),
  );
  expect((await searchProjectFiles(context(), "")).files).toEqual([
    "alias.txt",
    "visible.txt",
  ]);
  expect(validateProjectFiles(context(), ["alias.txt"])).toEqual(["alias.txt"]);
  for (const path of [
    "../outside.txt",
    outside,
    "escape.txt",
    "escape-directory/outside.txt",
    "state-alias/database.sqlite",
    "state-alias.sqlite",
    ".miracle/key",
    ".git/config",
    "private-state/database.sqlite",
    "missing",
    "sql/../visible.txt",
    "./visible.txt",
    "visible.txt\u0000",
  ])
    expect(() => validateProjectFiles(context(), [path]), path).toThrow();
  expect(() => validateProjectFiles(context(), ["node_modules"])).toThrow();
});

it("keeps the Jupyter volume trash out of the project tree and search results", async () => {
  file(".Trash-0/files/reports/result.txt");
  file(".Trash-1000/info/result.trashinfo");
  file(".Trash-notes/result.txt");
  const tree = await listProjectTree(context());
  expect(tree.entries.map(entry => entry.name)).toEqual([".Trash-notes"]);
  expect((await searchProjectFiles(context(), "result", { explorer: true })).files)
    .toEqual([".Trash-notes/result.txt"]);
});

it("bounds suggestions and scanning without claiming an exhaustive result", async () => {
  for (let i = 0; i < 45; i++) file(`query-${String(i).padStart(2, "0")}.sql`);
  const result = await searchProjectFiles(context(), "query");
  expect(result.files).toHaveLength(40);
  expect(result.truncated).toBe(true);
  expect(await searchProjectFiles(context(), "query-44")).toEqual({
    files: ["query-44.sql"],
    truncated: false,
  });
  expect(
    await searchProjectFiles(context(), "absent", { maxEntries: 10 }),
  ).toEqual({ files: [], truncated: true });
});

it("keeps independent project roots separate and rejects references removed after selection", async () => {
  const selected = file("first.txt");
  const second = join(root, "second");
  mkdirSync(second);
  writeFileSync(join(second, "second.txt"), "second");
  expect(
    (
      await searchProjectFiles(
        { projectRoot: second, dataDir: join(second, ".miracle") },
        "",
      )
    ).files,
  ).toEqual(["second.txt"]);
  expect(() =>
    validateProjectFiles(context(), ["../second/second.txt"]),
  ).toThrow();
  rmSync(selected);
  expect(() => validateProjectFiles(context(), ["first.txt"])).toThrow(
    /не найден|недоступен/,
  );
});

it("includes the Jupyter mount in truncated listings and tolerates a disappeared or inaccessible mount", async () => {
  for (const name of ["first", "other"]) file(name + "/data");
  const first = (await listProjectTree(context(), "", { maxEntries: 1 }))
    .entries[0]?.path;
  const mount = first === "first" ? "other" : "first";
  const read = () =>
    listProjectTree(context(), "", {
      maxEntries: 1,
      pinnedDirectory: mount + "/lab",
    });
  expect((await read()).entries).toMatchObject([
    {
      path: mount,
      kind: "directory",
      updatedAt: statSync(join(project, mount)).mtime.toISOString(),
    },
  ]);
  rmSync(join(project, mount), { recursive: true });
  expect(await read()).toMatchObject({ truncated: true });
  symlinkSync(dataDir, join(project, mount));
  expect((await read()).entries.map((entry) => entry.path)).not.toContain(
    mount,
  );
});
