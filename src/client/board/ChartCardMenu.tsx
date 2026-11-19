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

export default function ChartCardMenu({
  id,
  enabled,
  data,
  actions,
  children,
}: {
  id: string;
  enabled: boolean;
  data: BoardNodeData;
  actions: ContextType<typeof BoardActions>;
  children: ReactElement;
}) {
  const editable = actions.editable && (actions.canEditNode?.(id) ?? true);
  const [open, setOpen] = useState(false);
  if (open && !enabled) setOpen(false);
  const trigger = useRef<HTMLElement>(null);
  const focusAfterClose = useRef<"properties" | "source" | "chart" | null>(
    null,
  );
  return (
    <ContextMenu.Root
      modal={false}
      open={open && enabled}
      onOpenChange={(open) => {
        if (open) focusAfterClose.current = null;
        setOpen(open);
      }}
    >
      <ContextMenu.Trigger
        asChild
        ref={trigger}
        disabled={!enabled}
        data-chart-card-menu={enabled ? id : undefined}
        aria-haspopup={enabled ? "menu" : undefined}
      >
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          aria-label="Действия с графиком"
          className="dropdown-menu nodrag nopan nowheel"
          collisionPadding={8}
          onEscapeKeyDown={() => {
            focusAfterClose.current = "chart";
          }}
          onCloseAutoFocus={(event) => {
            const destination = focusAfterClose.current;
            if (!destination) return;
            event.preventDefault();
            if (destination === "properties") {
              trigger.current
                ?.closest(".board-workspace")
                ?.querySelector<HTMLInputElement>(
                  ".board-chart-heading-fields input",
                )
                ?.focus({ preventScroll: true });
            } else if (destination === "chart") {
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
            Свойства графика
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
          {actions.editable && (
            <>
              <ContextMenu.Item
                disabled={!editable || actions.busy[id]}
                onSelect={() => actions.refresh(id)}
              >
                <ArrowClockwise size={16} aria-hidden="true" />
                {actions.busy[id] ? "Обновление снимка…" : "Обновить снимок"}
              </ContextMenu.Item>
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
