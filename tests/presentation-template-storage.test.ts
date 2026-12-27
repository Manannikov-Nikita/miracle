import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildApp } from "../src/server/app";
import { boardDocumentSchema } from "../src/shared/board-schema";
import { emptyPresentationDocument } from "../src/shared/presentation";
import type { Board, BoardSummary } from "../src/shared/types";

it("only accepts the template marker on presentations", () => {
  const board = { schemaVersion: 1, nodes: [], edges: [], isTemplate: true };
  expect(boardDocumentSchema.safeParse(board).success).toBe(false);
  expect(boardDocumentSchema.safeParse({ ...board, kind: "board" }).success).toBe(false);
  expect(boardDocumentSchema.safeParse({
    ...emptyPresentationDocument(), isTemplate: false,
  }).success).toBe(false);
});

it("keeps templates as separate project files across retries, edits and moves", async () => {
  const projectRoot = mkdtempSync(join(tmpdir(), "miracle-deck-templates-"));
  const host = "127.0.0.1:5178";
  const origin = `http://${host}`;
  const app = await buildApp({
    projectRoot, dataDir: join(projectRoot, ".miracle"), serveStatic: false, appOrigin: origin,
  });
  try {
    const session = await app.inject({ url: "/api/session", headers: { host } });
    const headers = {
      host, origin,
      cookie: String(session.headers["set-cookie"]).split(";")[0]!,
      "x-csrf-token": session.json().csrfToken as string,
    };
    const folders = await app.inject({
      method: "PUT", url: "/api/project/document-folders", headers,
      payload: { query: "queries", board: "boards", presentation: "reports", notebook: "notebooks" },
    });
    expect(folders.statusCode, folders.body).toBe(200);
    const create = async (document: Board["document"], mutationId = randomUUID()) => {
      const result = await app.inject({
        method: "POST", url: "/api/boards", headers,
        payload: { name: "Sales", kind: "presentation", mutationId, document },
      });
      expect(result.statusCode, result.body).toBe(201);
      return result.json<Board>();
    };
    const plain = await create(emptyPresentationDocument());
    const document = { ...plain.document, isTemplate: true as const };
    const mutationId = randomUUID();
    const template = await create(document, mutationId);
    expect((await create(document, mutationId)).id).toBe(template.id);
    const another = await create(document);
    const path = "reports/templates/Sales.presentation.json";
    const read = (file: string) => JSON.parse(readFileSync(join(projectRoot, file), "utf8"));
    expect(read("reports/Sales.presentation.json")).toEqual(plain.document);
    expect(read(path)).toEqual(document);
    expect(read("reports/templates/Sales (2).presentation.json")).toEqual(document);
    const list = await app.inject({ url: "/api/boards?kind=presentation", headers });
    const summaries = list.json<BoardSummary[]>();
    expect(summaries).toHaveLength(3);
    expect(summaries.find((item) => item.id === plain.id)).not.toHaveProperty("isTemplate");
    for (const id of [template.id, another.id])
      expect(summaries.find((item) => item.id === id)?.isTemplate).toBe(true);

    const url = `/api/boards/${template.id}`;
    const invalid = await app.inject({
      method: "PATCH", url, headers,
      payload: { baseRevision: template.revision, document: plain.document },
    });
    expect(invalid.statusCode).toBe(400);
    const move = await app.inject({
      method: "POST", url: "/api/project/file/move", headers,
      payload: { path, directory: "reports", name: "Shared.presentation.json" },
    });
    expect(move.statusCode, move.body).toBe(200);
    const moved = (await app.inject({ url, headers })).json<Board>();
    const edited = {
      ...moved.document,
      slides: moved.document.slides!.map((slide) => ({ ...slide, title: "Revenue" })),
    };
    const saved = await app.inject({
      method: "PATCH", url, headers,
      payload: { baseRevision: moved.revision, name: "Monthly", document: edited },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(existsSync(join(projectRoot, path))).toBe(false);
    expect(read("reports/Monthly.presentation.json")).toEqual({ ...edited, isTemplate: true });
    expect(read("reports/Sales.presentation.json")).toEqual(plain.document);
    const external = { ...document, slides: [{ ...document.slides![0], title: "Quarterly" }] };
    writeFileSync(join(projectRoot, "reports/Monthly.presentation.json"), JSON.stringify(external));
    const refreshed = await app.inject({ url, headers });
    expect(refreshed.json<Board>().document).toEqual(external);
  } finally {
    await app.close();
    rmSync(projectRoot, { recursive: true, force: true });
  }
});
