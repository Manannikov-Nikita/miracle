import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { moveWorkspaceMount } from "../src/client/components/workspace-mount";
import {
  customChartShell,
  readChartMessage,
  mountCustomChartFrame,
  type FrameIdentity,
} from "../src/client/board/custom-chart-runtime";

const spec = {
  version: 1 as const,
  description: "Chart",
  html: "<output></output>",
  css: "",
  javascript:
    "api.root.querySelector('output').textContent = api.rows[0][0]; return () => { window.cleaned = true; };",
};
const identity = { instanceId: "frame-1", generation: "run-1" };

describe("custom chart sandbox protocol", () => {
  it("rejects other frames, stale generations, unknown fields and oversized errors", () => {
    const source = {} as Window;
    const envelope = {
      channel: "miracle-custom-chart",
      ...identity,
      type: "rendered",
    };
    const read = (data: unknown, sender: unknown = source) =>
      readChartMessage(
        { data, source: sender } as MessageEvent,
        source,
        identity,
      );
    expect(read(envelope)?.type).toBe("rendered");
    expect(read(envelope, {})).toBeNull();
    expect(read({ ...envelope, generation: "old" })).toBeNull();
    expect(read({ ...envelope, html: "<img>" })).toBeNull();
    expect(read({ ...envelope, type: "request" })).toBeNull();
    const scroll = { ...envelope, type: "scroll", scrollX: false, scrollY: true };
    expect(read(scroll)).toEqual(scroll);
    expect(read({ ...scroll, scrollX: "true" })).toBeNull();
    expect(read({ ...scroll, scrollY: undefined })).toBeNull();
    expect(read({ ...envelope, scrollX: true, scrollY: false })).toBeNull();
    expect(read({ ...scroll, message: "extra" })).toBeNull();
    expect(
      read({
        ...envelope,
        type: "error",
        stage: "runtime",
        message: "x".repeat(4001),
      }),
    ).toBeNull();
  });

  it("reports only changed document scroll flags and ignores clipped overflow", async () => {
    const reports: unknown[] = [];
    const parent = { postMessage: (message: unknown) => reports.push(message) };
    const dom = new JSDOM(customChartShell(), {
      runScripts: "dangerously",
      beforeParse(window) {
        Object.defineProperty(window, "parent", { value: parent });
      },
    });
    const { document, MessageEvent } = dom.window;
    const send = (type: string, extra = {}) => dom.window.dispatchEvent(
      new MessageEvent("message", {
        data: { channel: "miracle-custom-chart", ...identity, type, ...extra },
        source: parent as any,
      }),
    );
    const viewport = { clientWidth: 300, clientHeight: 200, scrollWidth: 320, scrollHeight: 201 };
    Object.defineProperty(document, "scrollingElement", { value: viewport });
    send("connect");
    send("render", {
      spec: { ...spec, css: "html{overflow-x:auto;overflow-y:auto}", javascript: "" },
      data: { columns: [], rows: [] }, width: 300, height: 200, theme: "dark",
    });
    const envelope = { channel: "miracle-custom-chart", ...identity, type: "scroll" };
    expect(reports.at(-1)).toEqual({ ...envelope, scrollX: true, scrollY: false });
    viewport.scrollHeight = 250;
    document.documentElement.style.overflowX = "hidden";
    await vi.waitFor(() =>
      expect(reports.at(-1)).toEqual({ ...envelope, scrollX: false, scrollY: true }));
    document.body.style.color = "blue";
    await new Promise<void>(resolve => dom.window.setTimeout(resolve, 250));
    expect(reports).toHaveLength(4); // ready, rendered, two changes
    send("dispose");
    dom.window.close();
  });

  it("boots trusted code before receiving source and keeps closing-script cell strings inert", () => {
    const reports: unknown[] = [];
    const parent = { postMessage: (message: unknown) => reports.push(message) };
    const dom = new JSDOM(customChartShell(), {
      runScripts: "dangerously",
      beforeParse(window) {
        Object.defineProperty(window, "parent", { value: parent });
      },
    });
    const send = (data: unknown) =>
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", { data, source: parent as any }),
      );
    expect(dom.window.document.querySelector("output")).toBeNull();
    send({ channel: "miracle-custom-chart", type: "connect", ...identity });
    expect(reports).toContainEqual({
      channel: "miracle-custom-chart",
      type: "ready",
      ...identity,
    });
    const cell =
      "</script><script>window.injected=true</script>9007199254740993";
    send({
      channel: "miracle-custom-chart",
      type: "render",
      ...identity,
      spec,
      data: {
        columns: [{ id: "v", name: "Value", type: "String" }],
        rows: [[cell]],
      },
      width: 300,
      height: 200,
      theme: "dark",
    });
    expect(dom.window.document.querySelector("output")?.textContent).toBe(cell);
    expect(dom.window.document.documentElement.style.colorScheme).toBe("dark");
    expect((dom.window as any).injected).toBeUndefined();
    expect(reports).toContainEqual({
      channel: "miracle-custom-chart",
      type: "rendered",
      ...identity,
    });
    send({ channel: "miracle-custom-chart", type: "dispose", ...identity });
    expect((dom.window as any).cleaned).toBe(true);
    dom.window.close();
  });

  it("reports syntax errors and rejects asynchronous initialization", () => {
    for (const javascript of ["const = ;", "return Promise.resolve();"]) {
      const reports: any[] = [];
      const parent = {
        postMessage: (message: unknown) => reports.push(message),
      };
      const dom = new JSDOM(customChartShell(), {
        runScripts: "dangerously",
        beforeParse(window) {
          Object.defineProperty(window, "parent", { value: parent });
        },
      });
      const send = (data: unknown) =>
        dom.window.dispatchEvent(
          new dom.window.MessageEvent("message", {
            data,
            source: parent as any,
          }),
        );
      send({ channel: "miracle-custom-chart", type: "connect", ...identity });
      send({
        channel: "miracle-custom-chart",
        type: "render",
        ...identity,
        spec: { ...spec, javascript },
        data: { columns: [], rows: [] },
        width: 300,
        height: 200,
        theme: "dark",
      });
      expect(reports.at(-1)).toMatchObject({ type: "error", stage: "init" });
      expect(reports.some((r) => r.type === "rendered")).toBe(false);
      dom.window.close();
    }
  });

  it("exposes formatted table labels and colors separately from exact raw values", () => {
    const parent = { postMessage() {} };
    const dom = new JSDOM(customChartShell(), {
      runScripts: "dangerously",
      beforeParse(window) {
        Object.defineProperty(window, "parent", { value: parent });
      },
    });
    const send = (data: unknown) =>
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", { data, source: parent as any }),
      );
    send({ channel: "miracle-custom-chart", type: "connect", ...identity });
    send({
      channel: "miracle-custom-chart",
      type: "render",
      ...identity,
      spec: {
        ...spec,
        javascript:
          "api.root.textContent = JSON.stringify([api.rows, api.displayRows, api.cellColors]);",
      },
      data: {
        columns: [],
        rows: [["9007199254740993"]],
        displayRows: [["9M"]],
        cellColors: [["red"]],
      },
      width: 300,
      height: 200,
      theme: "dark",
    });
    expect(dom.window.document.getElementById("chart-root")?.textContent).toBe(
      '[[["9007199254740993"]],[["9M"]],[["red"]]]',
    );
    dom.window.close();
  });

  it("restarts a detached chart on a split change without accepting stale replies or navigation", () => {
    const dom = new JSDOM('<div id="cell"><div id="mount"><div id="host"></div></div></div>');
    const { document, Event, MessageEvent } = dom.window;
    const mount = document.getElementById("mount")!;
    const host = document.getElementById("host")!;
    const onStatus = vi.fn();
    const onScrollability = vi.fn();
    const dispose = mountCustomChartFrame({
      host, spec, onStatus, onScrollability,
      data: { columns: [], rows: [] },
      width: 300, height: 200, theme: "dark",
    });
    const connect = (frame: HTMLIFrameElement) => {
      const post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
      frame.dispatchEvent(new Event("load"));
      return post.mock.calls[0][0] as FrameIdentity;
    };
    const first = host.querySelector("iframe")!;
    const previous = connect(first);
    document.getElementById("cell")!.remove();
    moveWorkspaceMount(mount, document.body);
    const second = host.querySelector("iframe")!;
    expect(second).not.toBe(first);
    expect(second.getAttribute("sandbox")).toBe("allow-scripts");
    const current = connect(second);
    expect(current.generation).not.toBe(previous.generation);
    const reply = (identity: FrameIdentity, type: string) => dom.window.dispatchEvent(
      new MessageEvent("message", { source: second.contentWindow, data: { ...identity, type } }),
    );
    reply(current, "ready");
    const scroll = { ...current, scrollX: true, scrollY: false };
    reply(scroll, "scroll");
    expect(onScrollability).not.toHaveBeenCalled();
    reply(previous, "rendered");
    expect(onStatus).toHaveBeenLastCalledWith({ status: "rendering" });
    reply(current, "rendered");
    reply({ ...scroll, generation: previous.generation }, "scroll");
    reply(scroll, "scroll");
    expect(onScrollability).toHaveBeenCalledExactlyOnceWith(true, false);
    expect(onStatus).toHaveBeenLastCalledWith({ status: "rendered" });
    moveWorkspaceMount(mount, document.body);
    expect(host.querySelector("iframe")).toBe(second);
    second.dispatchEvent(new Event("load"));
    expect(onStatus).toHaveBeenLastCalledWith(expect.objectContaining({ stage: "navigation" }));
    expect(host.querySelector("iframe")).toBeNull();
    dispose();
    dom.window.close();
  });

  it("replaces a navigating frame with an error and ignores later status messages", () => {
    const dom = new JSDOM('<div id="host"></div>');
    const host = dom.window.document.getElementById("host")!;
    const statuses: any[] = [];
    const dispose = mountCustomChartFrame({
      host,
      spec,
      data: {
        columns: [],
        rows: [],
        displayRows: [["9M"]],
        cellColors: [["red"]],
      },
      width: 300,
      height: 200,
      theme: "dark",
      onStatus: (s) => statuses.push(s),
    });
    const frame = host.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    const post = vi
      .spyOn(frame.contentWindow!, "postMessage")
      .mockImplementation(() => {});
    frame.dispatchEvent(new dom.window.Event("load"));
    const connect = post.mock.calls[0][0] as any;
    const message = (type: string) =>
      dom.window.dispatchEvent(
        new dom.window.MessageEvent("message", {
          source: frame.contentWindow,
          data: { ...connect, type },
        }),
      );
    message("ready");
    expect((post.mock.calls.at(-1)![0] as any).data).toEqual({
      columns: [],
      rows: [],
      displayRows: [["9M"]],
      cellColors: [["red"]],
    });
    message("rendered");
    expect(statuses.at(-1).status).toBe("rendered");
    frame.dispatchEvent(new dom.window.Event("load"));
    expect(statuses.at(-1)).toMatchObject({
      status: "error",
      stage: "navigation",
    });
    expect(host.querySelector("iframe")).toBeNull();
    message("rendered");
    expect(statuses.at(-1).status).toBe("error");
    dispose();
    dom.window.close();
  });
});

it("calls cleanup before acknowledging disposal, and ignores later messages", () => {
  const reports: any[] = [];
  const parent = { postMessage: (message: unknown) => reports.push(message) };
  const dom = new JSDOM(customChartShell(), {
    runScripts: "dangerously",
    beforeParse(window) {
      Object.defineProperty(window, "parent", { value: parent });
    },
  });
  const send = (data: unknown) =>
    dom.window.dispatchEvent(
      new dom.window.MessageEvent("message", { data, source: parent as any }),
    );
  send({ channel: "miracle-custom-chart", type: "connect", ...identity });
  send({
    channel: "miracle-custom-chart",
    type: "render",
    ...identity,
    spec,
    data: { columns: [], rows: [["value"]] },
    width: 100,
    height: 100,
    theme: "dark",
  });
  send({ channel: "miracle-custom-chart", type: "dispose", ...identity });
  expect((dom.window as any).cleaned).toBe(true);
  expect(reports.at(-1).type).toBe("disposed");
  const count = reports.length;
  send({ channel: "miracle-custom-chart", type: "render", ...identity });
  expect(reports).toHaveLength(count);
  dom.window.close();
});

it("never grants an external script source through a nonce, hash or URL policy exception", () => {
  // Policy invariant: jsdom does not enforce CSP. The production browser smoke
  // additionally attempts an external script with the old reusable nonce.
  const dom = new JSDOM(customChartShell());
  const policy = dom.window.document.querySelector<HTMLMetaElement>(
    'meta[http-equiv="Content-Security-Policy"]',
  )!.content;
  const directives = new Map(
    policy.split(";").map((directive) => {
      const [name, ...sources] = directive.trim().split(/\s+/);
      return [name, sources];
    }),
  );
  const scriptElements =
    directives.get("script-src-elem") ??
    directives.get("script-src") ??
    directives.get("default-src")!;
  expect(scriptElements.length).toBeGreaterThan(0);
  for (const source of scriptElements)
    expect(["'none'", "'unsafe-inline'", "'unsafe-eval'"]).toContain(source);
  expect(directives.get("script-src-attr")).toEqual(["'none'"]);
  dom.window.close();
});
