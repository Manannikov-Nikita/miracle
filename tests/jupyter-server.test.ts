import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  jupyterBaseUrl,
  connectionInput,
  contentsPath,
  sshForwardArgs,
  type JupyterTunnel,
} from "../src/server/jupyter-ssh.js";
import {
  CellExecution,
  executeRemoteCell,
  inspectRemoteCell,
} from "../src/server/jupyter-kernel.js";

it("waits for shell and IOPub after restart, replaying only the readiness probe", async () => {
  vi.useFakeTimers();
  const events = new EventEmitter();
  const sent: { header: { msg_type: string; msg_id: string } }[] = [];
  const channel = {
    addEventListener: events.on.bind(events),
    send: (data: string) => sent.push(JSON.parse(data)),
    close: vi.fn(),
  };
  const receive = (
    channel: string,
    type: string,
    id: string,
    content: object,
  ) =>
    events.emit("message", {
      data: JSON.stringify({
        channel,
        header: { msg_type: type },
        parent_header: { msg_id: id },
        content,
      }),
    });
  try {
    const run = executeRemoteCell(
      { channels: () => channel } as unknown as JupyterTunnel,
      "remote",
      "x += 1",
      "session",
      undefined,
      true,
    );
    events.emit("open");
    expect(sent[0].header.msg_type).toBe("kernel_info_request");
    receive("shell", "kernel_info_reply", sent[0].header.msg_id, {});
    receive("iopub", "status", "another_client", { execution_state: "idle" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent.map((x) => x.header.msg_type)).toEqual([
      "kernel_info_request",
      "kernel_info_request",
    ]);
    receive("iopub", "status", sent[1].header.msg_id, {
      execution_state: "idle",
    });
    const request = sent[2];
    expect(request.header.msg_type).toBe("execute_request");
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toHaveLength(3);
    receive("shell", "execute_reply", request.header.msg_id, {
      status: "ok",
      execution_count: 1,
    });
    receive("iopub", "status", request.header.msg_id, {
      execution_state: "idle",
    });
    expect(await run).toEqual({ status: "ok", executionCount: 1, outputs: [] });
  } finally {
    vi.useRealTimers();
  }
});

describe("remote Jupyter transport", () => {
  it("uses a private socket forwarding to the Hub origin and preserves its prefix", () => {
    const input = connectionInput.parse({
      sshHost: "alice@analytics",
      sshPort: 2222,
      baseUrl: "https://jupyter.example/user/alice/lab",
      token: "TOKEN",
    });
    const url = jupyterBaseUrl(input.baseUrl);
    expect(url.href).toBe("https://jupyter.example/user/alice/");
    const args = sshForwardArgs(input, url, "/tmp/test/tunnel");
    expect(args).toContain("/tmp/test/tunnel:jupyter.example:443");
    expect(args).toContain("StrictHostKeyChecking=yes");
    expect(args).toContain("-N");
    expect(args.slice(-2)).toEqual(["--", "alice@analytics"]);
    expect(args).not.toContain("TOKEN");
  });
  it("never passes an unverified HTTP destination to direct TCP forwarding", () => {
    for (const host of [
      "jupyter.example",
      "10.1.1.1",
      "127.0.0.1.example",
      "[fd00::1]",
    ]) {
      const input = {
        sshHost: "jumphost",
        baseUrl: "http://" + host + ":8888/",
      };
      const url = jupyterBaseUrl(input.baseUrl);
      expect(() => sshForwardArgs(input, url, "/tmp/tunnel")).toThrow();
    }
  });
  it("keeps loopback forwarding numeric on the SSH server", () => {
    for (const [host, target] of [
      ["localhost", "127.0.0.1"],
      ["127.0.0.2", "127.0.0.2"],
      ["[::1]", "[::1]"],
    ]) {
      const input = {
        sshHost: "jumphost",
        baseUrl: "http://" + host + ":8888/",
      };
      expect(
        sshForwardArgs(input, jupyterBaseUrl(input.baseUrl), "/tmp/tunnel"),
      ).toContain("/tmp/tunnel:" + target + ":8888");
    }
  });
  it("treats file names as URL segments and rejects paths outside the Contents API", () => {
    expect(contentsPath("данные/a?b#c.ipynb")).toBe(
      "api/contents/%D0%B4%D0%B0%D0%BD%D0%BD%D1%8B%D0%B5/a%3Fb%23c.ipynb",
    );
    for (const path of ["../kernels", "/etc/passwd", "a/../b", "a\\b"])
      expect(() => contentsPath(path)).toThrow();
    for (const sshHost of ["-v", "a b", "a@b@c", "foo%bar"])
      expect(
        connectionInput.safeParse({ sshHost, baseUrl: "http://localhost:8888" })
          .success,
      ).toBe(false);
    for (const url of [
      "https://example/?token=x",
      "ssh://example",
      "http://u:p@localhost",
    ])
      expect(() => jupyterBaseUrl(url)).toThrow();
  });
  it("encodes names reserved by Jupyter's checkpoint and trust API routes", () => {
    expect(contentsPath("reports/checkpoints")).toBe(
      "api/contents/reports/%63heckpoints",
    );
    expect(contentsPath("reports/checkpoints/latest/trust")).toBe(
      "api/contents/reports/%63heckpoints/latest/%74rust",
    );
    expect(contentsPath("reports/%63heckpoints")).toBe(
      "api/contents/reports/%2563heckpoints",
    );
  });
});
describe("Jupyter execution replies", () => {
  it("keeps rich outputs, handles display updates, and requires both shell reply and IOPub idle", () => {
    const run = new CellExecution("wanted");
    const feed = (
      msg_type: string,
      content: object,
      channel = "iopub",
      id = "wanted",
    ) =>
      run.consume({
        header: { msg_type },
        parent_header: { msg_id: id },
        channel,
        content,
      });
    feed("stream", { name: "stdout", text: "unrelated" }, "iopub", "different");
    expect(run.streamPreview()).toBeUndefined();
    feed("stream", { name: "stdout", text: "initial" });
    feed("stream", { name: "stderr", text: "x".repeat(8000) });
    feed("stream", { name: "stderr", text: "\r50%" });
    expect(run.streamPreview()).toMatchObject({ name: "stderr", text: "x".repeat(4092) + "\r50%" });
    feed("clear_output", { wait: true });
    expect(run.streamPreview()?.text.endsWith("50%")).toBe(true);
    feed("display_data", {
      data: { "text/plain": "1" },
      metadata: {},
      transient: { display_id: "d" },
    });
    expect(run.streamPreview()).toBeUndefined();
    feed("update_display_data", {
      data: { "image/png": "iVBORw==" },
      metadata: {},
      transient: { display_id: "d" },
    });
    expect(run.streamPreview()).toBeUndefined();
    expect(feed("status", { execution_state: "idle" })).toBe(false);
    expect(
      feed("execute_reply", { execution_count: 3, status: "ok" }, "shell"),
    ).toBe(true);
    expect(run.result()).toEqual({
      executionCount: 3,
      status: "ok",
      outputs: [
        {
          output_type: "display_data",
          data: { "image/png": "iVBORw==" },
          metadata: {},
        },
      ],
    });
  });
  it("preserves Python exceptions and refuses aborted requests", () => {
    const run = new CellExecution("msg");
    const msg = (type: string, content: object, channel = "iopub") =>
      run.consume({
        header: { msg_type: type },
        parent_header: { msg_id: "msg" },
        channel,
        content,
      });
    msg("error", {
      ename: "ValueError",
      evalue: "empty",
      traceback: ["trace"],
    });
    expect(run.result().outputs[0]).toMatchObject({
      output_type: "error",
      ename: "ValueError",
    });
    expect(() => msg("execute_reply", { status: "abort" }, "shell")).toThrow();
  });
  it("reports a shell error even when the kernel cleared its visible output", () => {
    const execution = new CellExecution("failed");
    for (const [channel, type, content] of [
      [
        "iopub",
        "error",
        { ename: "ValueError", evalue: "test", traceback: [] },
      ],
      ["iopub", "clear_output", { wait: false }],
      ["shell", "execute_reply", { status: "error", execution_count: 7 }],
      ["iopub", "status", { execution_state: "idle" }],
    ] as const)
      execution.consume({
        channel,
        header: { msg_type: type },
        parent_header: { msg_id: "failed" },
        content,
      });
    expect(execution.result()).toEqual({
      status: "error",
      executionCount: 7,
      outputs: [],
    });
  });
});

describe("remote kernel completion", () => {
  const globals = Array.from({ length: 620 }, (_, index) => "global_" + index);
  it.each([
    { form: "standard", metadata: undefined, extra: {} },
    {
      form: "a long argument list without",
      matches: [...globals.slice(0, 10), "frequency=", ...globals.slice(10), "window="],
      metadata: undefined,
      extra: { matches: ["frequency=", "window=", ...globals.slice(0, 498)] },
    },
    {
      form: "unknown metadata",
      metadata: { _jupyter_types_experimental: true },
      extra: {},
    },
    {
      form: "IPython",
      metadata: {
        _jupyter_types_experimental: [
          null,
          { text: "other", type: "class" },
          { text: "head", type: "function", signature: "(n: 'int'=5)" },
          { text: "head", type: "instance" },
        ],
      },
      extra: {
        items: [{ text: "head", type: "function", signature: "(n: 'int'=5)" }],
      },
    },
  ])("maps Unicode and $form metadata", async ({ metadata, extra, matches = ["head"] }) => {
    const { completeRemoteCell } =
      await import("../src/server/jupyter-kernel.js");
    const { EventEmitter } = await import("node:events");
    const incoming = new EventEmitter();
    let payload: any;
    const channel = {
      addEventListener: incoming.on.bind(incoming),
      send(value: string) {
        payload = JSON.parse(value);
      },
      close() {},
    };
    const source = "# 🐍\nsales.hea";
    const result = completeRemoteCell(
      { channels: () => channel } as any,
      "kid",
      source,
      source.length,
      "session",
      new AbortController().signal,
      Boolean(extra.items),
    );
    incoming.emit("open");
    if (extra.items) {
      expect(payload.header.msg_type).toBe("kernel_info_request");
      const parent_header = { msg_id: payload.header.msg_id };
      for (const [channelName, msg_type, content] of [
        ["shell", "kernel_info_reply", {}],
        ["iopub", "status", { execution_state: "idle" }],
      ])
        incoming.emit("message", {
          data: JSON.stringify({
            channel: channelName,
            header: { msg_type },
            parent_header,
            content,
          }),
        });
    }
    expect(payload.header.msg_type).toBe("complete_request");
    expect(payload.content).toEqual({
      code: source,
      cursor_pos: [...source].length,
    });
    const reply = (type: string, id: string) =>
      incoming.emit("message", {
        data: JSON.stringify({
          channel: "shell",
          parent_header: { msg_id: id },
          header: { msg_type: type },
          content: {
            status: "ok",
            matches,
            metadata,
            cursor_start: [...source].length - 3,
            cursor_end: [...source].length,
          },
        }),
      });
    reply("execute_reply", payload.header.msg_id);
    reply("complete_reply", "other");
    reply("complete_reply", payload.header.msg_id);
    expect(await result).toEqual({
      matches: ["head"],
      cursorStart: source.length - 3,
      cursorEnd: source.length,
      ...extra,
    });
  });
});

describe("kernel inspection", () => {
  it.each([
    { content: { found: true, data: { "text/plain": "\x1b[31mInit signature:\x1b[0m Model(data, *, n=1)\nDocstring: Example", "text/html": "<b>unused</b>" } },
      text: "Init signature: Model(data, *, n=1)\nDocstring: Example" },
    { content: { found: false, data: {} }, text: null },
    { content: { found: true, data: { "text/html": "<b>unused</b>" } }, text: null },
  ])("returns bounded plain text only for a matching inspection reply", async ({content, text}) => {
    const events = new EventEmitter();
    const send = vi.fn<(payload: string) => void>();
    const channel = { addEventListener: events.on.bind(events), send, close: vi.fn() };
    const source = "# 🐍\nModel(";
    const pos = source.indexOf("(");
    const result = inspectRemoteCell({ channels: () => channel } as unknown as JupyterTunnel,
      "python", source, pos, "s1", new AbortController().signal);
    events.emit("open");
    const request = JSON.parse(send.mock.calls[0][0]);
    expect(request.header.msg_type).toBe("inspect_request");
    expect(request.content).toEqual({ code: source, cursor_pos: pos - 1, detail_level: 0 });
    for (const [channelName, msg_type, msg_id] of [
      ["iopub", "inspect_reply", request.header.msg_id],
      ["shell", "complete_reply", request.header.msg_id],
      ["shell", "inspect_reply", "stale"],
      ["shell", "inspect_reply", request.header.msg_id],
    ]) {
      expect(channel.close).not.toHaveBeenCalled();
      events.emit("message", { data: JSON.stringify({
        channel: channelName, header: { msg_type }, parent_header: { msg_id }, content: { status: "ok", ...content },
      }) });
    }
    expect(await result).toEqual({ text });
    expect(send).toHaveBeenCalledTimes(1);
    expect(channel.close).toHaveBeenCalledTimes(1);
  });

  it("rejects a cursor inside a surrogate pair before contacting the kernel", () => {
    const channels = vi.fn();
    expect(() => inspectRemoteCell({ channels } as unknown as JupyterTunnel,
      "python", "🐍", 1, "s1", new AbortController().signal)).toThrow("позиция курсора");
    expect(channels).not.toHaveBeenCalled();
  });
});

it("reports an unopened execution channel promptly before any Python is submitted", async () => {
  vi.useFakeTimers();
  const events = new EventEmitter();
  const channel = { addEventListener: events.on.bind(events), send: vi.fn(), close: vi.fn() };
  try {
    const run = executeRemoteCell({ channels: () => channel } as unknown as JupyterTunnel, "k", "work()", "s");
    const rejected = expect(run).rejects.toThrow("Канал ядра Jupyter не открылся за 15 секунд");
    await vi.advanceTimersByTimeAsync(15_000);
    await rejected;
    expect(channel.send).not.toHaveBeenCalled();
    expect(channel.close).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it("attributes activity to the submitted request and reports uncertain execution after a late WebSocket drop", async () => {
  vi.useFakeTimers();
  const events = new EventEmitter();
  const send = vi.fn();
  const channel = { addEventListener: events.on.bind(events), send, close: vi.fn() };
  const progress = vi.fn();
  try {
    const run = executeRemoteCell({ channels: () => channel } as unknown as JupyterTunnel,
      "k", "work()", "s", undefined, false, undefined, progress);
    events.emit("open");
    const id = JSON.parse(send.mock.calls[0][0]).header.msg_id;
    for (const [msg_id, execution_state] of [[id, "busy"], ["another-run", "idle"]]) {
      events.emit("message", { data: JSON.stringify({ channel: "iopub", header: { msg_type: "status" },
        parent_header: { msg_id }, content: { execution_state } }) });
    }
    await vi.advanceTimersByTimeAsync(65_000);
    expect(progress.mock.calls).toEqual([["busy"]]);
    events.emit("close");
    await expect(run).rejects.toMatchObject({ code: "JUPYTER_KERNEL_DISCONNECTED",
      message: expect.stringContaining("Исход выполнения неизвестен") });
    expect(send).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
