import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildApp } from "../src/server/app";
import { DEFAULT_PRESENTATION_GRID } from "../src/shared/presentation";
import type { Board } from "../src/shared/types";

it("uses the authenticated board API for presentation creation, filtering and slide operations", async () => {
  const root = mkdtempSync(join(tmpdir(), "miracle-presentation-api-"));
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  try {
    app = await buildApp({
      projectRoot: root,
      dataDir: join(root, ".miracle"),
      serveStatic: false,
      appOrigin: "http://127.0.0.1:5178",
    });
    const host = "127.0.0.1:5178";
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
    const board = await app.inject({
      method: "POST",
      url: "/api/boards",
      headers,
      payload: { name: "Board" },
    });
    expect(board.statusCode, board.body).toBe(201);
    const grid = { ...DEFAULT_PRESENTATION_GRID, columns: 4, marginX: 88 };
    const setGrid = (columns: number) => app!.inject({
      method: "PUT", url: "/api/settings/presentation-grid", headers, payload: { ...grid, columns },
    });
    expect((await setGrid(4)).statusCode).toBe(200);
    const createPayload = { name: "Deck", kind: "presentation", mutationId: randomUUID() };
    const created = await app.inject({
      method: "POST",
      url: "/api/boards",
      headers,
      payload: createPayload,
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id, revision, document } = created.json<Board>();
    expect(document.kind).toBe("presentation");
    expect(document.slides).toHaveLength(1);
    expect(document.slides?.[0]).toMatchObject({ width: 1280, height: 720 });
    expect(document.slides?.[0].grid).toEqual(grid);
    for (const [kind, expectedId] of [
      ["board", board.json().id],
      ["presentation", id],
    ]) {
      const list = await app.inject({
        url: `/api/boards?kind=${kind}`,
        headers,
      });
      expect(list.statusCode, list.body).toBe(200);
      expect(list.json()).toMatchObject([{ id: expectedId, kind }]);
    }
    const invalid = await app.inject({
      url: "/api/boards?kind=unknown",
      headers,
    });
    expect(invalid.statusCode).toBe(400);
    expect((await setGrid(8)).statusCode).toBe(200);
    const replay = await app.inject({ method: "POST", url: "/api/boards", headers, payload: createPayload });
    expect(replay.statusCode, replay.body).toBe(201);
    expect(replay.json<Board>().document).toEqual(document);
    const file = await app.inject({
      method: "POST", url: "/api/project/file", headers, payload: { directory: "", name: "notes.presentation.json" },
    });
    expect(file.statusCode, file.body).toBe(201);
    expect(JSON.parse(file.json().content).slides[0].grid).toEqual({ ...grid, columns: 8 });
    const copy = await app.inject({
      method: "POST", url: "/api/boards", headers,
      payload: { name: "Explicit legacy document", kind: "presentation",
        document: { ...document, slides: [{ id: "original", title: "Original", background: "#ffffff" }] } },
    });
    expect(copy.statusCode, copy.body).toBe(201);
    expect(copy.json<Board>().document.slides?.[0].grid).toBeUndefined();
    expect(copy.json<Board>().document.slides?.[0].width).toBeUndefined();
    const patch = await app.inject({
      method: "PATCH",
      url: `/api/boards/${id}`,
      headers,
      payload: {
        baseRevision: revision,
        mutationId: randomUUID(),
        operations: [
          {
            type: "update_slide",
            id: document.slides![0].id,
            patch: { width: 540.5, height: 960, lockAspectRatio: true },
          },
          {
            type: "add_slide",
            slide: { id: "next", title: "Next", background: "#112233" },
          },
          { type: "add_slide", slide: {
            id: "explicit", title: "Explicit", background: "#ffffff", grid,
            width: 1024, height: 768, lockAspectRatio: false,
          } },
        ],
      },
    });
    expect(patch.statusCode, patch.body).toBe(200);
    expect(patch.json<Board>().document.slides).toMatchObject([
      { id: document.slides?.[0].id, grid, width: 540.5, height: 960, lockAspectRatio: true },
      { id: "next", title: "Next", background: "#112233", grid: { ...grid, columns: 8 },
        width: 540.5, height: 960, lockAspectRatio: true },
      { id: "explicit", grid, width: 1024, height: 768, lockAspectRatio: false },
    ]);
    const updateBackground = (
      baseRevision: number,
      backgroundGradient: unknown,
    ) =>
      app!.inject({
        method: "PATCH",
        url: `/api/boards/${id}`,
        headers,
        payload: {
          baseRevision,
          mutationId: randomUUID(),
          operations: [
            {
              type: "update_slide",
              id: "next",
              patch: { backgroundGradient },
            },
          ],
        },
      });
    const gradient = { endColor: "#abcdef", angle: 90 };
    const gradientPatch = await updateBackground(
      patch.json<Board>().revision,
      gradient,
    );
    expect(gradientPatch.statusCode, gradientPatch.body).toBe(200);
    expect(gradientPatch.json<Board>().document.slides?.[1]).toMatchObject({
      id: "next",
      title: "Next",
      background: "#112233",
      backgroundGradient: gradient,
    });
    const gradientRevision = gradientPatch.json<Board>().revision;
    for (const invalidGradient of [
      { endColor: "#abc", angle: 90 },
      { endColor: "#abcdef", angle: 360 },
      { endColor: "#abcdef", angle: 120.5 },
    ]) {
      const badGradient = await updateBackground(
        gradientRevision,
        invalidGradient,
      );
      expect(badGradient.statusCode, badGradient.body).toBe(400);
    }
    const solidPatch = await updateBackground(gradientRevision, null);
    expect(solidPatch.statusCode, solidPatch.body).toBe(200);
    expect(solidPatch.json<Board>().document.slides?.[1]).toMatchObject({
      background: "#112233",
      backgroundGradient: null,
    });
  } finally {
    await app?.close();
    rmSync(root, { recursive: true, force: true });
  }
});
