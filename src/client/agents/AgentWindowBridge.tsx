import { useLayoutEffect, useRef } from "react";
import type {
  AgentFocusTarget,
  AgentPanel,
  AgentWindow,
} from "../../shared/agent-windows";
import { focusTargetError } from "../../shared/agent-windows";
import type { AgentObjectLink } from "../../shared/agent-object-link";
import { api } from "../api";
import { useProjectSync } from "./ProjectSync";
import { inspectBoardView } from "./inspect-board-view";
import "./agent-window-focus.css";

// Per page, including duplicated browser tabs. A chat never moves another page's focus.
export const agentBrowserViewId = crypto.randomUUID();

export type WindowRevealTarget = AgentFocusTarget & { line?: number };
type WindowSurface = {
  list(): AgentWindow[];
  panel?(panel: AgentPanel, signal: AbortSignal): Promise<void>;
  open(target: AgentObjectLink, signal: AbortSignal): Promise<void>;
  jupyterConnection?: { id: string; profileScope?: string } | null;
  reveal(
    window: AgentWindow,
    target: WindowRevealTarget,
    signal: AbortSignal,
    fromLink?: boolean,
  ): Promise<Element>;
};
let surface: WindowSurface | undefined;
let current: AbortController | undefined;

function findObjectWindow(windows: AgentWindow[], target: AgentObjectLink) {
  return windows.find((item) => {
    if (item.deleted) return false;
    switch (target.kind) {
      case "file":
        return (
          (item.kind === "sql" ||
            item.kind === "markdown" ||
            item.kind === "file") &&
          item.path === target.path
        );
      case "query":
        return item.kind === "sql" && item.queryId === target.id;
      case "board":
      case "presentation":
        return item.kind === target.kind && item.documentId === target.id;
      case "notebook":
      case "remote-file":
        return (
          item.kind === target.kind &&
          item.path === target.path &&
          item.connectionId === target.connectionId
        );
    }
  });
}

export function openAgentObjectLink(target: AgentObjectLink): Promise<void> {
  return focus(target);
}

export function requestAgentFocus(
  target: AgentFocusTarget | null,
  whilePending?: AbortSignal,
) {
  return focus(target, whilePending);
}

function hasBlockingDialog() {
  return Array.from(
    document.querySelectorAll(
      'dialog[open], [role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])',
    ),
  ).some((dialog) => !dialog.closest("[hidden],[inert]"));
}

async function focus(
  destination: AgentFocusTarget | AgentObjectLink | null,
  whilePending?: AbortSignal,
) {
  whilePending?.throwIfAborted();
  current?.abort();
  current = undefined;
  if (!destination) return;
  if (hasBlockingDialog())
    throw new Error("Закройте диалог в рабочей области и повторите показ.");
  if (!surface) throw new Error("Рабочая область ещё не открыта.");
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
  let target: WindowRevealTarget;
  try {
    const fromLink = "kind" in destination;
    let item: AgentWindow | undefined;
    if (fromLink) {
      let link = destination;
      if (link.kind === "notebook" || link.kind === "remote-file") {
        const connection = surface.jupyterConnection;
        if (
          !connection ||
          (connection.id !== link.connectionId &&
            !(
              link.profileScope && connection.profileScope === link.profileScope
            ))
        )
          throw new Error(
            "Подключите в Miracle сервер Jupyter, которому принадлежит ссылка.",
          );
        link = { ...link, connectionId: connection.id };
      }
      item = findObjectWindow(surface.list(), link);
      if (!item) {
        await surface.open(link, controller.signal);
        controller.signal.throwIfAborted();
        item = findObjectWindow(surface.list(), link);
      }
      if (!item) throw new Error("Не удалось открыть документ по ссылке.");
      target = { windowId: item.windowId };
      if ("slideId" in link) target.slideId = link.slideId;
      if ("nodeId" in link) target.nodeId = link.nodeId;
      if ("edgeId" in link) target.edgeId = link.edgeId;
      if ("cellId" in link) target.cellId = link.cellId;
      if ("line" in link) target.line = link.line;
    } else {
      target = destination;
      const windows = surface.list();
      const error = focusTargetError(windows, target);
      if (error) throw new Error(error);
      item = windows.find((entry) => entry.windowId === target.windowId)!;
    }
    element = await surface.reveal(item, target, controller.signal, fromLink);
  } catch (error) {
    controller.abort();
    throw error;
  } finally {
    clearTimeout(timeout);
    whilePending?.removeEventListener("abort", cancel);
  }
  controller.signal.throwIfAborted();
  element.setAttribute("data-agent-highlight", "");
  const dismiss = (event: Event) => {
    // Tab can leave the target without activating or editing it.
    if (
      event instanceof KeyboardEvent &&
      ["Tab", "Shift", "Control", "Alt", "Meta"].includes(event.key)
    )
      return;
    controller.abort();
  };
  for (const type of ["pointerdown", "click", "keydown", "wheel", "input"])
    element.addEventListener(type, dismiss, {
      capture: true,
      signal: controller.signal,
    });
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
      open: (...args) => latest.current.open(...args),
      get jupyterConnection() {
        return latest.current.jupyterConnection;
      },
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
          | { kind: "panel"; target: AgentPanel; remainingMs: number }
          | {
              kind: "inspect";
              id: string;
              nodeIds: string[];
              remainingMs: number;
            }
          | { kind: "open"; target: AgentObjectLink; remainingMs: number }
          | { kind: "focus"; target: AgentFocusTarget; remainingMs: number }
        >(url, { signal: controller.signal });
        controller.signal.throwIfAborted();
        let reply;
        try {
          if (action.kind === "list")
            reply = { windows: latest.current.list() };
          else if (action.kind === "inspect")
            reply = {
              nodes: inspectBoardView(
                action.id,
                action.nodeIds,
                latest.current.list(),
              ),
            };
          else {
            const remaining = action.remainingMs - (performance.now() - start);
            if (remaining <= 0) return;
            const deadline = AbortSignal.timeout(Math.ceil(remaining));
            const signal = AbortSignal.any([controller.signal, deadline]);
            if (action.kind === "panel") {
              if (!latest.current.panel) throw new Error("Панель недоступна.");
              if (hasBlockingDialog())
                throw new Error(
                  "Закройте текущий диалог перед открытием панели.",
                );
              await latest.current.panel(action.target, signal);
            } else await focus(action.target, signal);
            signal.throwIfAborted();
            reply = { focused: true };
          }
        } catch (error) {
          reply = {
            error:
              error instanceof Error ? error.message : "Объект недоступен.",
          };
        }
        if (controller.signal.aborted) return;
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
