import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildApp } from "../src/server/app";
import { DEFAULT_PRESENTATION_GRID } from "../src/shared/presentation";

it("keeps the workspace grid across restarts and preserves it after an invalid edit", async () => {
  const projectRoot = mkdtempSync(join(tmpdir(), "miracle-grid-"));
  const host = "127.0.0.1:5178";
  const options = { projectRoot, dataDir: join(projectRoot, ".miracle"), appOrigin: `http://${host}`, serveStatic: false };
  const url = "/api/settings/presentation-grid";
  const grid = { ...DEFAULT_PRESENTATION_GRID, columns: 6, marginX: 120, visible: true, snap: false };
  let app = await buildApp(options);
  const login = async () => {
    const response = await app.inject({ url: "/api/session", headers: { host } });
    return {
      host, origin: options.appOrigin,
      cookie: String(response.headers["set-cookie"]).split(";")[0]!,
      "x-csrf-token": response.json().csrfToken as string,
    };
  };
  try {
    let headers = await login();
    expect((await app.inject({ url, headers })).json()).toEqual(DEFAULT_PRESENTATION_GRID);
    const saved = await app.inject({ method: "PUT", url, headers, payload: grid });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.headers["content-type"]).toMatch(/^application\/json/);
    expect(saved.headers["x-content-type-options"]).toBe("nosniff");
    expect(saved.json()).toEqual(grid);
    const invalid = await app.inject({ method: "PUT", url, headers, payload: { ...grid, columns: 24, gutter: 200 } });
    expect(invalid.statusCode).toBe(400);
    await app.close();
    app = await buildApp(options);
    headers = await login();
    expect((await app.inject({ url, headers })).json()).toEqual(grid);
  } finally {
    await app.close();
    rmSync(projectRoot, { recursive: true, force: true });
  }
});
