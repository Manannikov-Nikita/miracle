import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { jsonValuesEqual } from "../../shared/json-values";

// The same picker can open many times. Only its synchronous color writes
// participate in the group, never other edits while its portal is open.
export const ColorEditContext = createContext<RefObject<object | null> | null>(null);

type Step<T> = { before: T; after: T };
const HISTORY_LIMIT = 60;

// Keep the original stacks only for the lifetime of the picker. Returning to
// the starting value also restores redo and the oldest entry at the undo limit.
export function useHistoryRecorder<T>(
  history: RefObject<Step<T>[]>,
  future: RefObject<Step<T>[]>,
  same: (left: T, right: T) => boolean,
  limit = HISTORY_LIMIT,
) {
  const scope = useContext(ColorEditContext);
  const pending = useRef(new WeakMap<object, {
    step: Step<T>;
    history: Step<T>[];
    future: Step<T>[];
  }>());
  return useCallback((before: T, after: T) => {
    const key = scope?.current;
    const previous = key && pending.current.get(key);
    if (
      key && previous && history.current.at(-1) === previous.step &&
      same(previous.step.after, before)
    ) {
      previous.step.after = after;
      if (same(previous.step.before, after)) {
        history.current = previous.history;
        future.current = previous.future;
        pending.current.delete(key);
      }
      return previous.step;
    }
    const step = { before, after };
    if (key) {
      pending.current.set(key, { step, history: history.current, future: future.current });
      history.current = history.current.slice();
    }
    history.current.push(step);
    if (history.current.length > limit) history.current.shift();
    future.current = [];
    return step;
  }, [scope, history, future, same, limit]);
}

// Settings and unsubmitted form fields have no board document to travel through.
export function useLocalColorHistory<T>(
  open: boolean,
  restore: (value: T, expected: T) => boolean,
) {
  const history = useRef<Step<T>[]>([]);
  const future = useRef<Step<T>[]>([]);
  const scope = useContext(ColorEditContext);
  const recordEdit = useHistoryRecorder(history, future, jsonValuesEqual);
  useEffect(() => {
    if (!open) {
      history.current = [];
      future.current = [];
    }
  }, [open]);
  function onKeyDownCapture(event: KeyboardEvent) {
    const action = colorHistoryShortcut(event);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    const undo = action === "undo";
    const source = undo ? history : future;
    const destination = undo ? future : history;
    const step = source.current.at(-1);
    if (!step) return;
    const { before, after } = step;
    if (undo ? restore(before, after) : restore(after, before)) {
      source.current.pop();
      destination.current.push(step);
    }
  }
  const record = useCallback((before: T, after: T) => {
    if (scope?.current && !jsonValuesEqual(before, after)) recordEdit(before, after);
  }, [scope, recordEdit]);
  return { record, onKeyDownCapture };
}

export function useColorDraft<T>(value: T, set: (next: T) => void, open = true) {
  const { record, onKeyDownCapture } = useLocalColorHistory<T>(open, (next, expected) => {
    if (!jsonValuesEqual(value, expected)) return false;
    set(next);
    return true;
  });
  function onChange(next: T) {
    record(value, next);
    set(next);
  }
  return { onChange, onKeyDownCapture };
}

export function useColorEdit() {
  const scope = useContext(ColorEditContext);
  const group = useRef<object | null>(null);
  function onOpenChange(open: boolean) {
    group.current = open ? {} : null;
  }
  function apply<T>(write: () => T): T {
    if (!scope) return write();
    const previous = scope.current;
    scope.current = group.current;
    try {
      return write();
    } finally {
      scope.current = previous;
    }
  }
  return { onOpenChange, apply };
}

// Picker buttons retain focus on close and absorb keyboard events. Handle
// history there in capture, leaving text inputs and open popups alone.
export function colorHistoryShortcut(event: KeyboardEvent) {
  if (
    event.defaultPrevented || event.nativeEvent.isComposing || event.altKey ||
    !(event.metaKey || event.ctrlKey) ||
    !(event.target instanceof Element) ||
    !event.target.closest(".miracle-color-trigger, .table-mapping-color")
  ) return;
  const key = /^[a-z]$/i.test(event.key) ? `Key${event.key.toUpperCase()}` : event.code;
  if (key === "KeyZ") return event.shiftKey ? "redo" : "undo";
  if (event.ctrlKey && key === "KeyY") return "redo";
}
