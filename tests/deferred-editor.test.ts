// @vitest-environment jsdom
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { disposeEditorModel, loadedMonaco, loadMonaco, MonacoHost } from "../src/client/components/DeferredEditor";
import { deferredDocument } from "../src/client/components/DeferredContent";

const fixture = vi.hoisted(() => ({
  requested: vi.fn(),
  pending: Promise.withResolvers<void>(),
  dispose: vi.fn(),
}));
vi.mock("../src/client/configured-monaco", async () => {
  fixture.requested();
  await fixture.pending.promise;
  return { monaco: {
    Uri: { parse: (path: string) => path },
    editor: { getModel: () => ({ dispose: fixture.dispose }) },
  } };
});

it("keeps the rest of the workspace mounted while a failed document load is retried", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const load = vi.fn<() => Promise<() => string>>()
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValue(() => "Открытый документ");
  const Document = deferredDocument(load);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(Fragment, null,
      createElement("input", { defaultValue: "до сбоя" }),
      createElement(Document),
    )));
    const neighbor = container.querySelector("input")!;
    neighbor.value = "соседний черновик";
    await act(async () => container.querySelector("button")!.click());
    expect(container.textContent).toBe("Открытый документ");
    expect(container.querySelector("input")).toBe(neighbor);
    expect(neighbor.value).toBe("соседний черновик");
    expect(load).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("loads the editor once on demand and shares it across present and future surfaces", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const host = (key: string) => createElement(MonacoHost, {
    key, fallback: "Загрузка", children: () => key,
  });
  try {
    expect(loadedMonaco()).toBeUndefined();
    disposeEditorModel("file:///closed.sql");
    expect(fixture.requested).not.toHaveBeenCalled();

    await act(async () => root.render(createElement(Fragment, null, host("SQL"), host("Файл"))));
    expect(container.textContent).toBe("ЗагрузкаЗагрузка");
    expect(loadMonaco()).toBe(loadMonaco());
    await act(async () => root.render(host("Файл")));
    await act(async () => {
      fixture.pending.resolve();
      await loadMonaco();
    });
    expect(container.textContent).toBe("Файл");
    await act(async () => root.render(host("Формула")));
    expect(container.textContent).toBe("Формула");
    disposeEditorModel("file:///formula.sql");
    expect(fixture.dispose).toHaveBeenCalledTimes(1);
    expect(fixture.requested).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
