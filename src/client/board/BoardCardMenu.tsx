import { useRef, useState, type ContextType, type ReactElement } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import {
  ArrowClockwise,
  Code,
  SlidersHorizontal,
  Trash,
} from "@phosphor-icons/react";
import type { BoardNodeData } from "../../shared/types";
import type { BoardActions } from "./ArtifactNode";
import {
  BoardTableMenuCommands,
  BoardTableMenuContext,
  createTableMenuRegistry,
} from "./board-table-menu";

export default function BoardCardMenu({
  id,
  data,
  actions,
  children,
}: {
  id: string;
  data: BoardNodeData;
  actions: ContextType<typeof BoardActions>;
  children: ReactElement;
}) {
  const editable = actions.editable && (actions.canEditNode?.(id) ?? true);
  const table =
    data.kind === "table" ||
    (data.kind === "result" && (data.view ?? "table") === "table");
  const [tableMenu] = useState(createTableMenuRegistry);
  const trigger = useRef<HTMLElement>(null);
  const focusAfterClose = useRef<"properties" | "source" | "card" | null>(null);
  return (
    <ContextMenu.Root
      modal={false}
      onOpenChange={(open) => {
        if (open) focusAfterClose.current = null;
      }}
    >
      <BoardTableMenuContext.Provider value={table ? tableMenu : null}>
        <ContextMenu.Trigger
          asChild
          ref={trigger}
          data-board-card-menu={id}
          aria-haspopup="menu"
        >
          {children}
        </ContextMenu.Trigger>
      </BoardTableMenuContext.Provider>
      <ContextMenu.Portal>
        <ContextMenu.Content
          aria-label={table ? "Действия с таблицей" : "Действия с графиком"}
          className="dropdown-menu board-card-menu nodrag nopan nowheel"
          collisionPadding={8}
          onEscapeKeyDown={() => {
            focusAfterClose.current = "card";
          }}
          onCloseAutoFocus={(event) => {
            const destination = focusAfterClose.current;
            if (!destination) {
              // A table command can focus its filter form, column editor or
              // expanded grid before Radix restores the previous grid cell.
              const focused = trigger.current?.ownerDocument.activeElement;
              if (
                table &&
                focused &&
                focused !== focused.ownerDocument.body &&
                !focused.closest("[data-radix-menu-content]")
              )
                event.preventDefault();
              return;
            }
            event.preventDefault();
            if (destination === "properties") {
              trigger.current
                ?.closest(".board-workspace")
                ?.querySelector<HTMLInputElement>(
                  ".board-card-heading-fields input",
                )
                ?.focus({ preventScroll: true });
            } else if (destination === "card") {
              trigger.current
                ?.closest<HTMLElement>(".react-flow__node")
                ?.focus({ preventScroll: true });
            }
          }}
          onKeyDown={(event) => event.stopPropagation()}
          onKeyUp={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <ContextMenu.Item
            onSelect={() => {
              focusAfterClose.current = "properties";
              actions.inspect(id);
            }}
          >
            <SlidersHorizontal size={16} aria-hidden="true" />
            {table ? "Свойства таблицы" : "Свойства графика"}
          </ContextMenu.Item>
          {data.source && (
            <ContextMenu.Item
              onSelect={() => {
                focusAfterClose.current = "source";
                actions.openSource(id);
              }}
            >
              <Code size={16} aria-hidden="true" />
              Открыть исходный SQL
            </ContextMenu.Item>
          )}
          {actions.editable && data.kind === "result" && (
            <ContextMenu.Item
              disabled={!editable || actions.busy[id]}
              onSelect={() => actions.refresh(id)}
            >
              <ArrowClockwise size={16} aria-hidden="true" />
              {actions.busy[id] ? "Обновление снимка…" : "Обновить снимок"}
            </ContextMenu.Item>
          )}
          {table && <BoardTableMenuCommands registry={tableMenu} />}
          {actions.editable && (
            <>
              <ContextMenu.Separator />
              <ContextMenu.Item
                className="board-menu-danger"
                disabled={!editable || !(actions.canRemoveNode?.(id) ?? true)}
                onSelect={() => actions.remove(id)}
              >
                <Trash size={16} aria-hidden="true" />
                Удалить блок
              </ContextMenu.Item>
            </>
          )}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
