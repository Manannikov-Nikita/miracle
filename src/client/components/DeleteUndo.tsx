import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ArrowCounterClockwise } from "@phosphor-icons/react";
import {
  cancelDeletes, deferDelete, DELETE_DELAY, pendingDeletes, showInline, subscribeDeletes,
  type PendingDelete,
} from "./deferred-delete";
import "./delete-undo.css";

export type { PendingDelete };

// Capture the target once but check permissions and act on the latest document.
// A closed document or a new connection must never inherit someone else's timer.
export function useTimedDelete<T>(
  scope: string | undefined,
  commit: (target: T, includeRelated: boolean) => void,
) {
  const owner = useMemo(() => Symbol(scope), [scope]);
  const latest = useRef(commit);
  useLayoutEffect(() => { latest.current = commit; });
  useLayoutEffect(() => () => cancelDeletes(owner), [owner]);
  // Keep the other open canvases, chats and file trees out of this update.
  const snapshot = useMemo(() => {
    let cached: readonly PendingDelete[] = [];
    return () => {
      const current = pendingDeletes().filter(item => item.owner === owner);
      if (current.length !== cached.length || current.some((item, index) => cached[index] !== item))
        cached = current;
      return cached;
    };
  }, [owner]);
  const items = useSyncExternalStore(subscribeDeletes, snapshot, snapshot);
  const start = useMemo(() => (id: string, label: string, target: T, option?: string) =>
    deferDelete(owner, id, label, related => latest.current(target, related), option),
  [owner]);
  const find = useMemo(() => (id: string): PendingDelete | undefined =>
    items.find(item => item.id === id), [items]);
  return { start, find };
}

export function DeleteUndo({ task, floating }: {
  task: PendingDelete;
  floating?: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const { cancel, due } = task;
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // Keep progress continuous when a popup closes or the original row scrolls away.
    const fill = element.querySelector<HTMLElement>(".delete-undo-fill")!;
    fill.style.animationDuration = DELETE_DELAY + "ms";
    fill.style.animationDelay = Math.min(0, due - Date.now() - DELETE_DELAY) + "ms";
    if (floating || typeof IntersectionObserver === "undefined") return;
    let active = true;
    if (element.getClientRects().length) showInline(task, true);
    const observer = new IntersectionObserver(([entry]) => {
      if (active) showInline(task, entry.isIntersecting && entry.intersectionRatio >= 0.8);
    }, { threshold: 0.8 });
    observer.observe(element);
    return () => {
      active = false;
      observer.disconnect();
      showInline(task, false);
    };
  }, [cancel, due, floating]);
  return (
    <span ref={ref} className="delete-undo" title={"Отменить удаление · " + task.label} aria-live="polite">
      <span className="delete-undo-fill" aria-hidden="true" />
      <ArrowCounterClockwise size={15} aria-hidden="true" />
      Отменить
    </span>
  );
}

export function DeleteButton({ task }: { task: PendingDelete }) {
  return (
    <button type="button" className="button delete-button" onClick={task.cancel}
      aria-label={"Отменить удаление · " + task.label} title={"Отменить удаление · " + task.label}>
      <DeleteUndo task={task} />
    </button>
  );
}

export function DeleteShelf() {
  const items = useSyncExternalStore(subscribeDeletes, pendingDeletes, pendingDeletes);
  const visible = items.filter(item => !item.inline || item.option);
  if (!visible.length) return null;
  return createPortal(
    <div className="delete-shelf" role="region" aria-label="Ожидают удаления" aria-live="polite">
      {visible.map(task => (
        <div key={task.serial} className="delete-shelf-row">
          <div>
            <span title={task.label}>{task.label}</span>
            {task.option && (
              <label>
                <input type="checkbox" checked={task.option.checked} onChange={task.option.toggle} />
                {task.option.label}
              </label>
            )}
          </div>
          {!task.inline && <button type="button" className="button" onClick={task.cancel}
            aria-label={"Отменить удаление · " + task.label}>
            <DeleteUndo task={task} floating />
          </button>}
        </div>
      ))}
    </div>,
    document.body,
  );
}
