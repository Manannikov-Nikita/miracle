// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Terminal as XTerm } from "@xterm/xterm";
import { saveAnimations } from "../src/client/appearance";

// Keep xterm's real input processing. A jsdom terminal has no physical screen.
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("sends the entire command typed across ticket creation and WebSocket startup, once and in order", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const { Terminal } = await import("@xterm/xterm");
  const { default: ProjectTerminal } =
    await import("../src/client/terminal/ProjectTerminal");
  let terminal!: XTerm;
  vi.spyOn(Terminal.prototype, "open").mockImplementation(function (
    this: XTerm,
  ) {
    terminal = this;
  });
  const ticket = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", () => ticket.promise);
  let connection!: ConnectingSocket;
  const frames: string[] = [];
  class ConnectingSocket {
    static OPEN = 1;
    readyState = 0;
    bufferedAmount = 0;
    onopen?: () => void;
    constructor() {
      connection = this;
    }
    send(data: string | Uint8Array) {
      if (typeof data !== "string") frames.push(new TextDecoder().decode(data));
    }
    close() {}
  }
  vi.stubGlobal("WebSocket", ConnectingSocket);
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () =>
      root.render(createElement(ProjectTerminal, { active: true })),
    );
    await act(async () => terminal.input("echo ", true));
    const original = terminal;
    await act(async () => { saveAnimations(false); });
    expect(terminal.options.cursorBlink).toBe(false);
    await act(async () => { saveAnimations(true); });
    expect(terminal.options.cursorBlink).toBe(true);
    expect(terminal).toBe(original);
    await act(async () =>
      ticket.resolve(Response.json({ token: "one-use-ticket" })),
    );
    await act(async () => terminal.input("verified-", true));
    expect(frames).toEqual([]);
    await act(async () => {
      connection.readyState = ConnectingSocket.OPEN;
      connection.onopen!();
    });
    await act(async () => terminal.input("022\r", true));
    expect(frames.join("")).toBe("echo verified-022\r");
  } finally {
    await act(async () => root.unmount());
  }
});
