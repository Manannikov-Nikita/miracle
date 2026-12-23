import {
  existsSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { buildApp } from "../src/server/app";

const roots: string[] = [];
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
async function open(port: number, name: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "miracle-file-api-")));
  roots.push(root);
  const project = join(root, "project");
  mkdirSync(project);
  writeFileSync(join(project, name), "file contents are not listed");
  vi.stubEnv("MIRACLE_INSTALL_ROOT", join(root, "install"));
  const origin = `http://127.0.0.1:${port}`;
  const app = await buildApp({
    projectRoot: project,
    dataDir: join(project, ".miracle"),
    appOrigin: origin,
    serveStatic: false,
  });
  apps.push(app);
  const response = await app.inject({
    url: "/api/session",
    headers: { host: `127.0.0.1:${port}` },
  });
  const session = response.json();
  const headers = {
    host: `127.0.0.1:${port}`,
    origin,
    cookie: String(response.headers["set-cookie"]).split(";")[0],
    "x-miracle-instance": session.instanceId,
    "x-miracle-workspace": session.workspaceId,
  };
  return { app, headers, csrf: session.csrfToken, project };
}

it("authenticates file suggestions and isolates project, instance, Host and Origin", async () => {
  const first = await open(3031, "first file.sql");
  const second = await open(3032, "second.sql");
  const response = await first.app.inject({
    url: "/api/project/files?q=first",
    headers: first.headers,
  });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({
    files: ["first file.sql"],
    truncated: false,
  });
  expect(
    (
      await second.app.inject({
        url: "/api/project/files",
        headers: second.headers,
      })
    ).json(),
  ).toEqual({ files: ["second.sql"], truncated: false });
  for (const headers of [
    { host: first.headers.host },
    { ...first.headers, origin: "https://foreign.example" },
    { ...first.headers, host: "foreign.example" },
    {
      ...first.headers,
      "x-miracle-instance": second.headers["x-miracle-instance"],
    },
    {
      ...first.headers,
      "x-miracle-workspace": second.headers["x-miracle-workspace"],
    },
    { ...first.headers, cookie: second.headers.cookie },
  ])
    expect(
      (await first.app.inject({ url: "/api/project/files", headers }))
        .statusCode,
    ).toBeGreaterThanOrEqual(400);
  expect(
    (
      await first.app.inject({
        url: `/api/project/files?q=${"a".repeat(201)}`,
        headers: first.headers,
      })
    ).statusCode,
  ).toBe(400);
});

it("creates named project files in nested folders without overwriting files or following symlinks", async () => {
  const { app, headers, csrf, project } = await open(3031, "existing.sql");
  const post = (directory: string, name = "sales.board.json") => app.inject({
    method: "POST", url: "/api/project/file", headers: { ...headers, "x-csrf-token": csrf },
    payload: { directory, name, createParents: true },
  });
  const file = await post("reports/2025");
  expect(file.statusCode).toBe(201);
  expect(JSON.parse(file.json().content)).toMatchObject({ nodes: [], edges: [] });
  expect((await post("reports/2025")).statusCode).toBe(409);
  expect((await post("", "existing.sql")).statusCode).toBe(409);
  expect((await post("unused/../outside")).statusCode).toBe(400);
  expect(existsSync(join(project, "unused"))).toBe(false);
  expect((await post(".miracle/internals")).statusCode).toBe(403);
  symlinkSync(join(project, "reports"), join(project, "alias"), "dir");
  expect((await post("alias/other")).statusCode).toBe(403);
  expect(existsSync(join(project, "reports/other"))).toBe(false);
  const sibling = join(project, "..", "project-sibling");
  mkdirSync(sibling);
  symlinkSync(sibling, join(project, "redirect"), "dir");
  expect((await post("redirect/subdir")).statusCode).toBe(403);
  expect(existsSync(join(sibling, "subdir"))).toBe(false);
});

it("shares file editor identities across opens and atomic saves, follows moves and distinguishes replacements", async () => {
  const { app, headers, csrf, project } = await open(3031, "sales.sql");
  const read = async (path: string) => {
    const reply = await app.inject({
      url: "/api/project/file",
      query: { path },
      headers,
    });
    expect(reply.statusCode).toBe(200);
    return reply.json();
  };
  const writes = { ...headers, "x-csrf-token": csrf };
  const [left, right] = await Promise.all([
    read("sales.sql"),
    read("sales.sql"),
  ]);
  expect(left.editorId).toBeTruthy();
  expect(left.editorId).toBe(right.editorId);
  const save = await app.inject({
    method: "PUT",
    url: "/api/project/file?path=sales.sql",
    headers: writes,
    payload: { content: "select 42", baseRevision: left.revision },
  });
  expect(save.statusCode).toBe(200);
  expect(save.json().editorId).toBe(left.editorId);
  mkdirSync(join(project, "reports"));
  const moved = await app.inject({
    method: "POST",
    url: "/api/project/file/move",
    headers: writes,
    payload: { path: "sales.sql", directory: "reports" },
  });
  expect(moved.statusCode).toBe(200);
  expect((await read("reports/sales.sql")).editorId).toBe(left.editorId);
  writeFileSync(join(project, "sales.sql"), "select 1");
  expect((await read("sales.sql")).editorId).not.toBe(left.editorId);
  const movedDirectory = await app.inject({
    method: "POST",
    url: "/api/project/file/move",
    headers: writes,
    payload: { path: "reports", directory: "", name: "archived" },
  });
  expect(movedDirectory.statusCode).toBe(200);
  expect((await read("archived/sales.sql")).editorId).toBe(left.editorId);
  const removed = await app.inject({
    method: "DELETE",
    url: "/api/project/entry?path=archived%2Fsales.sql",
    headers: writes,
  });
  expect(removed.statusCode).toBe(200);
  writeFileSync(join(project, "archived", "sales.sql"), "new file");
  expect((await read("archived/sales.sql")).editorId).not.toBe(left.editorId);
});
