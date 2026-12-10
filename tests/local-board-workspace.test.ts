// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  ProjectSync,
  ProjectSyncContext,
} from "../src/client/agents/ProjectSync";
import {
  agentDraftKey,
  draftKey,
  useBoard,
} from "../src/client/board/useBoard";
import type { Board, BoardDocument } from "../src/shared/types";
import { boardDocumentSchema } from "../src/server/validation";
import { createResultVisualTable } from "../src/shared/visual-table";

const documentWith = (text: string): BoardDocument => ({
  schemaVersion: 1,
  nodes: [
    {
      id: "note",
      type: "artifact",
      position: { x: 0, y: 0 },
      data: { title: "Note", kind: "note", text },
    },
  ],
  edges: [],
});
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

describe("personal board drafts and revisions", () => {
  let project: ProjectSync;
  let root: Root;
  let host: HTMLDivElement;
  let store: ReturnType<typeof useBoard>;
  let boards: Board[];
  let changes: unknown[];
  let rejectRevision: boolean;
  let emitSavedBoard: boolean;
  let afterSaveEcho: (() => void) | undefined;
  const notify = vi.fn();
  function Workspace({ id, pinnedId }: { id: string; pinnedId?: string }) {
    store = useBoard(id, notify, "board", true, pinnedId);
    return createElement(
      "div",
      null,
      `${store.board?.name ?? ""}: ${store.board?.document.nodes[0]?.data.text ?? ""} ${store.state}`,
    );
  }
  beforeEach(() => {
    project = new ProjectSync();
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    boards = [
      {
        id: "first",
        name: "First",
        revision: 3,
        document: documentWith("server first"),
        updatedAt: "2026-10-30T00:00:00.000Z",
      },
      {
        id: "second",
        name: "Second",
        revision: 5,
        document: documentWith("server second"),
        updatedAt: "2026-10-30T00:00:00.000Z",
      },
    ];
    changes = [];
    rejectRevision = false;
    emitSavedBoard = false;
    afterSaveEcho = undefined;
    vi.stubGlobal("fetch", async (path: string, options: RequestInit = {}) => {
      if (path === "/api/boards" && options.method === "POST") {
        const input = JSON.parse(String(options.body));
        const created = {
          ...boards[0],
          id: "created",
          name: input.name,
          document: input.document,
        };
        boards.push(created);
        return response(created, 201);
      }
      if (path === "/api/boards")
        return response(boards.map(({ document, ...summary }) => summary));
      const board = boards.find((b) => path === `/api/boards/${b.id}`)!;
      if (!board) return response({ error: "Документ не найден" }, 404);
      if (options.method === "DELETE") {
        const deletion = JSON.parse(options.body as string);
        changes.push(deletion);
        if (rejectRevision || deletion.baseRevision !== board.revision)
          return response(
            { error: "Revision conflict", code: "REVISION_CONFLICT" },
            409,
          );
        boards = boards.filter((b) => b.id !== board.id);
        return new Response(null, { status: 204 });
      }
      if (options.method === "PATCH") {
        const patch = JSON.parse(options.body as string);
        changes.push(patch);
        if (rejectRevision || patch.baseRevision !== board.revision)
          return response(
            { error: "Revision conflict", code: "REVISION_CONFLICT" },
            409,
          );
        board.document = boardDocumentSchema.parse(patch.document);
        board.revision++;
        if (emitSavedBoard) {
          project.emit({
            id: board.revision,
            type: "board.updated",
            data: structuredClone(board),
          });
          afterSaveEcho?.();
        }
      }
      return response(board);
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  async function open(id = "workspace-a", pinnedId?: string) {
    await act(async () =>
      root.render(
        createElement(
          ProjectSyncContext.Provider,
          { value: project },
          createElement(Workspace, {
            key: JSON.stringify([id, pinnedId]),
            id,
            pinnedId,
          }),
        ),
      ),
    );
  }

  it("restores pinned tabs with one catalogue read and starts each addressed read immediately", async () => {
    const savedFetch = fetch;
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const read = vi.fn(async (path: RequestInfo | URL, options?: RequestInit) => {
      if (path === "/api/boards") await gate;
      return savedFetch(path, options);
    });
    vi.stubGlobal("fetch", read);
    async function renderTabs(ids: string[]) {
      await act(async () => root.render(createElement(
        ProjectSyncContext.Provider, { value: project },
        ids.map(id => createElement(Workspace, { key: id, id: "workspace-a", pinnedId: id })),
      )));
    }
    await renderTabs(["first", "second"]);
    expect(read.mock.calls.map(([path]) => path).sort()).toEqual([
      "/api/boards", "/api/boards/first", "/api/boards/second",
    ]);
    const catalogSignal = read.mock.calls.find(([path]) => path === "/api/boards")![1]!.signal!;
    await renderTabs(["second"]);
    expect(catalogSignal.aborted).toBe(false);
    await act(async () => finish());
    expect(host.textContent).toContain("Second");

    boards[0].name = "Renamed";
    await renderTabs(["first", "second"]);
    expect(read.mock.calls.filter(([path]) => path === "/api/boards")).toHaveLength(2);
    expect(host.textContent).toContain("Renamed");
  });

  it("reports catalogue access failure without publishing a parallel document response", async () => {
    const key = draftKey("workspace-a", "first");
    const localDraft = JSON.stringify({
      baseRevision: 3, document: documentWith("do not expose this draft"),
    });
    localStorage.setItem(key, localDraft);
    const savedFetch = fetch;
    let deny!: (response: Response) => void;
    const catalogue = new Promise<Response>(resolve => { deny = resolve; });
    vi.stubGlobal("fetch", (path: RequestInfo | URL, options?: RequestInit) =>
      path === "/api/boards" ? catalogue : savedFetch(path, options));
    notify.mockClear();
    await open("workspace-a", "first");
    expect(store.board).toBeNull();
    await act(async () => deny(response({ error: "Access denied" }, 403)));
    expect(store.board).toBeNull();
    expect(store.ready).toBe(false);
    expect(store.missing).toBe(false);
    expect(localStorage.getItem(key)).toBe(localDraft);
    expect(notify).toHaveBeenCalledExactlyOnceWith("Access denied", "error");
  });

  it("keeps a board update received during a parallel pinned open", async () => {
    const savedFetch = fetch;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.stubGlobal("fetch", async (path: RequestInfo | URL, options?: RequestInit) => {
      const snapshot = await savedFetch(path, options);
      if (path === "/api/boards") await gate;
      return snapshot;
    });
    await open("workspace-a", "first");
    const updated = { ...boards[0], revision: boards[0].revision + 1, name: "Latest" };
    await act(async () => project.emit({
      id: 8, type: "board.updated", data: updated,
    }));
    await act(async () => release());
    expect(store.board).toEqual(updated);
    expect(store.list.find(item => item.id === updated.id)?.name).toBe("Latest");
  });

  it("keeps a named tab bound to its board when a sibling is opened, created or deleted", async () => {
    localStorage.setItem("miracle:selected-board:workspace-a", "first");
    await open("workspace-a", "second");
    expect(store.board?.id).toBe("second");
    await act(async () => {
      await store.select("first");
    });
    expect(store.board?.id).toBe("second");
    await act(async () => {
      const created = await store.create("Copy", store.board!.document);
      expect(created.id).toBe("created");
    });
    expect(store.board?.id).toBe("second");
    expect(localStorage.getItem("miracle:selected-board:workspace-a")).toBe(
      "first",
    );
    await act(async () => {
      await store.remove();
    });
    expect(store.removed).toBe(true);
    expect(store.board).toBeNull();
    expect(boards.map((b) => b.id)).toEqual(["first", "created"]);
  });

  it("retains a pinned board's local edits when it disappears", async () => {
    await open("workspace-a", "second");
    await act(async () => {
      store.change(documentWith("draft before deletion"));
    });
    await act(async () => {
      project.emit({
        id: 8,
        type: "board.deleted",
        entityId: "second",
        data: { id: "second" },
      });
    });
    expect(store.removed).toBe(false);
    expect(store.conflict).toBe(true);
    expect(store.missing).toBe(true);
    expect(store.board?.document.nodes[0].data.text).toBe(
      "draft before deletion",
    );
    boards = boards.filter((board) => board.id !== "second");
    await open("detour", "first");
    await open("workspace-a", "second");
    expect(store.missing).toBe(true);
    expect(store.board?.document.nodes[0].data.text).toBe(
      "draft before deletion",
    );
    await expect(project.prepare()).resolves.toEqual({});
    await act(async () => store.reload());
    expect(localStorage.getItem(draftKey("workspace-a", "second"))).toContain(
      "draft before deletion",
    );
  });

  it("removes a clean pinned tab after its board disappears", async () => {
    await open("workspace-a", "second");
    await act(async () => store.change(documentWith("temporary edit")));
    await act(async () => store.change(documentWith("server second")));
    expect(localStorage.getItem(draftKey("workspace-a", "second"))).toBeNull();
    boards = boards.filter((board) => board.id !== "second");
    await act(async () => project.rehydrate());
    expect(store.removed).toBe(true);
    expect(store.board).toBeNull();
  });

  it("retires the missing tab and its original draft after creating a recovery copy", async () => {
    localStorage.setItem(
      draftKey("workspace-a", "second"),
      JSON.stringify({ baseRevision: 5, document: documentWith("orphaned note") }),
    );
    boards = boards.filter((board) => board.id !== "second");
    await open("workspace-a", "second");
    const orphan = store.board!;
    let copy!: Board;
    await act(async () => {
      copy = await store.create("Recovered note", orphan.document);
      store.finishMissingRecovery(orphan, "copy");
    });
    expect(copy.document.nodes[0].data.text).toBe("orphaned note");
    expect(store.board).toBeNull();
    expect(store.removed).toBe(true);
    expect(localStorage.getItem(draftKey("workspace-a", "second"))).toBeNull();
  });

  it("preserves a newer browser draft of the same original after creating a recovery copy", async () => {
    const key = draftKey("workspace-a", "second");
    localStorage.setItem(
      key, JSON.stringify({ baseRevision: 5, document: documentWith("first version") }),
    );
    boards = boards.filter((board) => board.id !== "second");
    await open("workspace-a", "second");
    const orphan = store.board!;
    const laterDraft = JSON.stringify({
      baseRevision: 5, document: documentWith("new draft from another tab"),
    });
    await act(async () => {
      await store.create("Recovered note", orphan.document);
      localStorage.setItem(key, laterDraft);
      store.finishMissingRecovery(orphan, "copy");
    });
    expect(store.removed).toBe(true);
    expect(localStorage.getItem(key)).toBe(laterDraft);
  });

  it("recognizes a previously conflicting draft when the server catches up", async () => {
    await open("workspace-a", "second");
    await act(async () => store.change(documentWith("local note")));
    const firstEdit = {
      ...boards[1], revision: 6, document: documentWith("other note"),
    };
    await act(async () => store.receive(firstEdit));
    expect(store.conflict).toBe(true);
    const matchingEdit = {
      ...firstEdit, revision: 7, document: documentWith("local note"),
    };
    await act(async () => store.receive(matchingEdit));
    expect(store.conflict).toBe(false);
    expect(store.board?.revision).toBe(7);
    expect(localStorage.getItem(draftKey("workspace-a", "second"))).toBeNull();
  });

  it("preserves the draft when the server copy disappears before reload", async () => {
    await open("workspace-a", "second");
    await act(async () => store.change(documentWith("draft to retain")));
    await act(async () => store.receive({
      ...boards[1], revision: 6, document: documentWith("conflicting note"),
    }));
    expect(store.conflict).toBe(true);
    expect(store.missing).toBe(false);
    boards = boards.filter((board) => board.id !== "second");
    await act(async () => store.reload());
    expect(store.missing).toBe(true);
    expect(store.board?.document.nodes[0].data.text).toBe("draft to retain");
    expect(localStorage.getItem(draftKey("workspace-a", "second"))).toContain(
      "draft to retain",
    );
  });

  it("keeps a browser backup when closing an archived recovery", async () => {
    localStorage.setItem(
      draftKey("workspace-a", "second"),
      JSON.stringify({ baseRevision: 5, document: documentWith("backup note") }),
    );
    boards = boards.filter((board) => board.id !== "second");
    await open("workspace-a", "second");
    await act(async () => store.finishMissingRecovery(store.board!, "archive"));
    expect(store.removed).toBe(true);
    expect(store.board).toBeNull();
    expect(localStorage.getItem(draftKey("workspace-a", "second"))).toContain(
      "backup note",
    );
  });

  it("allows reload of a missing board only when its current draft is backed up", async () => {
    const key = draftKey("workspace-a", "second");
    const warnBeforeReload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    localStorage.setItem(
      key, JSON.stringify({ baseRevision: 5, document: documentWith("current draft") }),
    );
    boards = boards.filter((board) => board.id !== "second");
    await open("workspace-a", "second");
    expect(store.missing).toBe(true);
    expect(warnBeforeReload()).toBe(false);
    localStorage.setItem(
      key, JSON.stringify({ baseRevision: 5, document: documentWith("different draft") }),
    );
    expect(warnBeforeReload()).toBe(true);
    vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("storage unavailable");
    });
    expect(warnBeforeReload()).toBe(true);
  });

  it("resumes a local draft when its original returns at the same revision", async () => {
    const original = boards[1];
    localStorage.setItem(
      draftKey("workspace-a", "second"),
      JSON.stringify({ baseRevision: 5, document: documentWith("resume edit") }),
    );
    boards = boards.filter((board) => board.id !== "second");
    await open("workspace-a", "second");
    expect(store.missing).toBe(true);
    boards.push(original);
    await act(async () => project.rehydrate());
    expect(store.conflict).toBe(false);
    expect(store.board?.name).toBe("Second");
    expect(store.board?.document.nodes[0].data.text).toBe("resume edit");
    await act(async () => store.flush());
    expect(original.document.nodes[0].data.text).toBe("resume edit");
  });

  it("restores the workspace's selected board and stale local draft without overwriting a newer revision", async () => {
    localStorage.setItem("miracle:selected-board:workspace-a", "second");
    localStorage.setItem(
      "miracle:board-draft:workspace-a:second",
      JSON.stringify({
        baseRevision: 4,
        document: documentWith("unsaved local note"),
      }),
    );
    await open();
    expect(host.textContent).toContain("Second: unsaved local note");
    expect(store.conflict).toBe(true);
    await act(async () => store.save());
    expect(changes).toEqual([]);
    expect(boards[1].document.nodes[0].data.text).toBe("server second");
    await act(async () => store.reload());
    expect(host.textContent).toContain("Second: server second");
    expect(store.conflict).toBe(false);
    expect(
      localStorage.getItem("miracle:board-draft:workspace-a:second"),
    ).toBeNull();
  });

  it("restores the original data and SQL of a locally edited or parked legacy sheet", async () => {
    const server = boards[0].document;
    const sourceResultSetId = crypto.randomUUID();
    const source = { connectionId: crypto.randomUUID(), sql: "SELECT price" };
    server.nodes[0].data = {
      kind: "result",
      title: "Orders",
      resultSetId: sourceResultSetId,
      source,
      visualTable: createResultVisualTable({
        id: sourceResultSetId,
        source,
        columns: [{ id: "price", name: "Price", type: "Int32" }],
        rowCount: 1,
        byteCount: 4,
        createdAt: "2026-11-20",
      }),
    };
    const local = structuredClone(server);
    const card = local.nodes[0].data;
    Object.assign(card, { sourceRevision: 2 });
    card.resultSetId = crypto.randomUUID();
    card.source = { ...source, sql: "SELECT cost" };
    card.title = "Local edits";
    card.visualTable!.columns.push({
      id: "double",
      name: "Double",
      type: "number",
      formula: "[Price] * 2",
    });
    const draft = { baseRevision: 3, document: local };
    localStorage.setItem(
      draftKey("workspace-a", "first"),
      JSON.stringify(draft),
    );
    localStorage.setItem(
      agentDraftKey("workspace-a", "first"),
      JSON.stringify([{ ...draft, createdAt: "2026-11-20" }]),
    );
    await open();
    for (const document of [
      store.board!.document,
      store.parkedDrafts[0].document,
    ]) {
      expect(document.nodes[0].data).not.toHaveProperty("sourceRevision");
      expect(document.nodes[0].data).toMatchObject({
        resultSetId: sourceResultSetId,
        source,
        title: card.title,
        visualTable: card.visualTable,
      });
    }
  });

  it("restores executed SQL by snapshot for existing and copied layout-only drafts", async () => {
    const server = boards[0].document;
    const source = { connectionId: crypto.randomUUID(), sql: "SELECT price" };
    const snapshot = crypto.randomUUID();
    server.nodes[0].data = {
      kind: "result",
      title: "Orders",
      resultSetId: snapshot,
      source,
    };
    const local = structuredClone(server);
    Object.assign(local.nodes[0].data, {
      sourceRevision: 2,
      source: { ...source, sql: "SELECT cost" },
      title: "Changed title",
      visibleColumns: ["price"],
    });
    const copy = { ...structuredClone(local.nodes[0]), id: "unsaved-copy" };
    const separate = {
      ...structuredClone(copy),
      id: "another-result",
      data: {
        ...copy.data,
        resultSetId: crypto.randomUUID(),
        source: { ...source, sql: "SELECT other" },
      },
    };
    local.nodes.push(copy, separate);
    localStorage.setItem(
      draftKey("workspace-a", "first"),
      JSON.stringify({ baseRevision: 3, document: local }),
    );
    await open();
    const [restored, duplicate, other] = store.board!.document.nodes;
    for (const node of [restored, duplicate]) {
      expect(node.data).toMatchObject({
        resultSetId: snapshot,
        source,
        title: "Changed title",
        visibleColumns: ["price"],
      });
      expect(node.data).not.toHaveProperty("sourceRevision");
    }
    expect(other.data).toMatchObject({
      resultSetId: separate.data.resultSetId,
      source: separate.data.source,
    });
  });

  it.each([3, 2])(
    "repairs only snapshot widths in local drafts at revision %i",
    async (baseRevision) => {
      const document = documentWith("unsaved note");
      document.nodes.push({
        id: "result",
        type: "artifact",
        position: { x: 37, y: 91 },
        data: {
          kind: "result",
          title: "Orders",
          resultSetId: crypto.randomUUID(),
          source: { connectionId: crypto.randomUUID(), sql: "SELECT 1" },
          table: {
            version: 1,
            sourceSchema: "saved-schema",
            columns: {
              amount: { width: 184.75, format: "currency" },
              status: { width: 810, label: "Статус" },
              day: { width: 79, hidden: true },
            },
          },
        },
      });
      const expected = structuredClone(document);
      const columns = expected.nodes[1].data.table!.columns!;
      columns.amount.width = 185;
      columns.status.width = 800;
      columns.day.width = 80;
      const draft = { baseRevision, document };
      const parked = { ...draft, createdAt: "2026-10-30T00:00:00Z" };
      localStorage.setItem(
        draftKey("workspace-a", "first"),
        JSON.stringify(draft),
      );
      localStorage.setItem(
        agentDraftKey("workspace-a", "first"),
        JSON.stringify([parked]),
      );
      await open();
      expect(store.board?.document).toEqual(expected);
      expect(store.parkedDrafts).toEqual([{ ...parked, document: expected }]);
      const stale = baseRevision !== boards[0].revision;
      expect(store.conflict).toBe(stale);
      await act(async () => store.save());
      if (stale) expect(changes).toEqual([]);
      else {
        expect(boards[0].document).toEqual(expected);
        expect(changes).toHaveLength(1);
      }
    },
  );

  it("keeps drafts and selection separate between workspaces, and saves personal changes with revision protection", async () => {
    localStorage.setItem("miracle:selected-board:workspace-b", "second");
    localStorage.setItem(
      "miracle:board-draft:workspace-b:first",
      JSON.stringify({
        baseRevision: 3,
        document: documentWith("other workspace"),
      }),
    );
    await open();
    expect(host.textContent).toContain("First: server first");
    await act(async () => store.change(documentWith("my edited note")));
    expect(
      JSON.parse(
        localStorage.getItem("miracle:board-draft:workspace-a:first")!,
      ),
    ).toEqual({ baseRevision: 3, document: documentWith("my edited note") });
    await act(async () => store.save());
    expect(boards[0].document.nodes[0].data.text).toBe("my edited note");
    expect(changes).toEqual([
      {
        baseRevision: 3,
        document: documentWith("my edited note"),
        mutationId: expect.any(String),
      },
    ]);
    expect(
      localStorage.getItem("miracle:board-draft:workspace-a:first"),
    ).toBeNull();
    expect(
      localStorage.getItem("miracle:board-draft:workspace-b:first"),
    ).toContain("other workspace");
    await open("workspace-b");
    expect(host.textContent).toContain("Second: server second");
  });

  it("retains the local draft after another tab saves a conflicting version", async () => {
    await open();
    await act(async () => store.change(documentWith("recoverable edit")));
    rejectRevision = true;
    await act(async () => store.save());
    expect(store.conflict).toBe(true);
    expect(host.textContent).toContain("recoverable edit");
    expect(
      localStorage.getItem("miracle:board-draft:workspace-a:first"),
    ).toContain("recoverable edit");
    expect(boards[0].document.nodes[0].data.text).toBe("server first");
  });
  it("accepts a clean agent board update without adding it to personal undo", async () => {
    await open();
    const external = {
      ...boards[0],
      revision: 4,
      document: documentWith("agent note"),
    };
    await act(async () => {
      project.emit({ id: 1, type: "board.updated", data: external });
      project.emit({ id: 1, type: "board.updated", data: external });
    });
    expect(store.board?.document.nodes[0].data.text).toBe("agent note");
    expect(store.canUndo).toBe(false);
    await act(async () => store.undo());
    expect(store.board?.document.nodes[0].data.text).toBe("agent note");
    expect(store.canUndo).toBe(false);
    expect(store.board?.revision).toBe(4);
  });
  it("accepts its normalized save echo before the HTTP response and then applies agent changes", async () => {
    await open();
    emitSavedBoard = true;
    const local = documentWith("my note");
    // UI-created node data uses a different insertion order than the validated server DTO.
    local.nodes[0].data = { kind: "note", title: "Note", text: "my note" };
    await act(async () => store.change(local));
    await act(async () => store.save());
    expect(store.conflict).toBe(false);
    boards[0] = {
      ...boards[0],
      revision: 5,
      document: documentWith("agent note"),
    };
    await act(async () =>
      project.emit({ id: 5, type: "board.updated", data: boards[0] }),
    );
    expect(store.board?.document.nodes[0].data.text).toBe("agent note");
    expect(store.conflict).toBe(false);
    await expect(project.prepare()).resolves.toEqual({ boardId: "first" });
  });
  it("does not resurrect a stale draft after an agent update overtakes a successful save response", async () => {
    await open();
    emitSavedBoard = true;
    afterSaveEcho = () => {
      boards[0] = {
        ...boards[0],
        revision: 5,
        document: documentWith("agent follows save"),
      };
      project.emit({ id: 5, type: "board.updated", data: boards[0] });
    };
    await act(async () => store.change(documentWith("submitted local note")));
    await act(async () => store.save());
    expect(store.board?.document.nodes[0].data.text).toBe("agent follows save");
    expect(
      localStorage.getItem("miracle:board-draft:workspace-a:first"),
    ).toBeNull();
    await act(async () => store.select("first"));
    expect(store.conflict).toBe(false);
    expect(store.board?.document.nodes[0].data.text).toBe("agent follows save");
  });
  it.each(["before", "after"])(
    "accepts an agent revert matching an earlier save %s its overtaken HTTP response",
    async (timing) => {
      await open();
      emitSavedBoard = true;
      const revert = () => {
        boards[0] = {
          ...boards[0],
          revision: 6,
          document: documentWith("submitted local note"),
        };
        project.emit({ id: 6, type: "board.updated", data: boards[0] });
      };
      afterSaveEcho = () => {
        boards[0] = {
          ...boards[0],
          revision: 5,
          document: documentWith("agent follows save"),
        };
        project.emit({ id: 5, type: "board.updated", data: boards[0] });
        if (timing === "before") revert();
      };
      await act(async () => store.change(documentWith("submitted local note")));
      await act(async () => store.save());
      if (timing === "after") await act(async () => revert());
      expect(store.board?.document.nodes[0].data.text).toBe(
        "submitted local note",
      );
      expect(store.conflict).toBe(false);
      expect(
        localStorage.getItem("miracle:board-draft:workspace-a:first"),
      ).toBeNull();
      await act(async () => store.save());
      expect(changes).toHaveLength(1);
    },
  );
  it("ignores viewport-only changes without creating writes, history or conflicts", async () => {
    await open();
    await act(async () =>
      store.change(
        { ...store.board!.document, viewport: { x: 120, y: 80, zoom: 0.7 } },
        false,
      ),
    );
    expect(store.state).toBe("Сохранено");
    expect(store.board?.document.viewport).toBeUndefined();
    expect(store.canUndo).toBe(false);
    expect(
      localStorage.getItem("miracle:board-draft:workspace-a:first"),
    ).toBeNull();
    await act(async () => store.flush());
    expect(changes).toEqual([]);
    expect(store.board?.revision).toBe(3);

    boards[0] = {
      ...boards[0],
      revision: 4,
      document: documentWith("agent block"),
    };
    await act(async () =>
      project.emit({ id: 4, type: "board.updated", data: boards[0] }),
    );
    expect(store.board?.document.nodes[0].data.text).toBe("agent block");
    expect(store.conflict).toBe(false);
    await act(async () => store.flush());
    expect(store.board?.revision).toBe(4);
    expect(changes).toEqual([]);
    await act(async () => store.undo());
    expect(store.board?.document.nodes[0].data.text).toBe("agent block");
  });
  it("migrates an old viewport-only draft without treating its stale revision as a conflict", async () => {
    localStorage.setItem(
      "miracle:board-draft:workspace-a:first",
      JSON.stringify({
        baseRevision: 2,
        document: {
          ...documentWith("server first"),
          viewport: { x: 120, y: 80, zoom: 0.7 },
        },
      }),
    );
    await open();
    expect(store.conflict).toBe(false);
    expect(store.state).toBe("Сохранено");
    expect(store.board?.revision).toBe(3);
    expect(
      localStorage.getItem("miracle:board-draft:workspace-a:first"),
    ).toBeNull();
    expect(
      JSON.parse(
        localStorage.getItem("miracle:board-viewport:workspace-a:first")!,
      ),
    ).toEqual({ x: 120, y: 80, zoom: 0.7 });
    await act(async () => store.flush());
    expect(changes).toEqual([]);
  });
  it("retains a dirty local board on agent events and blocks sending until the conflict is resolved", async () => {
    await open();
    await act(async () => store.change(documentWith("my draft")));
    await act(async () =>
      project.emit({
        id: 1,
        type: "board.updated",
        data: {
          ...boards[0],
          revision: 4,
          document: documentWith("agent note"),
        },
      }),
    );
    expect(store.board?.document.nodes[0].data.text).toBe("my draft");
    expect(store.conflict).toBe(true);
    await expect(project.prepare()).rejects.toThrow("конфликт");
    expect(
      localStorage.getItem("miracle:board-draft:workspace-a:first"),
    ).toContain("my draft");
    expect(changes).toEqual([]);
  });
  it("rehydrates a changed board after reconnect without replacing a concurrent draft", async () => {
    await open();
    await act(async () => store.change(documentWith("offline draft")));
    boards[0] = {
      ...boards[0],
      revision: 4,
      document: documentWith("headless change"),
    };
    await act(async () => project.rehydrate());
    expect(store.conflict).toBe(true);
    expect(store.board?.document.nodes[0].data.text).toBe("offline draft");
  });
  it("flushes pending changes before capturing agent work and retains the original board target", async () => {
    await open();
    await act(async () => store.change(documentWith("flush me")));
    let context: unknown;
    await act(async () => {
      context = await project.prepare();
    });
    expect(context).toEqual({ boardId: "first" });
    expect(boards[0].document.nodes[0].data.text).toBe("flush me");
    expect(changes).toHaveLength(1);
  });
  it("sends the selected revision when deleting and retains a stale board on conflict", async () => {
    await open();
    rejectRevision = true;
    await act(async () => {
      await expect(store.remove()).rejects.toMatchObject({ status: 409 });
    });
    expect(changes).toEqual([
      { baseRevision: 3, mutationId: expect.any(String) },
    ]);
    expect(store.board?.id).toBe("first");
    expect(store.conflict).toBe(true);
    expect(boards).toHaveLength(2);
  });
});
