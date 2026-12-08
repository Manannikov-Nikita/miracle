import { useLayoutEffect, useRef } from "react";
import type { AgentFocusTarget, AgentWindow } from "../../shared/agent-windows";
import { focusTargetError } from "../../shared/agent-windows";
import { api } from "../api";
import { useProjectSync } from "./ProjectSync";
import "./agent-window-focus.css";

// Per page, including duplicated browser tabs. A chat never moves another page's focus.
export const agentBrowserViewId = crypto.randomUUID();

type WindowSurface = {
  list(): AgentWindow[];
  reveal(
    window: AgentWindow,
    target: AgentFocusTarget,
    signal: AbortSignal,
  ): Promise<Element>;
};
let surface: WindowSurface | undefined;
let current: AbortController | undefined;

export async function requestAgentFocus(
  target: AgentFocusTarget | null,
  whilePending?: AbortSignal,
) {
  whilePending?.throwIfAborted();
  current?.abort();
  current = undefined;
  if (!target) return;
  if (
    Array.from(document.querySelectorAll(
      'dialog[open], [role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])',
    )).some((dialog) => !dialog.closest("[hidden],[inert]"))
  )
    throw new Error("Закройте диалог в рабочей области и повторите показ.");
  if (!surface) throw new Error("Рабочая область ещё не открыта.");
  const windows = surface.list();
  const error = focusTargetError(windows, target);
  if (error) throw new Error(error);
  const item = windows.find((entry) => entry.windowId === target.windowId)!;
  const controller = new AbortController();
  current = controller;
  const cancel = () => controller.abort(whilePending?.reason);
  whilePending?.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(
    () =>
      controller.abort(
        new Error("Время ожидания объекта истекло. Повторите показ."),
      ),
    8000,
  );
  let element: Element;
  try {
    element = await surface.reveal(item, target, controller.signal);
  } catch (error) {
    controller.abort();
    throw error;
  } finally {
    clearTimeout(timeout);
    whilePending?.removeEventListener("abort", cancel);
  }
  controller.signal.throwIfAborted();
  element.setAttribute("data-agent-highlight", "");
  // SQL editors reuse the same section when switching between documents.
  const owner = element.closest("[data-agent-window]");
  const observer = new MutationObserver(() => {
    if (owner?.getAttribute("data-agent-window") !== target.windowId)
      controller.abort();
  });
  if (owner)
    observer.observe(owner, {
      attributes: true,
      attributeFilter: ["data-agent-window"],
    });
  controller.signal.addEventListener(
    "abort",
    () => {
      observer.disconnect();
      element.removeAttribute("data-agent-highlight");
    },
    { once: true },
  );
}

export function visibleAgentTarget(
  windowId: string,
  child: string,
  signal: AbortSignal,
): Promise<Element> {
  const selector = '[data-agent-window="' + CSS.escape(windowId) + '"]' + child;
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const done = (element?: Element) => {
      observer.disconnect();
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (element) resolve(element);
      else
        reject(
          signal.reason ?? new Error("Объект больше не виден в этой вкладке."),
        );
    };
    const check = () => {
      const match = Array.from(document.querySelectorAll(selector)).find(
        (el) =>
          !el.closest("[hidden],[inert]") && el.getClientRects().length > 0,
      );
      if (match) done(match);
    };
    const abort = () => done();
    const observer = new MutationObserver(check);
    const timer = setTimeout(() => done(), 4500);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "hidden",
        "inert",
        "data-agent-window",
        "data-selected",
        "aria-current",
        "class",
      ],
    });
    signal.addEventListener("abort", abort, { once: true });
    check();
  });
}

export function AgentWindowBridge(props: WindowSurface) {
  const sync = useProjectSync();
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  useLayoutEffect(() => {
    surface = {
      list: () => latest.current.list(),
      reveal: (...args) => latest.current.reveal(...args),
    };
    const unregister = sync?.register("browser-windows", {
      context: () => ({ browserViewId: agentBrowserViewId }),
      flush: async () => {},
    });
    const pending = new Map<
      string,
      { controller: AbortController; turnId?: string }
    >();
    const unsubscribe = sync?.subscribe((event) => {
      if (event.type === "turn.updated") {
        const { id, status } = event.data as { id: string; status: string };
        if (status !== "running" && status !== "waiting")
          for (const request of pending.values())
            if (request.turnId === id) request.controller.abort();
        return;
      }
      if (
        event.type !== "agent.window.request" ||
        event.entityId !== agentBrowserViewId
      )
        return;
      const { requestId, turnId } = event.data as {
        requestId: string;
        turnId?: string;
      };
      if (pending.has(requestId)) return;
      const controller = new AbortController();
      pending.set(requestId, { controller, turnId });
      const url =
        "/api/agent-windows/" +
        agentBrowserViewId +
        "/requests/" +
        encodeURIComponent(requestId);
      void (async () => {
        // Reconnecting may replay an event whose turn or deadline already passed.
        const start = performance.now();
        const action = await api<
          | { kind: "list" }
          | { kind: "focus"; target: AgentFocusTarget; remainingMs: number }
        >(url, { signal: controller.signal });
        controller.signal.throwIfAborted();
        let reply;
        try {
          if (action.kind === "list")
            reply = { windows: latest.current.list() };
          else {
            const remaining = action.remainingMs - (performance.now() - start);
            if (remaining <= 0) return;
            const deadline = AbortSignal.timeout(Math.ceil(remaining));
            await requestAgentFocus(
              action.target,
              AbortSignal.any([controller.signal, deadline]),
            );
            reply = { focused: true };
          }
        } catch (error) {
          reply = {
            error:
              error instanceof Error ? error.message : "Объект недоступен.",
          };
        }
        await api(url, {
          method: "POST",
          body: JSON.stringify(reply),
          signal: controller.signal,
        });
      })()
        .catch(() => {})
        .finally(() => pending.delete(requestId));
    });
    return () => {
      for (const { controller } of pending.values()) controller.abort();
      pending.clear();
      unregister?.();
      unsubscribe?.();
      surface = undefined;
      void requestAgentFocus(null);
    };
  }, [sync]);
  return null;
}
