// The deadline belongs to the operation, never to the menu that started it.
export const DELETE_DELAY = 5_000;

export interface PendingDelete {
  id: string;
  label: string;
  due: number;
  cancel(): void;
  option?: { label: string; checked: boolean; toggle(): void };
}

interface Item extends PendingDelete {
  owner: symbol;
  serial: number;
  inline: boolean;
}

let serial = 0;
let items: readonly Item[] = [];
const listeners = new Set<() => void>();
export const pendingDeletes = () => items;
export function subscribeDeletes(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function publish(next: readonly Item[]) {
  items = next;
  for (const listener of listeners) listener();
}
export function showInline(task: PendingDelete, inline: boolean) {
  if (items.some(item => item.cancel === task.cancel && item.inline !== inline))
    publish(items.map(item => item.cancel === task.cancel ? { ...item, inline } : item));
}
export function cancelDeletes(owner: symbol) {
  for (const item of items) if (item.owner === owner) item.cancel();
}
export function deferDelete(
  owner: symbol,
  id: string,
  label: string,
  commit: (includeRelated: boolean) => void,
  optionLabel?: string,
) {
  if (items.some(item => item.owner === owner && item.id === id)) return;
  const cancel = () => {
    clearTimeout(timer);
    publish(items.filter(item => item.cancel !== cancel));
  };
  const timer = setTimeout(() => {
    const current = items.find(item => item.cancel === cancel);
    if (!current) return;
    cancel();
    commit(current.option?.checked ?? false);
  }, DELETE_DELAY);
  const toggle = () => publish(items.map(item =>
    item.cancel === cancel && item.option
      ? { ...item, option: { ...item.option, checked: !item.option.checked } }
      : item,
  ));
  publish([...items, {
    owner, id, label, cancel, serial: ++serial, inline: false,
    due: Date.now() + DELETE_DELAY,
    option: optionLabel ? { label: optionLabel, checked: false, toggle } : undefined,
  }]);
}
