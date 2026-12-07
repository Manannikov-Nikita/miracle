// @vitest-environment jsdom
import { act, createElement, Fragment, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "../src/client/api";
import { useJupyterFileTabs } from "../src/client/jupyter/JupyterFileTabs";
import { useJupyterNotebook } from "../src/client/jupyter/useJupyterNotebook";

vi.mock("../src/client/api", () => ({ api: vi.fn() }));
vi.mock("../src/client/file-highlighting", () => ({
  ensureFileLanguage: async () => {},
}));
vi.mock("@monaco-editor/react", () => ({
  default: ({
    defaultValue,
    onChange,
    options,
  }: {
    defaultValue: string;
    onChange: (value: string) => void;
    options: { readOnly: boolean; ariaLabel: string };
  }) =>
    createElement("textarea", {
      defaultValue,
      readOnly: options.readOnly,
      "aria-label": options.ariaLabel,
      onInput: (event: FormEvent<HTMLTextAreaElement>) =>
        onChange(event.currentTarget.value),
    }),
}));

const path = "notes/README";
const connectionId = "test-jupyter";

function Workspace() {
  const jupyter = useJupyterNotebook("test-workspace");
  const remote = useJupyterFileTabs("test-workspace", jupyter.connection?.id);
  return createElement(
    Fragment,
    null,
    createElement(
      "button",
      {
        onClick: () =>
          void jupyter.connect({
            sshHost: "test",
            baseUrl: "http://localhost:8888",
          }),
      },
      "Connect",
    ),
    createElement(
      "button",
      {
        onClick: () => remote.open({ connectionId, path }, 0),
      },
      "Open",
    ),
    createElement(
      "button",
      {
        onClick: () => void remote.disconnect(jupyter.disconnect),
      },
      "Disconnect",
    ),
    ...remote.tabs.map((tab) => remote.render(tab.id)),
  );
}

it.each(["saved", "conflict"] as const)(
  "waits for a Jupyter file save before disconnecting when the save is %s",
  async (outcome) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const pending = Promise.withResolvers<{ lastModified: string }>();
    let disconnected = false;
    vi.mocked(api).mockImplementation(async (url, options) => {
      if (url === "/api/jupyter/connections")
        return { id: connectionId, kernels: [] };
      if (options?.method === "DELETE") {
        disconnected = true;
        return { ok: true };
      }
      if (options?.method === "PUT") return pending.promise;
      if (url.includes("/files?"))
        return {
          kind: "text",
          path,
          name: "README",
          size: 3,
          lastModified: "t1",
          content: "old",
          writable: true,
        };
      throw new Error("Unexpected request " + url);
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const button = (text: string) =>
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent === text,
      )!;
    try {
      await act(async () => root.render(createElement(Workspace)));
      await act(async () => button("Connect").click());
      await act(async () => button("Open").click());
      const input = container.querySelector("textarea")!;
      await act(async () => {
        input.value = "unsaved draft";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>('[aria-label^="Сохранить файл"]')!
          .click(),
      );
      await act(async () => button("Disconnect").click());
      expect(disconnected).toBe(false);
      expect(confirm).not.toHaveBeenCalled();
      expect(input.readOnly).toBe(true);

      await act(async () => {
        if (outcome === "saved") pending.resolve({ lastModified: "t2" });
        else pending.reject(new Error("Файл изменён на сервере."));
      });
      if (outcome === "saved") {
        expect(disconnected).toBe(true);
        expect(confirm).not.toHaveBeenCalled();
      } else {
        expect(disconnected).toBe(false);
        expect(confirm).toHaveBeenCalledWith(expect.stringContaining(path));
        expect(input.readOnly).toBe(false);
        expect(input.value).toBe("unsaved draft");
        expect(container.querySelector('[role="alert"]')?.textContent).toBe(
          "Файл изменён на сервере.",
        );
        confirm.mockReturnValueOnce(true);
        await act(async () => button("Disconnect").click());
        expect(disconnected).toBe(true);
        expect(input.readOnly).toBe(true);
        expect(input.value).toBe("unsaved draft");
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
      confirm.mockRestore();
      vi.unstubAllGlobals();
      vi.mocked(api).mockReset();
    }
  },
);
