// @vitest-environment jsdom
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeleteButton, DeleteShelf, useTimedDelete } from "../src/client/components/DeleteUndo";
import { DELETE_DELAY, pendingDeletes } from "../src/client/components/deferred-delete";
import { expireDeletes, startDeleteClock } from "./delete-clock";

const commit = vi.fn();
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function Editor({ scope, visible, revision }: { scope: string; visible: boolean; revision: number }) {
  const deletion = useTimedDelete<string>(scope, id => commit(id, revision));
  const pending = deletion.find("A");
  if (!visible) return null;
  return pending
    ? createElement(DeleteButton, { task: pending })
    : createElement("button", { onClick: () => deletion.start("A", "Слайд A", "A") }, "Удалить");
}

async function render(visible: boolean, scope = "one", revision = 1) {
  await act(async () => root.render(createElement(Fragment, null,
    createElement(Editor, { scope, visible, revision }), createElement(DeleteShelf),
  )));
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {}
    observe() { this.callback([{ isIntersecting: true, intersectionRatio: 1 }]); }
    disconnect() {}
  });
  commit.mockClear();
  startDeleteClock();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await render(true);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("continues the same progress on the shelf and allows cancellation there", async () => {
  await act(async () => host.querySelector("button")!.click());
  expect(host.querySelector("button")!.textContent).toContain("Отменить");
  expect(document.querySelector(".delete-shelf")).toBeNull();
  await act(async () => { vi.advanceTimersByTime(1800); });
  await render(false);
  const fallback = document.querySelector<HTMLButtonElement>(".delete-shelf button")!;
  expect(fallback.getAttribute("aria-label")).toContain("Слайд A");
  const fill = fallback.querySelector<HTMLElement>(".delete-undo-fill")!;
  expect(fill.style.animationDuration).toBe(DELETE_DELAY + "ms");
  expect(fill.style.animationDelay).toBe("-1800ms");
  await act(async () => fallback.click());
  expect(document.querySelector(".delete-shelf")).toBeNull();
  await expireDeletes();
  expect(commit).not.toHaveBeenCalled();
});

it("applies the captured target to the latest revision, but never to the next document", async () => {
  await act(async () => host.querySelector("button")!.click());
  await render(false, "one", 2);
  await expireDeletes();
  expect(commit).toHaveBeenCalledExactlyOnceWith("A", 2);
  await render(true);
  await act(async () => host.querySelector("button")!.click());
  await render(true, "two");
  expect(pendingDeletes()).toHaveLength(0);
  await expireDeletes();
  expect(commit).toHaveBeenCalledTimes(1);
});
