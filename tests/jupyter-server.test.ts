import { describe, expect, it } from "vitest";
import {
  jupyterBaseUrl,
  connectionInput,
  contentsPath,
  sshForwardArgs,
} from "../src/server/jupyter-ssh.js";
import { CellExecution } from "../src/server/jupyter-kernel.js";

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
    feed("stream", { name: "stdout", text: "initial" });
    feed("clear_output", { wait: true });
    feed("display_data", {
      data: { "text/plain": "1" },
      metadata: {},
      transient: { display_id: "d" },
    });
    feed("update_display_data", {
      data: { "image/png": "iVBORw==" },
      metadata: {},
      transient: { display_id: "d" },
    });
    expect(feed("status", { execution_state: "idle" })).toBe(false);
    expect(
      feed("execute_reply", { execution_count: 3, status: "ok" }, "shell"),
    ).toBe(true);
    expect(run.result()).toEqual({
      executionCount: 3,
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
});

describe("remote kernel completion", () => {
  it.each([
    { form: "standard", metadata: undefined, extra: {} },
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
  ])("maps Unicode and $form metadata", async ({ metadata, extra }) => {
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
    );
    incoming.emit("open");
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
            matches: ["head"],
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
