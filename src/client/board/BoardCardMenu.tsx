import { requestCanvasTextEdit } from "./canvas-text-edit";
import { useRef, useState, type ContextType, type ReactElement } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import {
  ChatCircle,
  Copy,
  PencilSimple,
  ChartBar,
  Table,
  Code,
  SlidersHorizontal,
  Trash,
} from "@phosphor-icons/react";
import { hasBoardCardHeading, isBoardTableCard } from "../../shared/board-card-heading";
import type { BoardNodeData } from "../../shared/types";
import type { BoardActions } from "./board-actions";
import {
  BoardTableMenuCommands,
  BoardTableMenuContext,
  createTableMenuRegistry,
} from "./board-table-menu";

const menuLabels = {
  table: { actions: "Действия с таблицей", properties: "Свойства таблицы" },
  chart: { actions: "Действия с графиком", properties: "Свойства графика" },
  frame: { actions: "Действия с фреймом", properties: "Свойства фрейма" },
  block: { actions: "Действия с блоком", properties: "Свойства блока" },
};

export default function BoardCardMenu({
  id,
  data,
  actions,
  children,
  slideText = false,
}: {
  id: string;
  data: BoardNodeData;
  actions: ContextType<typeof BoardActions>;
  children: ReactElement;
  slideText?: boolean;
}) {
  const editable = actions.editable && (actions.canEditNode?.(id) ?? true);
  const table = isBoardTableCard(data);
  const frame = data.kind === "frame";
  let labels = menuLabels.block;
  if (frame) labels = menuLabels.frame;
  else if (table) labels = menuLabels.table;
  else if (hasBoardCardHeading(data)) labels = menuLabels.chart;
  const [tableMenu] = useState(createTableMenuRegistry);
  const trigger = useRef<HTMLElement>(null);
  const focusAfterClose = useRef<
    "properties" | "source" | "card" | "text" | "chat" | null
  >(null);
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
          aria-label={labels.actions}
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
            if (destination === "chat") {
              actions.discuss?.(id);
            } else if (destination === "properties") {
              const workspace = trigger.current?.closest(".board-workspace");
              const field =
                workspace?.querySelector<HTMLElement>(
                  ".board-card-heading-fields input",
                ) ?? workspace?.querySelector<HTMLElement>(".board-inspector");
              field?.focus({ preventScroll: true });
            } else if (destination === "text") {
              requestCanvasTextEdit(trigger.current);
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
          {slideText && (
            <ContextMenu.Item
              disabled={!editable}
              onSelect={() => {
                focusAfterClose.current = "text";
              }}
            >
              <PencilSimple size={16} aria-hidden="true" />
              Редактировать текст
            </ContextMenu.Item>
          )}
          <ContextMenu.Item
            onSelect={() => {
              focusAfterClose.current = "properties";
              actions.inspect(id);
            }}
          >
            <SlidersHorizontal size={16} aria-hidden="true" />
            {labels.properties}
          </ContextMenu.Item>
          {actions.presentation && actions.discuss && (
            <ContextMenu.Item
              onSelect={() => {
                focusAfterClose.current = "chat";
              }}
            >
              <ChatCircle size={16} aria-hidden="true" />
              Обсудить с агентом
            </ContextMenu.Item>
          )}
          {actions.switchView &&
            actions.editable &&
            (table || data.view === "chart") && (
              <ContextMenu.Item
                disabled={!editable || actions.canSwitchView?.(data) === false}
                onSelect={() => {
                  focusAfterClose.current = "properties";
                  actions.switchView?.(id, table ? "chart" : "table");
                }}
              >
                {table ? (
                  <ChartBar size={16} aria-hidden="true" />
                ) : (
                  <Table size={16} aria-hidden="true" />
                )}
                {table ? "Показать как график" : "Показать как таблицу"}
              </ContextMenu.Item>
            )}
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
          {table && <BoardTableMenuCommands registry={tableMenu} />}
          {actions.editable && (
            <>
              <ContextMenu.Separator />
              {actions.presentation && actions.duplicate && (
                <ContextMenu.Item
                  disabled={!editable}
                  onSelect={() => actions.duplicate?.(id)}
                >
                  <Copy size={16} aria-hidden="true" />
                  Дублировать
                </ContextMenu.Item>
              )}
              <ContextMenu.Item
                className="board-menu-danger"
                disabled={!editable || !(actions.canRemoveNode?.(id) ?? true)}
                onSelect={() => actions.remove(id)}
              >
                <Trash size={16} aria-hidden="true" />
                {frame ? "Удалить фрейм" : "Удалить блок"}
              </ContextMenu.Item>
            </>
          )}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
