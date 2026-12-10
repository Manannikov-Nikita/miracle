// @vitest-environment jsdom
import { act, createElement, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  ProjectSyncProvider,
  useProjectSync,
} from "../src/client/agents/ProjectSync";
import { api, openEventStream } from "../src/client/api";

vi.mock("../src/client/api", () => ({
  api: vi.fn(async () => ({ revision: 0, locks: [] })),
  localInstanceRestarted: "miracle:instance-restarted",
  openEventStream: vi.fn(),
}));

it("skips editor history on first open and resumes at the last live update on reconnect", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  vi.mocked(openEventStream).mockImplementation(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            stream = controller;
          },
        }),
      ),
  );
  const seen: number[] = [];
  function EditorListener() {
    const sync = useProjectSync();
    useEffect(() => sync?.subscribe((event) => seen.push(event.id)), [sync]);
    return null;
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        createElement(ProjectSyncProvider, {
          workspaceId: "test",
          initialEventCursor: 10,
          children: createElement(EditorListener),
        }),
      ),
    );
    expect(vi.mocked(openEventStream).mock.calls[0][0]).toBe(10);
    expect(vi.mocked(api).mock.calls.filter(([url]) => url === "/api/agent-work")).toHaveLength(1);
    const frames = [8, 11]
      .map(
        (id) =>
          "data: " + JSON.stringify({ id, type: "editor.updated" }) + "\n\n",
      )
      .join("");
    await act(async () => stream.enqueue(new TextEncoder().encode(frames)));
    expect(seen).toEqual([11]);
    await act(async () => stream.close());
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(
      vi.mocked(openEventStream).mock.calls.map(([after]) => after),
    ).toEqual([10, 11]);
    expect(vi.mocked(api).mock.calls.filter(([url]) => url === "/api/agent-work")).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    stream.close();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
