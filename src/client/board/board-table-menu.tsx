import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useSyncExternalStore,
  type MouseEvent,
} from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import { CaretRight, Check } from "@phosphor-icons/react";

export type BoardTableMenuItem = {
  label: string;
  disabled?: boolean;
  checked?: boolean;
  onSelect?: () => void;
  children?: BoardTableMenuItem[];
};

// The result view and its grid own separate commands. Only an open menu needs
// to rerender when a row selection, a clipboard operation or an undo stack changes.
export function createTableMenuRegistry() {
  const groups = new Map<string, BoardTableMenuItem[]>();
  const listeners = new Set<() => void>();
  let items: BoardTableMenuItem[] = [];
  function publish() {
    items = Array.from(groups.values()).flat();
    listeners.forEach((listener) => listener());
  }
  return {
    set(id: string, commands: BoardTableMenuItem[]) {
      groups.set(id, commands);
      publish();
    },
    remove(id: string) {
      if (groups.delete(id)) publish();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getItems: () => items,
  };
}

type Registry = ReturnType<typeof createTableMenuRegistry>;
export const BoardTableMenuContext = createContext<Registry | null>(null);

export function useBoardTableMenu(items: BoardTableMenuItem[]) {
  const registry = useContext(BoardTableMenuContext);
  const id = useId();
  useLayoutEffect(() => {
    registry?.set(id, items);
  }, [registry, id, items]);
  useLayoutEffect(() => () => registry?.remove(id), [registry, id]);
  return registry !== null;
}

export function preserveTableTextMenu(event: MouseEvent<HTMLElement>) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const selection = target.ownerDocument.getSelection();
  if (
    !event.currentTarget.contains(target) ||
    target.closest("input,textarea,select,[contenteditable=true]") ||
    (selection &&
      !selection.isCollapsed &&
      selection.getRangeAt(0).intersectsNode(target))
  )
    event.stopPropagation();
}

function TableMenuItems({ items }: { items: BoardTableMenuItem[] }) {
  return items.map((item) => {
    if (item.children) {
      return (
        <ContextMenu.Sub key={item.label}>
          <ContextMenu.SubTrigger
            disabled={item.disabled || !item.children.length}
          >
            {item.label}
            <CaretRight size={14} aria-hidden="true" />
          </ContextMenu.SubTrigger>
          <ContextMenu.Portal>
            <ContextMenu.SubContent
              className="dropdown-menu board-card-menu nodrag nopan nowheel"
              aria-label={item.label}
              collisionPadding={8}
              onKeyDown={(event) => event.stopPropagation()}
              onKeyUp={(event) => event.stopPropagation()}
            >
              <TableMenuItems items={item.children} />
            </ContextMenu.SubContent>
          </ContextMenu.Portal>
        </ContextMenu.Sub>
      );
    }
    if (item.checked !== undefined)
      return (
        <ContextMenu.CheckboxItem
          key={item.label}
          className="menu-item"
          checked={item.checked}
          disabled={item.disabled}
          onSelect={item.onSelect}
        >
          {item.label}
          <ContextMenu.ItemIndicator>
            <Check size={14} aria-hidden="true" />
          </ContextMenu.ItemIndicator>
        </ContextMenu.CheckboxItem>
      );
    return (
      <ContextMenu.Item
        key={item.label}
        disabled={item.disabled}
        onSelect={item.onSelect}
      >
        {item.label}
      </ContextMenu.Item>
    );
  });
}

export function BoardTableMenuCommands({ registry }: { registry: Registry }) {
  const items = useSyncExternalStore(
    registry.subscribe,
    registry.getItems,
    registry.getItems,
  );
  return items.length ? (
    <>
      <ContextMenu.Separator />
      <TableMenuItems items={items} />
    </>
  ) : null;
}
