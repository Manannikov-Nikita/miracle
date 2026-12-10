// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
describe("client instance-bound local session", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());
  it("preserves complete server diagnostics without replaying a connection failure", async () => {
    const details =
      "ClickHouse HTTP 401: AUTHENTICATION_FAILED\n" +
      "diagnostic\n".repeat(300);
    const fetch = vi.fn().mockResolvedValue(
      response(
        {
          error: "Сервер отклонил вход.",
          code: "CONNECTION_AUTH",
          details,
        },
        400,
      ),
    );
    vi.stubGlobal("fetch", fetch);
    const { api } = await import("../src/client/api");
    await expect(
      api("/api/connections/test", { method: "POST", body: "{}" }),
    ).rejects.toMatchObject({
      message: "Сервер отклонил вход.",
      code: "CONNECTION_AUTH",
      details,
      status: 400,
    });
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("reads a successful snapshot cursor without changing the JSON payload", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("[]", {
      headers: { "X-Miracle-Event-Cursor": "72" },
    }));
    vi.stubGlobal("fetch", fetch);
    const { api } = await import("../src/client/api");
    const onEventCursor = vi.fn();
    expect(await api("/api/chats", { onEventCursor })).toEqual([]);
    expect(onEventCursor).toHaveBeenCalledWith(72);
    expect(fetch.mock.calls[0][1]).not.toHaveProperty("onEventCursor");
  });
  it("binds JSON requests and fetch-SSE to the opened workspace and server instance", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        response({
          workspaceId: "workspace",
          workspaceBinding: "db-a",
          instanceId: "instance",
          csrfToken: "csrf",
        }),
      )
      .mockResolvedValueOnce(response([]))
      .mockResolvedValueOnce(
        new Response(": alive\n\n", {
          headers: { "Content-Type": "text/event-stream" },
        }),
      );
    vi.stubGlobal("fetch", fetch);
    const { openLocalSession, api, openEventStream } =
      await import("../src/client/api");
    await openLocalSession();
    await api("/api/chats", { method: "POST", body: "{}" });
    await openEventStream(19, new AbortController().signal);
    for (const call of fetch.mock.calls.slice(1)) {
      const headers = call[1].headers as Headers;
      expect(headers.get("X-Miracle-Workspace")).toBe("workspace");
      expect(headers.get("X-Miracle-Workspace-Binding")).toBe("db-a");
      expect(headers.get("X-Miracle-Instance")).toBe("instance");
    }
    expect(
      (fetch.mock.calls[1][1].headers as Headers).get("X-CSRF-Token"),
    ).toBe("csrf");
    expect(fetch.mock.calls[2][0]).toBe("/api/events?after=19");
  });
  it("refuses to replay into a new server instance after a session refresh", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        response({
          workspaceId: "workspace",
          instanceId: "first",
          csrfToken: "csrf",
        }),
      )
      .mockResolvedValueOnce(response({ error: "Stale" }, 401))
      .mockResolvedValueOnce(
        response({
          workspaceId: "workspace",
          instanceId: "second",
          csrfToken: "csrf2",
        }),
      );
    vi.stubGlobal("fetch", fetch);
    const { openLocalSession, api } = await import("../src/client/api");
    await openLocalSession();
    await expect(api("/api/editor-documents")).rejects.toMatchObject({
      code: "INSTANCE_CHANGED",
    });
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it("retries a read after verifying that the restarted instance serves the same workspace", async () => {
    const fetch = vi.fn(async (path: string, options: RequestInit) => {
      if (path === "/api/session")
        return response({
          workspaceId: "ws",
          workspaceBinding: "db-a",
          instanceId: instance,
          csrfToken: `csrf-${instance}`,
          eventCursor: 72,
        });
      const headers = new Headers(options.headers);
      expect(headers.get("X-Miracle-Workspace")).toBe("ws");
      return headers.get("X-Miracle-Instance") === instance
        ? response([{ id: "current" }])
        : response({ code: "INSTANCE_CHANGED" }, 409);
    });
    vi.stubGlobal("fetch", fetch);
    const { api, openLocalSession } = await import("../src/client/api");
    let instance = "first";
    await openLocalSession();
    instance = "second";
    await expect(api("/api/queries")).resolves.toEqual([{ id: "current" }]);
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      "/api/session", "/api/queries", "/api/session", "/api/queries",
    ]);
  });
  it("does not acknowledge or replay outstanding writes when the same workspace restarts", async () => {
    let completeOldWrite!: (reply: Response) => void;
    const oldWrite = new Promise<Response>((resolve) => { completeOldWrite = resolve; });
    let instance = "first";
    const writes: [string | null, string | null][] = [];
    const fetch = vi.fn(async (path: string, options: RequestInit) => {
      if (path === "/api/session")
        return response({
          workspaceId: "ws", workspaceBinding: "db-a", instanceId: instance,
          csrfToken: `csrf-${instance}`, eventCursor: 72,
        });
      const headers = new Headers(options.headers);
      const requestedInstance = headers.get("X-Miracle-Instance");
      if (options.method === "POST") {
        writes.push([requestedInstance, headers.get("X-CSRF-Token")]);
        if (instance === "first") return oldWrite;
      }
      return requestedInstance === instance
        ? response({ id: "current" })
        : response({ code: "LOCAL_SESSION_EXPIRED" }, 401);
    });
    vi.stubGlobal("fetch", fetch);
    const { api, openLocalSession } = await import("../src/client/api");
    await openLocalSession();
    const save = () => api("/api/queries", { method: "POST", body: "{}" });
    const inFlight = save().catch((error: unknown) => error);
    const restarted = { code: "INSTANCE_RESTARTED", status: 503 };
    instance = "second";
    await expect(save()).rejects.toMatchObject(restarted);
    completeOldWrite(response({ id: "old" }));
    expect(await inFlight).toMatchObject(restarted);
    await expect(save()).resolves.toEqual({ id: "current" });
    expect(writes).toEqual([
      ["first", "csrf-first"], ["first", "csrf-first"], ["second", "csrf-second"],
    ]);
  });
  it("keeps a copied workspace with the same workspace UUID isolated", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(response({
        workspaceId: "ws", workspaceBinding: "db-a", instanceId: "first",
        csrfToken: "csrf-first", eventCursor: 72,
      }))
      .mockResolvedValueOnce(response({ code: "INSTANCE_CHANGED" }, 409))
      .mockResolvedValueOnce(response({
        workspaceId: "ws", workspaceBinding: "db-copy", instanceId: "second",
        csrfToken: "csrf-second", eventCursor: 83,
      }));
    vi.stubGlobal("fetch", fetch);
    const { api, openLocalSession } = await import("../src/client/api");
    await openLocalSession();
    await expect(api("/api/queries")).rejects.toMatchObject({ code: "WORKSPACE_CHANGED" });
    await expect(api("/api/queries")).rejects.toMatchObject({ code: "WORKSPACE_CHANGED" });
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      "/api/session", "/api/queries", "/api/session",
    ]);
  });
  it("replays unseen project events after an SSE request discovers a restart", async () => {
    const session = {
      workspaceId: "ws", workspaceBinding: "db-a", instanceId: "first",
      csrfToken: "csrf-first", eventCursor: 30,
    };
    const fetch = vi.fn()
      .mockResolvedValueOnce(response(session))
      .mockResolvedValueOnce(response({ code: "LOCAL_SESSION_EXPIRED" }, 401))
      .mockResolvedValueOnce(response({ ...session, instanceId: "second", eventCursor: 50 }))
      .mockResolvedValueOnce(new Response("data: {\"id\":42}\n\n"));
    vi.stubGlobal("fetch", fetch);
    const { openLocalSession, openEventStream } = await import("../src/client/api");
    await openLocalSession();
    const stream = await openEventStream(36, new AbortController().signal);
    expect(await stream.text()).toContain('"id":42');
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      "/api/session", "/api/events?after=36", "/api/session", "/api/events?after=36",
    ]);
    expect(new Headers(fetch.mock.calls[3][1].headers).get("X-Miracle-Instance")).toBe("second");
  });
  it("locks the old document when the reauthenticated SSE request sees a new instance", async () => {
    const session = { workspaceId: "ws", instanceId: "a", csrfToken: "csrf" };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response(session))
      .mockResolvedValueOnce(response({}, 401))
      .mockResolvedValueOnce(response(session))
      .mockResolvedValueOnce(response({ code: "INSTANCE_CHANGED" }, 409))
      .mockResolvedValueOnce(response({ ...session, instanceId: "b" }));
    vi.stubGlobal("fetch", fetch);
    const { api, openLocalSession, openEventStream } =
      await import("../src/client/api");
    await openLocalSession();
    const stream = () => openEventStream(0, new AbortController().signal);
    await expect(stream()).rejects.toMatchObject({ code: "INSTANCE_CHANGED" });
    await expect(
      api("/api/chats", { method: "POST", body: "{}" }),
    ).rejects.toMatchObject({ code: "INSTANCE_CHANGED" });
    await expect(openLocalSession()).rejects.toMatchObject({
      code: "INSTANCE_CHANGED",
    });
    await expect(stream()).rejects.toMatchObject({ code: "INSTANCE_CHANGED" });
    expect(fetch).toHaveBeenCalledTimes(5);
  });
});
