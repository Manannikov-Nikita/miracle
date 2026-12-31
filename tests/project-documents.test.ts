import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  renameSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { retention } from "../src/server/db";
import { formatMarkdownResult } from "../src/shared/markdown-result";
import { buildApp } from "../src/server/app";

let root: string;
let app: Awaited<ReturnType<typeof buildApp>>;
let request: Awaited<ReturnType<typeof startProject>>["request"];
const host = "127.0.0.1:5182";
async function startProject(projectRoot: string) {
  const app = await buildApp({
    projectRoot,
    dataDir: join(projectRoot, ".miracle"),
    serveStatic: false,
    appOrigin: "http://" + host,
  });
  const session = await app.inject({ url: "/api/session", headers: { host } });
  const headers = {
    host,
    origin: "http://" + host,
    cookie: String(session.headers["set-cookie"]).split(";")[0],
    "x-csrf-token": session.json().csrfToken,
  };
  async function request(
    method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE",
    url: string,
    payload?: Record<string, unknown>,
    code?: number,
  ) {
    const response = await app.inject({ method, url, payload, headers });
    if (code || response.statusCode >= 300)
      expect(response.statusCode, response.body).toBe(code ?? 200);
    return response.json();
  }
  return { app, request };
}
async function open() {
  ({ app, request } = await startProject(root));
}
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "miracle-project-documents-"));
  await open();
});
afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

it("keeps a Markdown snapshot through restart and folder moves until the last saved block is removed", async () => {
  const id = randomUUID();
  const note = formatMarkdownResult({resultSetId: id,view:"chart",chart:{kind:"line",x:"c0",y:["c1"],legend:true}});
  const content = "# Sales\n\n" + note + "\n";
  const db = app.miracle.db;
  db.query("INSERT INTO result_sets(id,columns,row_count,byte_count,source,created_at) VALUES(?1,?2,1,16,?3,'2000-01-01')",
    [id,[{id:"c0",name:"month",type:"String"},{id:"c1",name:"sales",type:"Int32"}],{connectionId:randomUUID(),sql:"SELECT 1"}]);
  db.query("INSERT INTO result_chunks(result_set_id,chunk_index,rows) VALUES(?1,0,?2)", [id,[["Jan",42]]]);
  mkdirSync(join(root,"reports"));
  const file = await request("POST","/api/project/file",{directory:"reports", name:"sales.md"});
  await request("PUT","/api/project/file?path=reports/sales.md",{content,baseRevision:file.revision,insertedResultId:id});
  await request("POST","/api/project/file/move",{path:"reports",directory:"",name:"archive"});
  await app.close();
  await open();
  retention(app.miracle.db);
  const reopened = await request("GET","/api/project/file?path=archive/sales.md");
  expect(reopened.content).toBe(content);
  expect((await request("GET","/api/result-sets/"+id+"/rows")).rows).toEqual([["Jan",42]]);
  await request("PUT","/api/project/file?path=archive/sales.md",{content:"# Sales",baseRevision:reopened.revision});
  retention(app.miracle.db);
  await request("GET","/api/result-sets/"+id,undefined,404);
});

it("creates editable board and slide files directly from the project tree", async () => {
  for (const [kind, suffix] of [
    ["board", ".board.json"],
    ["presentation", ".presentation.json"],
  ] as const) {
    const file = await request("POST", "/api/project/file", {
      directory: "",
      name: "Draft" + suffix,
    });
    const parsed = JSON.parse(file.content);
    expect(parsed.nodes).toEqual([]);
    if (kind === "presentation") expect(parsed.slides).toHaveLength(1);
    const opened = await request("POST", "/api/project/document/open", {
      path: file.path,
    });
    expect(opened.document.kind).toBe(kind);
    expect(
      (await request("POST", "/api/project/document/open", { path: file.path }))
        .document.id,
    ).toBe(opened.document.id);
    await request("DELETE", "/api/project/entry?path=" + encodeURIComponent(file.path));
    expect(existsSync(join(root, file.path))).toBe(false);
    await request("GET", "/api/boards/" + opened.document.id, undefined, 404);
  }
});

it("preserves ordinary files, imports native SQL edits, and follows folder changes, renames and deletion", async () => {
  const connectionId = (await request("GET", "/api/connections"))[0].id;
  mkdirSync(join(root, "queries"));
  writeFileSync(join(root, "queries", "Costs.sql"), "existing file");
  const saved = await request("POST", "/api/queries", {
    name: "Costs",
    connectionId,
    sql: "select 51",
  });
  const path = "queries/Costs (2).sql";
  expect(readFileSync(join(root, path), "utf8")).toBe("select 51");
  expect(readFileSync(join(root, "queries/Costs.sql"), "utf8")).toBe(
    "existing file",
  );
  const doc = { kind: "query", id: saved.id };
  expect(
    (await request("GET", "/api/project/tree?path=queries")).entries.find(
      (e: { path: string }) => e.path === path,
    ).document,
  ).toEqual(doc);
  expect(
    (await request("GET", "/api/project/files?q=select%2051")).documents[path],
  ).toEqual(doc);
  writeFileSync(join(root, path), "select 73");
  const read = await request("GET", "/api/queries/" + saved.id);
  expect(read).toMatchObject({ sql: "select 73", revision: 2 });
  await request("PATCH", "/api/queries/" + saved.id, {
    name: "Costs",
    connectionId,
    sql: "select 90",
    baseRevision: read.revision,
  });
  expect(readFileSync(join(root, path), "utf8")).toBe("select 90");
  expect((await request("GET", "/api/project/tree")).entries[0].path).toBe("notebooks");
  const folders = await request("GET", "/api/project/document-folders");
  await request("PUT", "/api/project/document-folders", {
    ...folders,
    query: "analytics/queries",
    notebook: "remote/lab",
    board: "remote/lab/planning/boards",
    presentation: "remote/lab",
  });
  const updatedTree = await request("GET", "/api/project/tree");
  expect(updatedTree.entries[0].path).toBe("remote");
  expect(updatedTree.notebookFolder).toBe("remote/lab");
  expect(updatedTree.notebookFolderShared).toBe(true);
  expect(readFileSync(join(root, path), "utf8")).toBe("select 90");
  expect(readdirSync(join(root, "analytics/queries"))).toEqual([]);
  expect(readFileSync(join(root, "queries/Costs.sql"), "utf8")).toBe(
    "existing file",
  );
  expect(
    (await request("GET", "/api/project/tree?path=remote")).entries[0]
      .folderKinds,
  ).toEqual(["presentation", "notebook"]);
  expect((await request("GET", "/api/project/tree?path=remote/lab")).entries[0])
    .toMatchObject({ name: "planning", containsManagedDocuments: true });
  await request("POST", "/api/project/file/move", {
    path,
    directory: "",
    name: "Net.sql",
  });
  expect((await request("GET", "/api/queries/" + saved.id)).name).toBe("Net");
  expect(
    (await request("GET", "/api/project/document?path=Net.sql")).document,
  ).toEqual(doc);
  const raw = await request("GET", "/api/project/file?path=Net.sql");
  await request("PUT", "/api/project/file?path=Net.sql", {
    baseRevision: raw.revision,
    content: "select 91",
  });
  expect((await request("GET", "/api/queries/" + saved.id)).sql).toBe(
    "select 91",
  );
  await request("DELETE", "/api/project/entry?path=Net.sql");
  await request("GET", "/api/queries/" + saved.id, undefined, 404);
});

it.each([
  ["query", "queries", ".sql"],
  ["board", "boards", ".board.json"],
  ["presentation", "presentations", ".presentation.json"],
] as const)(
  "applies the %s folder only to new files, including after restart",
  async (kind, original, suffix) => {
    const foldersUrl = "/api/project/document-folders";
    const editorUrl = "/api/editor-documents/query";
    const create = (name: string) =>
      kind === "query"
        ? request("POST", editorUrl, {
            id: randomUUID(),
            name,
            sql: "select 1",
            connectionId: "",
          })
        : request("POST", "/api/boards", { name, kind });
    const doc = await create("Plan");
    const file = "Plan" + suffix;
    const path = original + "/" + file;
    const destination = "new/" + original;
    const expectedRef = { kind, id: doc.queryId ?? doc.id };
    const lookup = (path: string) =>
      request("GET", "/api/project/document?path=" + encodeURIComponent(path));
    const readFile = (path: string) => readFileSync(join(root, path), "utf8");
    const before = readFile(path);
    const marker = "Existing user file";
    mkdirSync(join(root, destination), { recursive: true });
    writeFileSync(join(root, destination, file), marker);

    const settings = {
      ...(await request("GET", foldersUrl)),
      [kind]: destination,
    };
    await request("PUT", foldersUrl, settings);
    expect(readFile(path)).toBe(before);
    expect(readdirSync(join(root, destination))).toEqual([file]);
    await app.close();
    await open();
    expect(await request("GET", foldersUrl)).toEqual(settings);
    expect((await lookup(path)).document).toEqual(expectedRef);
    expect((await lookup(destination + "/" + file)).document).toBeNull();

    if (kind === "query") {
      const updated = await request(
        "PATCH",
        "/api/editor-documents/" + doc.id,
        {
          sql: "select 2",
          baseRevision: doc.revision,
          mutationId: randomUUID(),
        },
      );
      expect(updated.projectPath).toBe(path);
      expect(readFile(path)).toBe("select 2");
    } else {
      const node = {
        id: "annotation",
        type: "artifact",
        position: { x: 10, y: 20 },
        data: { kind: "note", title: "Edited" },
        ...(kind === "presentation"
          ? { slideId: doc.document.slides[0].id }
          : {}),
      };
      await request("PATCH", "/api/boards/" + doc.id, {
        baseRevision: doc.revision,
        document: { ...doc.document, nodes: [node] },
      });
      expect(JSON.parse(readFile(path)).nodes[0].data.title).toBe("Edited");
    }
    expect((await lookup(path)).document).toEqual(expectedRef);
    const fresh = await create("Next");
    const freshPath = destination + "/Next" + suffix;
    expect((await lookup(freshPath)).document).toEqual({
      kind,
      id: fresh.queryId ?? fresh.id,
    });
    if (kind === "query") expect(readFile(freshPath)).toBe("select 1");
    else expect(JSON.parse(readFile(freshPath))).toEqual(fresh.document);
    expect(readdirSync(join(root, destination)).sort()).toEqual([
      "Next" + suffix,
      file,
    ]);
    expect(readFile(destination + "/" + file)).toBe(marker);
  },
);

it("keeps folder settings and native files local to each project", async () => {
  const otherRoot = mkdtempSync(
    join(tmpdir(), "miracle-other-project-documents-"),
  );
  const other = await startProject(otherRoot);
  try {
    const url = "/api/project/document-folders";
    const original = await other.request("GET", url);
    const board = await other.request("POST", "/api/boards", {
      name: "Shared",
    });
    const relative = original.board + "/Shared.board.json";
    const bytes = readFileSync(join(otherRoot, relative));
    await request("POST", "/api/boards", { name: "Shared" });
    await request("PUT", url, {
      ...(await request("GET", url)),
      board: "new-boards",
    });
    await request("POST", "/api/boards", { name: "Next" });

    expect(await other.request("GET", url)).toEqual(original);
    expect(
      await other.request("GET", "/api/project/document?path=" + relative),
    ).toEqual({
      document: { kind: "board", id: board.id },
    });
    expect(readFileSync(join(otherRoot, relative))).toEqual(bytes);
    expect(readdirSync(join(otherRoot, original.board))).toEqual([
      "Shared.board.json",
    ]);
    expect(existsSync(join(otherRoot, "new-boards"))).toBe(false);
  } finally {
    await other.app.close();
    rmSync(otherRoot, { recursive: true, force: true });
  }
});

it("saves and reopens a 1000-block board unchanged after rejecting a 1001st block", async () => {
  const nodes = Array.from({ length: 1000 }, (_, i) => ({
    id: String(i),
    type: "artifact",
    position: { x: (i % 35) * 224, y: Math.floor(i / 35) * 166 },
    data: { kind: "text", title: "", text: `Блок ${i + 1}` },
  }));
  const edges = Array.from({ length: 200 }, (_, i) => ({
    id: `edge-${i}`, source: String(i * 5 + 3), target: String(i * 5 + 4), label: String(i),
  }));
  const document = { schemaVersion: 1, nodes, edges };
  const board = await request("POST", "/api/boards", { name: "Large", document }, 201);
  expect(board.document).toEqual(document);
  const url = "/api/boards/" + board.id;
  nodes[999].data.text = "Сохранённая правка";
  const saved = await request("PATCH", url, { baseRevision: board.revision, document });
  expect(saved.revision).toBe(board.revision + 1);
  expect(saved.document).toEqual(document);

  const path = "boards/Large.board.json";
  const onDisk = () => readFileSync(join(root, path), "utf8");
  const before = onDisk();
  expect(JSON.parse(before)).toEqual(document);
  const oversized = { ...document, nodes: [...nodes, { ...nodes[0], id: "extra" }] };
  await request("PATCH", url, { baseRevision: saved.revision, document: oversized }, 400);
  await request("POST", "/api/boards", { name: "Overflow", document: oversized }, 400);
  expect(existsSync(join(root, "boards/Overflow.board.json"))).toBe(false);
  expect(onDisk()).toBe(before);

  await app.close();
  await open();
  const reopened = await request("POST", "/api/project/document/open", { path });
  expect(reopened.document.id).toBe(board.id);
  const restored = await request("GET", url);
  expect(restored.revision).toBe(saved.revision);
  expect(restored.document).toEqual(document);
});

it("materializes legacy boards after upgrade, restores missing document files and validates disk edits", async () => {
  const id = randomUUID();
  const board = { schemaVersion: 1, nodes: [], edges: [] };
  app.miracle.db.query(
    "INSERT INTO boards(id,name,document) VALUES(?1,?2,?3)",
    [id, "Legacy", board],
  );
  app.miracle.db.sqlite.exec(
    "ALTER TABLE connections DROP COLUMN jdbc_options_encrypted; DROP TABLE markdown_result_refs; DROP TABLE connection_metadata_pages; DROP TABLE project_documents; PRAGMA user_version=8",
  );
  await app.close();
  await open();
  const path = join(root, "boards", "Legacy.board.json");
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(board);
  expect((await request("GET", "/api/boards/" + id)).revision).toBe(1);
  writeFileSync(
    path,
    JSON.stringify({ ...board, viewport: { x: 1, y: 2, zoom: 1 } }),
  );
  const read = await request("GET", "/api/boards/" + id);
  expect(read.document.viewport.x).toBe(1);
  expect(read.revision).toBe(2);
  const presentation = await request("POST", "/api/boards", {
    name: "Slides",
    kind: "presentation",
  });
  expect(
    JSON.parse(
      readFileSync(
        join(root, "presentations/Slides.presentation.json"),
        "utf8",
      ),
    ),
  ).toEqual(presentation.document);
  await app.close();
  rmSync(path);
  await open();
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(read.document);
  writeFileSync(path, "bad JSON");
  await request("GET", "/api/boards/" + id, undefined, 400);
  expect(readFileSync(path, "utf8")).toBe("bad JSON");
  expect(
    app.miracle.db.query("SELECT revision FROM boards WHERE id=?1", [id])
      .rows[0].revision,
  ).toBe(2);
});

it("adopts a copied board only on explicit open and preserves its bytes on failed import", async () => {
  const name = "Copied.board.json";
  const source = '{ "schemaVersion": 1, "nodes": [], "edges": [] }';
  writeFileSync(join(root, name), source);
  const tree = await request("GET", "/api/project/tree");
  expect(
    tree.entries.find((r: { name: string }) => r.name === name).document,
  ).toBeUndefined();
  expect(await request("GET", "/api/boards")).toEqual([]);
  const opened = await request("POST", "/api/project/document/open", {
    path: name,
  });
  expect(opened.document.kind).toBe("board");
  expect((await request("GET", "/api/boards/" + opened.document.id)).name).toBe(
    "Copied",
  );
  expect(
    (await request("POST", "/api/project/document/open", { path: name }))
      .document,
  ).toEqual(opened.document);
  expect(readFileSync(join(root, name), "utf8")).toBe(source);
  const inaccessible = JSON.stringify({
    schemaVersion: 1,
    edges: [],
    nodes: [
      {
        id: "img",
        type: "artifact",
        position: { x: 1, y: 2 },
        data: {
          kind: "image",
          title: "Missing",
          image: {
            id: "a".repeat(64),
            mimeType: "image/png",
            size: 67,
            name: "missing.png",
          },
        },
      },
    ],
  });
  writeFileSync(join(root, "missing.board.json"), inaccessible);
  expect(
    (
      await request(
        "POST",
        "/api/project/document/open",
        { path: "missing.board.json" },
        400,
      )
    ).error,
  ).toMatch(/изображение.*не найдено/i);
  expect(readFileSync(join(root, "missing.board.json"), "utf8")).toBe(
    inaccessible,
  );
  expect(
    (await request("GET", "/api/project/document?path=missing.board.json"))
      .document,
  ).toBeNull();
  expect((await request("GET", "/api/boards")).length).toBe(1);
});

it("keeps a legacy ordinary file occupying a default folder name", async () => {
  await app.close();
  writeFileSync(join(root, "boards"), "keep");
  await open();
  const next = await request("GET", "/api/project/document-folders");
  expect(next.board).toBe("boards (2)");
  await request("POST", "/api/boards", { name: "First" });
  expect(readFileSync(join(root, "boards"), "utf8")).toBe("keep");
  expect(existsSync(join(root, next.board, "First.board.json"))).toBe(true);
});

it("replays an interrupted write independently and protects an externally changed destination", async () => {
  const board = await request("POST", "/api/boards", { name: "Crash" });
  const path = join(root, "boards/Crash.board.json");
  const original = readFileSync(path, "utf8");
  app.miracle.db.query(
    "UPDATE project_documents SET pending=1,previous_path=path WHERE id=?1",
    [board.id],
  );
  writeFileSync(path, "external conflict");
  await app.close();
  await open();
  await request("GET", "/api/boards/" + board.id, undefined, 409);
  await request(
    "PATCH",
    "/api/boards/" + board.id,
    {
      name: "Overwrite",
      baseRevision: board.revision,
      document: board.document,
    },
    409,
  );
  expect(readFileSync(path, "utf8")).toBe("external conflict");
  expect(
    app.miracle.db.query("SELECT revision FROM boards WHERE id=?1", [board.id])
      .rows[0].revision,
  ).toBe(board.revision);
  await request("POST", "/api/boards", { name: "Other" });
  expect(existsSync(join(root, "boards/Other.board.json"))).toBe(true);
  writeFileSync(path, original);
  expect((await request("GET", "/api/boards/" + board.id)).id).toBe(board.id);
  expect(
    app.miracle.db.query("SELECT pending FROM project_documents WHERE id=?1", [
      board.id,
    ]).rows[0].pending,
  ).toBe(0);
});

it("retains the exact imported bytes through folder changes, an explicit move, crash replay and missing-file recovery", async () => {
  await request("GET", "/api/project/tree");
  const path = "boards/Extension.board.json";
  const raw =
    '{\r\n"edges":[], "schemaVersion":1, "nodes":[], "vendor-data":{"key":"keep"}\r\n}\r\n';
  writeFileSync(join(root, path), raw);
  const { document } = await request("POST", "/api/project/document/open", {
    path,
  });
  const folders = await request("GET", "/api/project/document-folders");
  await request("PUT", "/api/project/document-folders", {
    ...folders,
    board: "analysis",
  });
  expect(readFileSync(join(root, path), "utf8")).toBe(raw);
  expect(readdirSync(join(root, "analysis"))).toEqual([]);
  await request("POST", "/api/project/file/move", {
    path,
    directory: "analysis",
    name: "Other.board.json",
  });
  const renamed = "analysis/Other.board.json";
  const finalPath = "analysis/Final.board.json";
  const id = document.id;
  app.miracle.db.query(
    "UPDATE project_documents SET pending=1,previous_path=path,path=?2 WHERE id=?1",
    [id, finalPath],
  );
  await app.close();
  await open();
  expect(existsSync(join(root, renamed))).toBe(false);
  expect(readFileSync(join(root, finalPath), "utf8")).toBe(raw);
  await app.close();
  rmSync(join(root, finalPath));
  await open();
  expect(readFileSync(join(root, finalPath), "utf8")).toBe(raw);
  expect(
    (await request("GET", "/api/project/document?path=" + finalPath)).document
      .id,
  ).toBe(id);
});

it("restores case-distinct source names as separate files even when their bytes match", async () => {
  const connectionId = (await request("GET", "/api/connections"))[0].id;
  const first = await request("POST", "/api/queries", {
    name: "First",
    connectionId,
    sql: "select 1",
  });
  const second = await request("POST", "/api/queries", {
    name: "Second",
    connectionId,
    sql: "select 1",
  });
  app.miracle.db.query("UPDATE project_documents SET path=?2 WHERE id=?1", [
    first.id,
    "restored/Costs.sql",
  ]);
  app.miracle.db.query("UPDATE project_documents SET path=?2 WHERE id=?1", [
    second.id,
    "restored/costs.sql",
  ]);
  app.miracle.db.query(
    "INSERT INTO app_settings(key,value) VALUES('project-documents-restored','1')",
  );
  await app.close();
  await open();
  const files = app.miracle.db.query(
    "SELECT id,path FROM project_documents ORDER BY id",
  ).rows;
  expect(files).toHaveLength(2);
  writeFileSync(join(root, files[0].path), "select 2");
  expect(readFileSync(join(root, files[1].path), "utf8")).toBe("select 1");
  expect((await request("GET", "/api/queries/" + files[0].id)).sql).toBe(
    "select 2",
  );
});


it("keeps the explorer available when the configured Jupyter folder is replaced with an inaccessible link", async () => {
  await request("GET", "/api/project/tree");
  rmSync(join(root, "notebooks"), { recursive: true });
  symlinkSync(join(root, ".miracle"), join(root, "notebooks"));
  const tree = await request("GET", "/api/project/tree");
  const paths = tree.entries.map((entry: { path: string }) => entry.path);
  expect(paths).toContain("queries");
  expect(paths).not.toContain("notebooks");
});


it("creates each new editor and its SQL file atomically in the configured folder, preserving existing files and deduplicating retries", async () => {
  const folders = await request("GET", "/api/project/document-folders");
  await request("PUT", "/api/project/document-folders", { ...folders, query: "reports/sql" });
  writeFileSync(join(root, "reports/sql/query_1.sql"), "ordinary");
  const connectionId = (await request("GET", "/api/connections"))[0].id;
  const endpoint = "/api/editor-documents/query";
  const first = { id: randomUUID(), connectionId, sql: "" };
  const second = { ...first, id: randomUUID() };
  const [a, b, retry] = await Promise.all([first, second, first].map((body) => request("POST", endpoint, body, 201)));
  expect(retry).toEqual(a);
  expect([a.name, b.name].sort()).toEqual(["query_2.sql", "query_3.sql"]);
  expect(a.projectPath).toBe("reports/sql/" + a.name);
  expect(readFileSync(join(root, a.projectPath), "utf8")).toBe("");
  expect(readFileSync(join(root, "reports/sql/query_1.sql"), "utf8")).toBe("ordinary");
  expect(await request("GET", "/api/project/document?path=" + a.projectPath)).toEqual({ document: { kind: "query", id: a.queryId } });
  expect(await request("GET", "/api/editor-documents")).toHaveLength(2);
  expect(await request("GET", "/api/queries")).toHaveLength(2);
  await request("DELETE", "/api/editor-documents/" + a.id, { baseRevision: a.revision, mutationId: randomUUID() });
  await request("POST", endpoint, first, 409);
  expect(await request("GET", "/api/queries")).toHaveLength(2);
  expect(await request("GET", "/api/editor-documents")).toHaveLength(1);
});

it("keeps disk SQL, query and editor in sync on edits, reopen, native edits and rejected stale writes", async () => {
  const endpoint = "/api/editor-documents/query";
  const connectionId = (await request("GET", "/api/connections"))[0].id;
  const doc = await request("POST", endpoint, { id: randomUUID(), name: "Cost.sql", sql: "select 1", connectionId }, 201);
  const route = "/api/editor-documents/" + doc.id;
  const file = join(root, "queries/Cost.sql");
  const patch = { sql: "select 2", baseRevision: doc.revision, mutationId: randomUUID() };
  const edited = await request("PATCH", route, patch);
  expect(readFileSync(file, "utf8")).toBe("select 2");
  expect(edited.queryRevision).toBe(doc.queryRevision + 1);
  expect(await request("PATCH", route, patch)).toEqual(edited);
  expect((await request("GET", "/api/queries/" + doc.queryId)).sql).toBe("select 2");
  await request("PATCH", route, { queryId: null, baseRevision: edited.revision, mutationId: randomUUID() }, 409);
  writeFileSync(file, "select 3");
  await request("PATCH", route, { sql: "overwritten", baseRevision: edited.revision, mutationId: randomUUID() }, 409);
  expect(readFileSync(file, "utf8")).toBe("select 3");
  const latest = await request("GET", route);
  expect(latest.sql).toBe("select 3");
  expect((await request("GET", "/api/queries/" + doc.queryId)).sql).toBe("select 3");
  await request("DELETE", route, { baseRevision: latest.revision, mutationId: randomUUID() });
  const a = await request("POST", endpoint, { id: randomUUID(), queryId: doc.queryId }, 201);
  const b = await request("POST", endpoint, { id: randomUUID(), queryId: doc.queryId }, 201);
  expect(a.id).toBe(b.id);
  expect(a.sql).toBe("select 3");
  await request("PATCH", "/api/editor-documents/" + b.id, { sql: "", baseRevision: b.revision, mutationId: randomUUID() });
  expect(readFileSync(file, "utf8")).toBe("");
});


it("reuses a clean legacy editor on file open and preserves divergent legacy drafts", async () => {
  const editors = "/api/editor-documents";
  const files = editors + "/query";
  const connectionId = (await request("GET", "/api/connections"))[0].id;
  const source = { name: "Old.sql", connectionId, sql: "select 1" };
  const query = await request("POST", "/api/queries", source);
  const linked = { ...source, queryId: query.id, queryRevision: query.revision };
  const draft = await request("POST", editors, { ...linked, sql: "my older draft" }, 201);
  const clean = await request("POST", editors, linked, 201);
  await request("POST", files, { id: randomUUID(), queryId: query.id, sql: "other SQL" }, 400);
  const open = await request("POST", files, { id: randomUUID(), queryId: query.id }, 201);
  expect(open).toMatchObject({ id: clean.id, projectPath: "queries/Old.sql", sql: "select 1" });
  expect(await request("GET", editors)).toHaveLength(2);
  expect((await request("GET", editors + "/" + draft.id)).projectPath).toBeUndefined();
  await request("PATCH", editors + "/" + open.id, { sql: "select 2", baseRevision: open.revision, mutationId: randomUUID() });
  expect(readFileSync(join(root, open.projectPath), "utf8")).toBe("select 2");
  expect((await request("GET", editors + "/" + draft.id)).sql).toBe("my older draft");
});

it.each(["tree", "query"])("keeps an open editor as a working draft after a %s deletion", async (via) => {
  const open = await request("POST", "/api/editor-documents/query", { id: randomUUID(), connectionId: "", sql: "select 20" }, 201);
  const old = open.projectPath;
  await request("POST", "/api/project/file/move", { path: old, directory: "", name: "renamed.sql" });
  const route = "/api/editor-documents/" + open.id;
  const moved = await request("GET", route);
  expect(moved.projectPath).toBe("renamed.sql");
  const latestEvent = app.miracle.db.query("SELECT payload FROM project_events WHERE type='editor.updated' AND entity_id=?1 ORDER BY id DESC LIMIT 1", [open.id]).rows[0];
  expect(JSON.parse(latestEvent.payload).projectPath).toBe("renamed.sql");
  if (via === "tree") await request("DELETE", "/api/project/entry?path=renamed.sql");
  else await request("DELETE", "/api/queries/" + open.queryId, { baseRevision: moved.queryRevision, mutationId: randomUUID() });
  const draft = await request("GET", route);
  expect(draft).not.toHaveProperty("projectPath");
  expect(draft).not.toHaveProperty("queryId");
  expect(draft).not.toHaveProperty("queryRevision");
  expect(draft.sql).toBe("select 20");
  await request("PATCH", route, { sql: "my safe copy", baseRevision: draft.revision, mutationId: randomUUID() });
  expect(existsSync(join(root, "renamed.sql"))).toBe(false);
  expect((await request("GET", route)).sql).toBe("my safe copy");
});

it("replays a committed query creation after a projection conflict without replacing a competing file", async () => {
  const dir = join(root, "queries");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "Race.sql");
  const db = app.miracle.db;
  const afterCommit = db.afterCommit.bind(db);
  vi.spyOn(db, "afterCommit").mockImplementationOnce((effect) => afterCommit(() => {
    writeFileSync(file, "external file");
    effect();
  }));
  const body = { id: randomUUID(), connectionId: "", sql: "select 1", name: "Race.sql" };
  try {
    await request("POST", "/api/editor-documents/query", body, 409);
    expect(readFileSync(file, "utf8")).toBe("external file");
    expect(await request("GET", "/api/queries")).toHaveLength(1);
    renameSync(file, join(dir, "external.sql"));
    const editor = await request("POST", "/api/editor-documents/query", body, 201);
    expect(editor.projectPath).toBe("queries/Race.sql");
    expect(readFileSync(file, "utf8")).toBe("select 1");
    const patch = { sql: "select 2", mutationId: randomUUID(), baseRevision: editor.revision };
    const route = "/api/editor-documents/" + editor.id;
    vi.mocked(db.afterCommit).mockImplementationOnce((effect) => afterCommit(() => {
      writeFileSync(file, "external edit");
      effect();
    }));
    await request("PATCH", route, patch, 409);
    expect(readFileSync(file, "utf8")).toBe("external edit");
    writeFileSync(file, "select 1");
    const updated = await request("PATCH", route, patch);
    expect(updated).toMatchObject({ sql: "select 2", queryRevision: editor.queryRevision + 1, revision: editor.revision + 1 });
    expect(readFileSync(file, "utf8")).toBe("select 2");
    expect(await request("GET", "/api/editor-documents")).toHaveLength(1);
    expect(await request("GET", "/api/queries")).toHaveLength(1);
  } finally { vi.restoreAllMocks(); }
});
