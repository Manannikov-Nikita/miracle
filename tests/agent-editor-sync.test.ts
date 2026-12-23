import { describe, expect, it, vi } from "vitest";
import {
  EditorSync,
  documentToTab,
  acknowledgeEditor,
} from "../src/client/agents/editor-sync";
import type { EditorDocument } from "../src/shared/agents";
const doc = (revision = 1, sql = "select 1"): EditorDocument => ({
  id: "doc",
  name: "query.sql",
  sql,
  connectionId: "connection",
  revision,
  updatedAt: "now",
});
describe("agent work fencing", () => {
  it("dismisses a clean locked editor locally, ignores server updates until an explicit reopen", async () => {
    const saved = { ...doc(), queryId: "q", projectPath: "queries/query.sql" };
    const edited = { ...saved, revision: 2, sql: "select 2" };
    const request = vi.fn().mockResolvedValue([edited]);
    const sync = new EditorSync([saved], request, vi.fn(), () => true);
    const late = Promise.withResolvers<EditorDocument>();
    const opening = sync.acceptCreated(late.promise);
    await expect(sync.remove(saved.id)).resolves.toBe(saved.id);
    expect(request).not.toHaveBeenCalled();
    late.resolve(saved);
    expect(await opening).toBeUndefined();
    sync.receive(edited);
    await sync.refresh();
    expect(sync.tabs).toEqual([]);
    const restored = new EditorSync([edited], request, vi.fn());
    restored.restore(restored.tabs, new Set(sync.dismissedIds));
    await restored.refresh();
    expect(restored.tabs).toEqual([]);
    await restored.acceptCreated(Promise.resolve(edited));
    expect(restored.tabs).toEqual([documentToTab(edited)]);
    expect(restored.dismissedIds).toEqual([]);
  });
  it("keeps local edits even when an older dismissal still exists in the window", () => {
    const saved = doc();
    const draft = { ...documentToTab(saved), sql: "select local" };
    const restored = new EditorSync([saved], vi.fn(), vi.fn());
    restored.restore([draft], new Set([saved.id]));
    expect(restored.tabs).toEqual([draft]);
    expect(restored.dismissedIds).toEqual([]);
    expect(restored.dirty(draft)).toBe(true);
  });
  it("retains a successful run acknowledgement while preserving newer source and name changes", () => {
    const before = documentToTab(doc());
    const latest = {
      ...before,
      sql: "agent SQL",
      name: "agent.sql",
      connectionId: "agent-connection",
    };
    expect(
      acknowledgeEditor(
        latest,
        before,
        { runId: "started", connectionId: "connection" },
        ["runId"],
      ),
    ).toMatchObject({
      runId: "started",
      sql: "agent SQL",
      name: "agent.sql",
      connectionId: "agent-connection",
    });
    const replaced = { ...latest, runId: "new-agent-run" };
    expect(
      acknowledgeEditor(replaced, before, { runId: "started" }, ["runId"]),
    ).toBe(replaced);
  });
  it("does not mix an old saved query revision into a newer query association", () => {
    const before = {
      ...documentToTab(doc()),
      queryId: "old-query",
      revision: 1,
    };
    const latest = { ...before, queryId: "agent-query" };
    expect(
      acknowledgeEditor(latest, before, { queryId: "old-query", revision: 2 }, [
        "queryId",
        "revision",
      ]),
    ).toBe(latest);
  });
  it("preserves a queued draft when a lock arrives during an earlier save", async () => {
    let locked = false;
    let complete!: (value: EditorDocument) => void;
    const request = vi.fn(
      () =>
        new Promise<EditorDocument>((done) => {
          complete = done;
        }),
    );
    const sync = new EditorSync(
      [doc()],
      request as never,
      vi.fn(),
      () => locked,
    );
    sync.local([{ ...sync.tabs[0], sql: "first draft" }]);
    const pending = sync.flush();
    sync.local([{ ...sync.tabs[0], sql: "queued draft" }]);
    locked = true;
    complete(doc(2, "first draft"));
    await expect(pending).rejects.toMatchObject({
      status: 423,
      code: "ENTITY_AGENT_LOCKED",
    });
    expect(request).toHaveBeenCalledOnce();
    expect(sync.tabs[0].sql).toBe("queued draft");
    sync.receive(doc(3, "agent SQL"));
    locked = false;
    expect(sync.tabs[0].sql).toBe("queued draft");
    expect(sync.tabs[0].id).not.toBe("doc");
  });
  it("blocks deletion and retries a preserved draft after release", async () => {
    let locked = true;
    const request = vi.fn().mockResolvedValue(doc(2, "draft"));
    const sync = new EditorSync([doc()], request, vi.fn(), () => locked);
    sync.local([{ ...sync.tabs[0], sql: "draft" }]);
    await expect(sync.remove("doc")).rejects.toMatchObject({ status: 423 });
    await expect(sync.flush()).rejects.toMatchObject({ status: 423 });
    expect(request).not.toHaveBeenCalled();
    locked = false;
    await sync.flush();
    expect(sync.dirty(sync.tabs[0])).toBe(false);
    expect(sync.tabs[0].sql).toBe("draft");
  });
});
describe("revisioned editor synchronization", () => {
  it("ignores duplicate events, accepts clean changes and preserves concurrent drafts", () => {
    const sync = new EditorSync([doc()], vi.fn(), vi.fn());
    sync.receive(doc(2, "select 2"));
    sync.receive(doc(2, "stale duplicate"));
    expect(sync.tabs[0].sql).toBe("select 2");
    sync.local([{ ...sync.tabs[0], sql: "my draft" }]);
    sync.receive(doc(3, "agent change"));
    expect(sync.tabs.map((tab) => tab.sql)).toEqual([
      "my draft",
      "agent change",
    ]);
    expect(sync.tabs[0].id).not.toBe("doc");
  });
  it("preserves edits typed during a save and advances the next base revision", async () => {
    let complete!: (value: EditorDocument) => void;
    const request = vi
      .fn()
      .mockImplementationOnce(() => new Promise((r) => (complete = r)))
      .mockResolvedValueOnce(doc(3, "latest draft"));
    const sync = new EditorSync([doc()], request, vi.fn());
    sync.local([{ ...sync.tabs[0], sql: "first draft" }]);
    const pending = sync.flush();
    sync.local([{ ...sync.tabs[0], sql: "latest draft" }]);
    sync.receive(doc(2, "first draft"));
    complete(doc(2, "first draft"));
    await pending;
    expect(sync.tabs[0].sql).toBe("latest draft");
    expect(JSON.parse(request.mock.calls[1][1].body).baseRevision).toBe(2);
  });
  it("rehydrates reconnect state without deleting a local dirty document", async () => {
    const sync = new EditorSync(
      [doc()],
      vi.fn().mockResolvedValue([]),
      vi.fn(),
    );
    sync.local([{ ...sync.tabs[0], sql: "recover me" }]);
    await sync.refresh();
    expect(sync.tabs[0].sql).toBe("recover me");
    expect(sync.tabs[0].id).not.toBe("doc");
  });
  it("separates query revision from document revision", () => {
    expect(documentToTab({ ...doc(7), queryRevision: 3 })).toMatchObject({
      revision: 3,
      documentRevision: 7,
    });
  });
});

describe("editor recovery and acknowledgement races", () => {
  it("opens a stale offline draft independently and retains the newer original", () => {
    const sync = new EditorSync([doc(5, "new server SQL")], vi.fn(), vi.fn());
    sync.restore([{ ...documentToTab(doc(2, "offline draft")) }]);
    expect(sync.tabs.map((tab) => tab.sql)).toEqual([
      "offline draft",
      "new server SQL",
    ]);
    expect(sync.tabs[0].id).not.toBe("doc");
  });
  it("does not delete a newly streamed document on a stale reconnect list", async () => {
    const sync = new EditorSync(
      [doc()],
      vi.fn().mockResolvedValue([doc()]),
      vi.fn(),
    );
    const refresh = sync.refresh();
    sync.receive({ ...doc(), id: "new" });
    await refresh;
    expect(sync.tabs.map((t) => t.id)).toEqual(["doc", "new"]);
  });
  it("does not regress an accepted newer event when the previous save response arrives late", async () => {
    let complete!: (value: EditorDocument) => void;
    const request = vi.fn(
      () => new Promise<EditorDocument>((resolve) => (complete = resolve)),
    );
    const sync = new EditorSync([doc()], request as never, vi.fn());
    sync.local([{ ...sync.tabs[0], sql: "my change" }]);
    const save = sync.flush();
    sync.receive(doc(2, "my change"));
    sync.receive(doc(3, "newer agent SQL"));
    complete(doc(2, "my change"));
    await save;
    expect(sync.tabs[0]).toMatchObject({
      sql: "newer agent SQL",
      documentRevision: 3,
    });
    expect(request).toHaveBeenCalledOnce();
  });
  it("retries an ambiguous mutation using the same mutation id and explicitly clears stale optional context", async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new Error("connection dropped"))
      .mockResolvedValueOnce(doc(2, "new SQL"));
    const sync = new EditorSync(
      [{ ...doc(), runId: "old-run" }],
      request,
      vi.fn(),
    );
    sync.local([{ ...sync.tabs[0], sql: "new SQL", runId: undefined }]);
    await expect(sync.flush()).rejects.toThrow("connection dropped");
    await sync.flush();
    const first = JSON.parse(request.mock.calls[0][1].body),
      second = JSON.parse(request.mock.calls[1][1].body);
    expect(first.mutationId).toBe(second.mutationId);
    expect(first.runId).toBeNull();
  });
});

it("removes server-cleared optional fields while preserving only local Monaco view state", () => {
  const sync = new EditorSync(
    [
      {
        ...doc(),
        database: "old",
        queryId: "query",
        queryRevision: 3,
        resultSetId: "result",
        runId: "run",
      },
    ],
    vi.fn(),
    vi.fn(),
  );
  sync.local([
    { ...sync.tabs[0], cursor: { lineNumber: 2, column: 4 }, scrollTop: 50 },
  ]);
  sync.receive(doc(2));
  expect(sync.tabs[0]).toMatchObject({
    cursor: { lineNumber: 2, column: 4 },
    scrollTop: 50,
    documentRevision: 2,
  });
  for (const field of [
    "database",
    "queryId",
    "revision",
    "resultSetId",
    "runId",
  ])
    expect(sync.tabs[0][field as keyof (typeof sync.tabs)[0]]).toBeUndefined();
  expect(sync.dirty(sync.tabs[0])).toBe(false);
});

it("marks remote replacements separately from local keystrokes and save acknowledgements", async () => {
  const request = vi.fn().mockResolvedValueOnce(doc(2, "local typing"));
  const sync = new EditorSync([doc()], request, vi.fn());
  const initialStamp = sync.tabs[0].externalSqlRevision;
  sync.local([{ ...sync.tabs[0], sql: "local typing" }]);
  await sync.flush();
  expect(sync.tabs[0].externalSqlRevision).toBe(initialStamp);
  sync.receive(doc(3, "agent SQL"));
  expect(sync.tabs[0].externalSqlRevision).not.toBe(initialStamp);
});

describe("agent edits alongside independent local changes", () => {
  it("applies agent SQL immediately while retaining a local document rename", async () => {
    const request = vi
      .fn()
      .mockResolvedValue({ ...doc(3, "select 42"), name: "My analysis.sql" });
    const sync = new EditorSync([doc()], request, vi.fn());
    sync.local([
      {
        ...sync.tabs[0],
        name: "My analysis.sql",
        cursor: { lineNumber: 1, column: 3 },
      },
    ]);
    sync.receive(doc(2, "select 42"));
    expect(sync.tabs[0]).toMatchObject({
      sql: "select 42",
      name: "My analysis.sql",
      documentRevision: 2,
      cursor: { lineNumber: 1, column: 3 },
    });
    await sync.flush();
    expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({
      baseRevision: 2,
      sql: "select 42",
      name: "My analysis.sql",
    });
  });

  it("does not treat reordered date-range fields as unsaved edits", () => {
    const range = {
      startDate: "2026-10-01",
      endDate: "2026-10-02",
      granularity: "day" as const,
      retries: 0,
    };
    const sync = new EditorSync(
      [{ ...doc(), dateRange: range }],
      vi.fn(),
      vi.fn(),
    );
    sync.local([
      {
        ...sync.tabs[0],
        dateRange: {
          retries: 0,
          granularity: "day",
          endDate: range.endDate,
          startDate: range.startDate,
        },
      },
    ]);
    expect(sync.dirty(sync.tabs[0])).toBe(false);
    sync.receive({ ...doc(2, "agent SQL"), dateRange: range });
    expect(sync.tabs[0].sql).toBe("agent SQL");
  });

  it("keeps the weekly start option in local edits and the saved editor payload", async () => {
    const original = {
      ...doc(),
      dateRange: {
        startDate: "2026-01-05",
        endDate: "2026-01-12",
        granularity: "week" as const,
        retries: 0,
      },
    };
    const changed = {
      startDate: "2026-01-04",
      endDate: "2026-01-11",
      granularity: "week" as const,
      retries: 0,
      weekStartsOn: "sunday" as const,
    };
    const request = vi
      .fn()
      .mockResolvedValue({ ...doc(2), dateRange: changed });
    const sync = new EditorSync([original], request, vi.fn());
    sync.local([{ ...sync.tabs[0], dateRange: changed }]);
    expect(sync.dirty(sync.tabs[0])).toBe(true);
    await sync.flush();
    expect(JSON.parse(request.mock.calls[0][1].body).dateRange).toEqual(
      changed,
    );
    expect(sync.tabs[0].dateRange).toEqual(changed);
    expect(sync.dirty(sync.tabs[0])).toBe(false);
  });

  it("rebases an independent local change when HTTP sees the agent revision before SSE", async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("revision conflict"), {
          status: 409,
          code: "REVISION_CONFLICT",
        }),
      )
      .mockResolvedValueOnce([doc(2, "agent SQL")])
      .mockResolvedValueOnce({
        ...doc(3, "agent SQL"),
        name: "Local name.sql",
      });
    const sync = new EditorSync([doc()], request, vi.fn());
    sync.local([{ ...sync.tabs[0], name: "Local name.sql" }]);
    await sync.flush();
    expect(sync.tabs[0]).toMatchObject({
      sql: "agent SQL",
      name: "Local name.sql",
      documentRevision: 3,
    });
    expect(JSON.parse(request.mock.calls[2][1].body)).toMatchObject({
      baseRevision: 2,
      sql: "agent SQL",
    });
  });
});

it("never silently combines agent SQL with a local change of its source context", () => {
  const sync = new EditorSync([doc()], vi.fn(), vi.fn());
  sync.local([{ ...sync.tabs[0], connectionId: "other-connection" }]);
  sync.receive(doc(2, "SQL for original connection"));
  expect(sync.tabs[0].id).not.toBe("doc");
  expect(sync.tabs[1]).toMatchObject({
    id: "doc",
    sql: "SQL for original connection",
    connectionId: "connection",
  });
  expect(sync.tabs[0]).toMatchObject({
    sql: "select 1",
    connectionId: "other-connection",
  });
});

describe("automatic SQL draft preservation", () => {
  const mismatch = Object.assign(new Error("revision conflict"), {
    status: 409,
    code: "REVISION_CONFLICT",
  });

  it("persists the local SQL under a new ID when a conflicting HTTP save races with SSE", async () => {
    const original = { ...doc(), queryId: "query", queryRevision: 4 };
    const remote = { ...original, sql: "remote SQL", revision: 2 };
    let reject!: (reason: Error) => void;
    const request = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((_, fail) => {
            reject = fail;
          }),
      )
      .mockImplementation((url: string, opts?: RequestInit) => {
        if (!opts) return Promise.resolve([remote]);
        const body = JSON.parse(String(opts.body));
        expect(opts.method).toBe("POST");
        return Promise.resolve({ ...body, revision: 1, updatedAt: "now" });
      });
    const split = vi.fn();
    const sync = new EditorSync([original], request, vi.fn(), undefined, split);
    sync.local([{ ...sync.tabs[0], sql: "first draft" }]);
    const pending = sync.flushEditor("doc");
    sync.local([{ ...sync.tabs[0], sql: "latest draft" }]);
    sync.receive(remote);
    reject(mismatch);
    const copyId = await pending;
    expect(copyId).not.toBe("doc");
    expect(split).toHaveBeenCalledExactlyOnceWith("doc", copyId);
    expect(sync.tabs).toHaveLength(2);
    expect(sync.tabs.find((tab) => tab.id === copyId)).toMatchObject({
      sql: "latest draft",
      documentRevision: 1,
    });
    expect(sync.tabs.find((tab) => tab.id === copyId)?.queryId).toBeUndefined();
    expect(sync.tabs.find((tab) => tab.id === "doc")).toMatchObject({
      sql: "remote SQL",
      queryId: "query",
      documentRevision: 2,
    });
    expect(await sync.flushEditor("doc")).toBe("doc");
    expect(sync.recoveryTabs()).toEqual([]);
  });

  it("flushes the referenced document without being held by another dirty locked tab", async () => {
    const other = { ...doc(), id: "other" };
    const request = vi.fn().mockResolvedValue(doc(2, "to send"));
    const sync = new EditorSync(
      [other, doc()],
      request,
      vi.fn(),
      (tab) => tab.id === "other",
    );
    sync.local(
      sync.tabs.map((tab) => ({
        ...tab,
        sql: tab.id === "other" ? "locked draft" : "to send",
      })),
    );
    expect(await sync.flushEditor("doc")).toBe("doc");
    expect(request).toHaveBeenCalledTimes(1);
    expect(sync.recoveryTabs().map((tab) => tab.id)).toEqual(["other"]);
  });

  it("recovers disjoint offline and server changes without duplicating the editor", () => {
    const offline = new EditorSync([doc()], vi.fn(), vi.fn());
    offline.local([{ ...offline.tabs[0], name: "local name" }]);
    const savedDrafts = JSON.parse(JSON.stringify(offline.recoveryTabs()));
    const online = new EditorSync([doc(2, "new SQL")], vi.fn(), vi.fn());
    online.restore(savedDrafts);
    expect(online.tabs).toHaveLength(1);
    expect(online.tabs[0]).toMatchObject({
      id: "doc",
      name: "local name",
      sql: "new SQL",
      documentRevision: 2,
    });
  });

  it("merges concurrent runs of the same text as run and result pairs without forking the SQL", () => {
    const sync = new EditorSync([doc()], vi.fn(), vi.fn());
    sync.local([{ ...sync.tabs[0], runId: "mine", resultSetId: "my-result" }]);
    sync.receive({ ...doc(2), runId: "theirs", resultSetId: "their-result" });
    expect(sync.tabs).toHaveLength(1);
    expect(sync.tabs[0]).toMatchObject({
      id: "doc",
      runId: "theirs",
      resultSetId: "their-result",
      documentRevision: 2,
    });
  });
});

it("closes the local draft that split during a pending save without deleting the remote editor", async () => {
  const remote = doc(2, "another window");
  let fail!: () => void;
  const request = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = () =>
            reject(
              Object.assign(new Error("changed"), {
                status: 409,
                code: "REVISION_CONFLICT",
              }),
            );
        }),
    )
    .mockImplementation((url: string, options?: RequestInit) => {
      if (!options) return Promise.resolve([remote]);
      if (options.method === "DELETE") return Promise.resolve({});
      const body = JSON.parse(String(options.body));
      return Promise.resolve({ ...body, revision: 1, updatedAt: "now" });
    });
  const sync = new EditorSync([doc()], request, vi.fn());
  sync.local([{ ...sync.tabs[0], sql: "local" }]);
  const saving = sync.flush();
  const closing = sync.remove("doc");
  sync.receive(remote);
  fail();
  await Promise.all([saving, closing]);
  expect(sync.tabs.map((tab) => [tab.id, tab.sql])).toEqual([
    ["doc", "another window"],
  ]);
  expect(
    request.mock.calls.filter(
      ([url, options]) =>
        url === "/api/editor-documents/doc" && options?.method === "DELETE",
    ),
  ).toHaveLength(0);
});

it("retains a confirmed server deletion when the previous reconnect list resolves late", async () => {
  const sync = new EditorSync(
    [doc()],
    vi.fn().mockResolvedValue([doc()]),
    vi.fn(),
  );
  const refresh = sync.refresh();
  sync.deleted("doc");
  await refresh;
  expect(sync.tabs).toEqual([]);
});

it("keeps a document first seen and closed during reconnect out of the older list", async () => {
  const other = { ...doc(), id: "still-open" };
  const sync = new EditorSync(
    [],
    vi.fn().mockResolvedValue([doc(), other]),
    vi.fn(),
  );
  const refresh = sync.refresh();
  sync.receive(doc());
  sync.deleted("doc");
  await refresh;
  expect(sync.tabs.map((tab) => tab.id)).toEqual(["still-open"]);
});

it("skips a late create response if another window closed that editor in flight", async () => {
  const sync = new EditorSync([], vi.fn(), vi.fn());
  const creating = sync.acceptCreated(Promise.resolve(doc()));
  sync.receive(doc());
  sync.deleted("doc");
  expect(await creating).toBeUndefined();
  expect(sync.tabs).toEqual([]);

  const reopened = { ...doc(), id: "new-editor" };
  expect(await sync.acceptCreated(Promise.resolve(reopened))).toEqual(reopened);
  expect(sync.tabs.map((tab) => tab.id)).toEqual([reopened.id]);
});

it("recovers locally edited SQL deleted before the save request without resurrecting the original", async () => {
  const request = vi
    .fn()
    .mockRejectedValueOnce(Object.assign(new Error("missing"), { status: 404 }))
    .mockImplementation((_url: string, options: RequestInit) =>
      Promise.resolve({
        ...JSON.parse(String(options.body)),
        revision: 1,
        updatedAt: "now",
      }),
    );
  const sync = new EditorSync([doc()], request, vi.fn());
  sync.local([{ ...sync.tabs[0], sql: "offline text" }]);
  const saved = await sync.flushEditor("doc");
  expect(saved).not.toBe("doc");
  expect(sync.tabs.map((tab) => [tab.id, tab.sql])).toEqual([
    [saved, "offline text"],
  ]);
  expect(sync.recoveryTabs()).toEqual([]);
});

it("restores a stale legacy recovery with a matching authored document and a new result without a copy", () => {
  const server = { ...doc(3), runId: "new-run", resultSetId: "new-result" };
  const sync = new EditorSync([server], vi.fn(), vi.fn());
  sync.restore([
    {
      ...documentToTab(doc(2)),
      runId: "old-run",
      resultSetId: "old-result",
      cursor: { lineNumber: 1, column: 4 },
    },
  ]);
  expect(sync.tabs).toHaveLength(1);
  expect(sync.tabs[0]).toMatchObject({
    ...documentToTab(server),
    cursor: { lineNumber: 1, column: 4 },
  });
});

it("replays an unacknowledged save before publishing newer typing without duplicating the editor", async () => {
  const remote = doc(2, "first save");
  const calls: { sql: string; mutationId: string; baseRevision: number }[] = [];
  const request = vi.fn(async (_url: string, opts?: RequestInit) => {
    if (!opts) return [remote];
    const payload = JSON.parse(String(opts.body));
    calls.push(payload);
    if (calls.length === 1) throw new Error("reply lost after commit");
    if (
      payload.sql === remote.sql &&
      payload.mutationId === calls[0].mutationId
    )
      return remote;
    if (payload.baseRevision === remote.revision) return doc(3, payload.sql);
    if (opts.method === "POST")
      return { ...payload, revision: 1, updatedAt: "now" };
    throw Object.assign(new Error("changed"), {
      status: 409,
      code: "REVISION_CONFLICT",
    });
  });
  const sync = new EditorSync([doc()], request as never, vi.fn());
  sync.local([{ ...sync.tabs[0], sql: "first save" }]);
  await expect(sync.flush()).rejects.toThrow("reply lost");
  sync.local([{ ...sync.tabs[0], sql: "latest typing" }]);
  expect(await sync.flushEditor("doc")).toBe("doc");
  expect(sync.tabs.map((t) => t.sql)).toEqual(["latest typing"]);
  expect(calls.map((call) => call.sql)).toEqual([
    "first save",
    "first save",
    "latest typing",
  ]);
});

it("treats another window returning to an earlier SQL as an update even while the old HTTP reply is pending", async () => {
  let finish!: (document: EditorDocument) => void;
  const request = vi.fn(
    () =>
      new Promise<EditorDocument>((resolve) => {
        finish = resolve;
      }),
  );
  const sync = new EditorSync([doc()], request as never, vi.fn());
  sync.local([{ ...sync.tabs[0], sql: "my acknowledged text" }]);
  const saving = sync.flushEditor("doc");
  sync.receive(doc(2, "my acknowledged text"));
  sync.receive(doc(3, "subsequent edit"));
  sync.receive(doc(4, "my acknowledged text"));
  expect(sync.tabs[0].sql).toBe("my acknowledged text");
  finish(doc(2, "my acknowledged text"));
  expect(await saving).toBe("doc");
  expect(request).toHaveBeenCalledOnce();
});

describe.each(["PATCH", "POST"] as const)(
  "recovering an outstanding %s",
  (method) => {
    function interruptedSave() {
      const initial = method === "PATCH" ? [doc()] : [];
      const request = vi.fn(
        (_path: string, _options?: RequestInit) => new Promise<never>(() => {}),
      );
      const sync = new EditorSync(initial, request, vi.fn());
      sync.local([
        {
          ...documentToTab(doc()),
          documentRevision: initial[0]?.revision,
          sql: "submitted",
        },
      ]);
      void sync.flush();
      sync.local([{ ...sync.tabs[0], sql: "select 1" }]);
      return {
        recovery: JSON.parse(JSON.stringify(sync.recoveryTabs())),
        sentBody: request.mock.calls[0][1]?.body,
      };
    }

    it("preserves Undo in the same editor if the server committed before reload", async () => {
      const remote = doc(method === "PATCH" ? 2 : 1, "submitted");
      const request = vi.fn().mockResolvedValue(doc(remote.revision + 1));
      const sync = new EditorSync([remote], request, vi.fn());
      sync.restore(interruptedSave().recovery);
      expect(sync.tabs.map((tab) => [tab.id, tab.sql])).toEqual([
        ["doc", "select 1"],
      ]);
      await sync.flushEditor("doc");
      expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({
        sql: "select 1",
        baseRevision: remote.revision,
      });
      expect(sync.recoveryTabs()).toEqual([]);
    });

    it("completes the outstanding write before Undo when reload races its commit", async () => {
      const initial = method === "PATCH" ? [doc()] : [];
      const revision = initial.length + 1;
      const request = vi
        .fn()
        .mockResolvedValueOnce(doc(revision, "submitted"))
        .mockResolvedValueOnce(doc(revision + 1));
      const sync = new EditorSync(initial, request, vi.fn());
      const { recovery, sentBody } = interruptedSave();
      sync.restore(recovery);
      await sync.flushEditor("doc");
      expect(request.mock.calls[0][1].body).toBe(sentBody);
      expect(
        request.mock.calls.map(([, options]) => [
          options.method,
          JSON.parse(options.body).sql,
        ]),
      ).toEqual([
        [method, "submitted"],
        ["PATCH", "select 1"],
      ]);
      expect(sync.recoveryTabs()).toEqual([]);
    });
  },
);

it("preserves Undo when the submitted SQL has since been run or edited in another window", () => {
  const offline = new EditorSync([doc()], () => new Promise(() => {}), vi.fn());
  offline.local([{ ...offline.tabs[0], sql: "submitted" }]);
  void offline.flush();
  offline.local([{ ...offline.tabs[0], sql: "select 1" }]);
  const recovery = JSON.parse(JSON.stringify(offline.recoveryTabs()));
  const rerun = new EditorSync(
    [{ ...doc(3, "submitted"), runId: "other-run" }],
    vi.fn(),
    vi.fn(),
  );
  rerun.restore(recovery);
  expect(rerun.tabs.map((t) => [t.id, t.sql, t.runId])).toEqual([
    ["doc", "select 1", "other-run"],
  ]);

  const edited = new EditorSync([doc(3, "another writer")], vi.fn(), vi.fn());
  edited.restore(recovery);
  expect(edited.tabs.map((t) => t.sql)).toEqual(["select 1", "another writer"]);
});

describe("replaying the same SQL draft recovery", () => {
  const draft = { ...documentToTab(doc()), sql: "select 'черновик'" };
  const remote = doc(2, "server change");

  it.each([
    { source: "updated", documents: [remote] },
    { source: "deleted", documents: [] },
  ])(
    "converges on a single document when two windows restore a $source source before either saves",
    async ({ documents }) => {
      const saved = new Map<string, EditorDocument>();
      const request = vi.fn(async (_url: string, options?: RequestInit) => {
        expect(options?.method).toBe("POST");
        const body = JSON.parse(String(options?.body));
        const result = { ...body, revision: 1, updatedAt: "now" };
        expect(saved.get(body.id) ?? result).toEqual(result);
        saved.set(body.id, result);
        return result;
      });
      const first = new EditorSync(documents, request, vi.fn());
      const second = new EditorSync(documents, request, vi.fn());
      first.restore([draft]);
      second.restore([{ ...draft, cursor: { lineNumber: 1, column: 7 } }]);
      await Promise.all([first.flush(), second.flush()]);
      expect(saved.size).toBe(1);
      expect(second.tabs[0].id).toBe(first.tabs[0].id);
      expect(first.tabs[0].id).toMatch(
        /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
      );
    },
  );

  it("reuses a previously recovered editor after another window edited it", async () => {
    const first = new EditorSync([remote], vi.fn(), vi.fn());
    first.restore([draft]);
    const copy = {
      ...doc(3, "newer edits in the copy"),
      id: first.tabs[0].id,
      name: "renamed copy.sql",
    };
    const request = vi.fn();
    const moved = vi.fn();
    const next = new EditorSync(
      [remote, copy],
      request,
      vi.fn(),
      undefined,
      moved,
    );
    next.restore([documentToTab(copy), { ...draft }]);
    expect(next.tabs.map((tab) => [tab.id, tab.sql])).toEqual([
      [copy.id, copy.sql],
      [remote.id, remote.sql],
    ]);
    expect(moved).toHaveBeenCalledExactlyOnceWith(draft.id, copy.id);
    await next.flush();
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps the window's caret and scroll when reopening the saved copy", () => {
    const first = new EditorSync([], vi.fn(), vi.fn());
    first.restore([draft]);
    const copy = {
      ...doc(1, draft.sql),
      id: first.tabs[0].id,
      name: first.tabs[0].name,
    };
    const view = { cursor: { lineNumber: 1, column: 8 }, scrollTop: 16 };
    const next = new EditorSync([copy], vi.fn(), vi.fn());
    next.restore([documentToTab(copy), { ...draft, ...view }]);
    expect(next.tabs).toHaveLength(1);
    expect(next.tabs[0]).toMatchObject({
      ...view,
      id: copy.id,
      documentRevision: 1,
    });
  });

  it("uses the committed result when two identical SQL drafts saw different runs", async () => {
    let saved: EditorDocument | undefined;
    const request = vi.fn(
      async (_url: string, options?: RequestInit): Promise<unknown> => {
        if (!options) return [saved];
        expect(options.method).toBe("POST");
        const body = JSON.parse(String(options.body));
        if (saved) {
          expect(body.id).toBe(saved.id);
          throw Object.assign(new Error("exists"), { status: 409 });
        }
        saved = { ...body, revision: 1, updatedAt: "now" };
        return saved;
      },
    );
    const first = new EditorSync([], request as never, vi.fn());
    const second = new EditorSync([], request as never, vi.fn());
    first.restore([
      {
        ...draft,
        queryId: "query",
        revision: 4,
        runId: "a",
        resultSetId: "first",
      },
    ]);
    second.restore([
      {
        ...draft,
        queryId: "query",
        revision: 5,
        runId: "b",
        resultSetId: "second",
      },
    ]);
    await first.flush();
    await second.flush();
    expect(second.tabs).toHaveLength(1);
    expect(second.tabs[0]).toMatchObject({
      id: first.tabs[0].id,
      runId: "a",
      resultSetId: "first",
    });
    expect(second.recoveryTabs()).toEqual([]);
  });

  it("keeps unrelated editors with matching name and SQL, and separate draft versions", () => {
    const other = {
      ...doc(1, draft.sql),
      id: "intentionally-created",
      name: draft.name + " (копия)",
    };
    const sync = new EditorSync([other], vi.fn(), vi.fn());
    sync.restore([documentToTab(other), draft]);
    const id = sync.tabs.find((tab) => tab.id !== other.id)!.id;
    for (const change of [
      { id: "another-editor" },
      { name: "another.sql" },
      { queryId: "another-saved-query" },
      { sql: draft.sql + " " },
      { connectionId: "another-connection" },
    ]) {
      const next = new EditorSync([], vi.fn(), vi.fn());
      next.restore([{ ...draft, ...change }]);
      expect(next.tabs[0].id).not.toBe(id);
    }
    expect(sync.tabs).toHaveLength(2);
  });

  it("preserves fresh typing on a new source revision if an earlier recovery of that text has since been edited", () => {
    const first = new EditorSync([remote], vi.fn(), vi.fn());
    first.restore([draft]);
    const oldCopy = {
      ...doc(3, "user edited the old copy"),
      name: "my project.sql",
      id: first.tabs[0].id,
    };
    const currentSource = doc(4, "new source baseline");
    const sync = new EditorSync([currentSource, oldCopy], vi.fn(), vi.fn());
    sync.local([
      { ...documentToTab(currentSource), sql: draft.sql },
      documentToTab(oldCopy),
    ]);
    sync.receive(doc(5, "a further remote edit"));
    expect(sync.tabs.map((tab) => tab.sql)).toEqual([
      draft.sql,
      "a further remote edit",
      oldCopy.sql,
    ]);
  });

  it("adopts a later edit to an already recovered copy if its first load missed the server commit", () => {
    const first = new EditorSync([], vi.fn(), vi.fn());
    first.restore([draft]);
    const incoming = {
      ...doc(2, "new edit"),
      name: first.tabs[0].name,
      id: first.tabs[0].id,
    };
    const reopened = new EditorSync([], vi.fn(), vi.fn());
    reopened.restore(JSON.parse(JSON.stringify(first.recoveryTabs())));
    reopened.receive(incoming);
    expect(reopened.tabs.map((tab) => [tab.id, tab.sql])).toEqual([
      [incoming.id, incoming.sql],
    ]);
  });

  it.each([false, true])(
    "handles a concurrent recovery POST after the saved copy changed (typed again: %s)",
    async (typed) => {
      const request = vi.fn(
        async (_url: string, options?: RequestInit): Promise<unknown> => {
          if (!options) return [edited];
          const body = JSON.parse(String(options.body));
          if (body.id === edited.id) {
            expect(body.sql).toBe(draft.sql);
            throw Object.assign(new Error("exists"), { status: 409 });
          }
          return { ...body, revision: 1, updatedAt: "now" };
        },
      );
      const sync = new EditorSync([], request as never, vi.fn());
      sync.restore([draft]);
      const copy = sync.tabs[0];
      const edited = {
        ...doc(2, "further edit from the first window"),
        name: copy.name,
        id: copy.id,
      };
      if (typed)
        sync.local([{ ...copy, sql: "new typing in the second window" }]);
      const target = await sync.flushEditor(copy.id);
      expect(sync.tabs.find((tab) => tab.id === edited.id)?.sql).toBe(
        edited.sql,
      );
      expect(sync.tabs).toHaveLength(typed ? 2 : 1);
      expect(sync.tabs.find((tab) => tab.id === target)?.sql).toBe(
        typed ? "new typing in the second window" : edited.sql,
      );
      expect(sync.recoveryTabs()).toEqual([]);
    },
  );
});

describe("SQL project file autosave", () => {
  function fileDoc(revision: number, sql: string): EditorDocument {
    return {
      ...doc(revision, sql),
      projectPath: "queries/query.sql",
      queryId: "saved",
      queryRevision: revision + 3,
    };
  }
  it("syncs ordinary drafts without touching dirty file-backed query tabs until their own save", async () => {
    const file = fileDoc(1, "saved file");
    const plain = { ...doc(1, "sql draft"), id: "plain" };
    const request = vi.fn(async (url: string, opts?: RequestInit) => {
      const current = url.endsWith("/plain") ? plain : file;
      return { ...current, revision: 2, sql: JSON.parse(String(opts?.body)).sql };
    });
    const sync = new EditorSync([file, plain], request as never, vi.fn());
    sync.local(sync.tabs.map(tab => ({ ...tab, sql: tab.sql + " changed" })));
    await sync.flushDrafts();
    expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/editor-documents/plain"]);
    expect(sync.recoveryTabs().map(tab => tab.id)).toEqual(["doc"]);
    await sync.flushEditor("doc");
    expect(request.mock.calls.map(([url]) => url)).toEqual(["/api/editor-documents/plain", "/api/editor-documents/doc"]);
  });
  it.each([false, true])(
    "accepts query revisions while typing during save (SSE %s)",
    async (streamed) => {
      let finish!: (value: EditorDocument) => void;
      const request = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<EditorDocument>((res) => {
              finish = res;
            }),
        )
        .mockResolvedValueOnce(fileDoc(3, "new typing"));
      const sync = new EditorSync([fileDoc(1, "")], request, vi.fn());
      sync.local([{ ...sync.tabs[0], sql: "first edit" }]);
      const saving = sync.flushEditor("doc");
      sync.local([{ ...sync.tabs[0], sql: "new typing" }]);
      if (streamed) sync.receive(fileDoc(2, "first edit"));
      finish(fileDoc(2, "first edit"));
      expect(await saving).toBe("doc");
      expect(sync.tabs).toHaveLength(1);
      expect(sync.tabs[0]).toMatchObject({
        sql: "new typing",
        revision: 6,
        projectPath: "queries/query.sql",
      });
      expect(sync.recoveryTabs()).toEqual([]);
      expect(request).toHaveBeenCalledTimes(2);
    },
  );
  it("pauses automatic file writes after a failed manual save while allowing an explicit retry", async () => {
    const file = fileDoc(1, "saved");
    const request = vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValueOnce(fileDoc(2, "draft"));
    const sync = new EditorSync([file], request, vi.fn());
    sync.local([{ ...sync.tabs[0], sql: "draft" }]);
    await expect(sync.flushEditor(file.id)).rejects.toThrow("disk full");
    await sync.autosaveFile(sync.tabs[0]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(sync.fileSaveError(sync.tabs[0])).toBe("disk full");
    await sync.flushEditor(file.id);
    expect(request).toHaveBeenCalledTimes(2);
    expect(sync.dirty(sync.tabs[0])).toBe(false);
  });
  it("recovers a legacy managed-query draft with its authoritative file binding", async () => {
    const file = fileDoc(1, "saved");
    const request = vi.fn();
    const sync = new EditorSync([file], request, vi.fn());
    const { projectPath: _, ...legacy } = documentToTab(file);
    sync.restore([{ ...legacy, sql: "recover this" }]);
    expect(sync.tabs[0]).toMatchObject({ projectPath: file.projectPath, sql: "recover this" });
    await sync.flushDrafts();
    expect(request).not.toHaveBeenCalled();
  });
  it("writes the last keystrokes to the file before closing the editor", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(fileDoc(2, "last edit"))
      .mockResolvedValueOnce({ ok: true });
    const sync = new EditorSync([fileDoc(1, "")], request, vi.fn());
    sync.local([{ ...sync.tabs[0], sql: "last edit" }]);
    await sync.remove("doc");
    expect(request.mock.calls.map(([, opts]) => opts.method)).toEqual([
      "PATCH",
      "DELETE",
    ]);
    expect(JSON.parse(request.mock.calls[0][1].body).sql).toBe("last edit");
    expect(JSON.parse(request.mock.calls[1][1].body).baseRevision).toBe(2);
    expect(sync.tabs).toEqual([]);
  });
  it("preserves typing that arrives while the file editor close is in flight", async () => {
    let finish!: () => void;
    let started!: () => void;
    const deleting = new Promise<void>((done) => {
      started = done;
    });
    const request = vi.fn().mockImplementationOnce(() => {
      started();
      return new Promise<void>((done) => {
        finish = done;
      });
    });
    const sync = new EditorSync([fileDoc(1, "saved")], request, vi.fn());
    const closing = sync.remove("doc");
    await deleting;
    sync.local([{ ...sync.tabs[0], sql: "typed while closing" }]);
    finish();
    await closing;
    expect(sync.tabs).toHaveLength(1);
    expect(sync.tabs[0].id).not.toBe("doc");
    expect(sync.recoveryTabs()[0]).toMatchObject({
      sql: "typed while closing",
      createQueryFile: true,
    });
  });
  it("keeps the editor and draft available if saving to the file fails on close", async () => {
    const request = vi.fn().mockRejectedValue(new Error("disk full"));
    const sync = new EditorSync([fileDoc(1, "")], request, vi.fn());
    sync.local([{ ...sync.tabs[0], sql: "recover me" }]);
    await expect(sync.remove("doc")).rejects.toThrow("disk full");
    expect(sync.recoveryTabs()[0].sql).toBe("recover me");
    expect(request).toHaveBeenCalledOnce();
  });
  it("materializes an independent file for a concurrent edit and adopts its allocated path", async () => {
    const request = vi.fn(async (_url: string, opts?: RequestInit) => {
      const body = JSON.parse(String(opts?.body));
      return {
        ...fileDoc(1, body.sql),
        id: body.id,
        name: "query (копия).sql",
        queryId: "copy",
        projectPath: "queries/query (копия).sql",
      };
    });
    const sync = new EditorSync([fileDoc(1, "")], request as never, vi.fn());
    sync.local([{ ...sync.tabs[0], sql: "my edit" }]);
    sync.receive(fileDoc(2, "another edit"));
    await sync.flush();
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toBe("/api/editor-documents/query");
    expect(sync.tabs.map((tab) => [tab.projectPath, tab.sql])).toEqual([
      ["queries/query (копия).sql", "my edit"],
      ["queries/query.sql", "another edit"],
    ]);
    expect(sync.recoveryTabs()).toEqual([]);
  });
});
