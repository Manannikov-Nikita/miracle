import { requestCanvasTextEdit } from "./canvas-text-edit";
import { useRef, useState, type ContextType, type ReactElement } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import {
  ChatCircle,
  Copy,
  PencilSimple,
  ChartBar,
  Rows,
  Table,
  Code,
  SlidersHorizontal,
} from "@phosphor-icons/react";
import {
  hasBoardCardHeading,
  isBoardTableCard,
} from "../../shared/board-card-heading";
import type { BoardNodeData } from "../../shared/types";
import type { BoardActions } from "./board-actions";
import LayerMenuItems from "./LayerMenuItems";
import { useSlideTable } from "./slide-table-context";
import {
  BoardTableMenuCommands,
  BoardTableMenuContext,
  createTableMenuRegistry,
  TableMenuItems,
  type BoardTableMenuTarget,
} from "./board-table-menu";

const menuLabels = {
  table: { actions: "Действия с таблицей", properties: "Свойства таблицы" },
  chart: { actions: "Действия с графиком", properties: "Свойства графика" },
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
  const openRows = useSlideTable()?.openRows;
  const frame = data.kind === "frame";
  let labels = menuLabels.block;
  if (table) labels = menuLabels.table;
  else if (hasBoardCardHeading(data)) labels = menuLabels.chart;
  const [tableMenu] = useState(createTableMenuRegistry);
  const [opened, setOpened] = useState(false);
  const [target, setTarget] = useState<BoardTableMenuTarget>();
  const columnMenu = target?.columnMenu;
  const removals = editable ? target?.removals : undefined;
  const removeCard = () => ({
    label: frame ? "Удалить фрейм" : table ? "Удалить таблицу" : "Удалить блок",
    danger: true,
    disabled: !editable || !(actions.canRemoveNode?.(id) ?? true),
    pendingDelete: actions.pendingRemoval?.(id),
    onMenuSelect: (event: Event) => {
      if (actions.remove(id) === "pending") event.preventDefault();
    },
  });
  const trigger = useRef<HTMLElement>(null);
  const focusAfterClose = useRef<
    "properties" | "source" | "card" | "text" | "chat" | null
  >(null);
  return (
    <ContextMenu.Root
      modal={false}
      onOpenChange={(open) => {
        if (open) setOpened(true);
        if (open) focusAfterClose.current = null;
        else setTarget(undefined);
      }}
    >
      <BoardTableMenuContext.Provider value={table ? tableMenu : null}>
        <ContextMenu.Trigger
          asChild
          ref={trigger}
          data-board-card-menu={id}
          aria-haspopup="menu"
          onContextMenu={(event) => {
            if (table && editable && event.target instanceof Element)
              setTarget(tableMenu.getTarget(event.target));
          }}
        >
          {children}
        </ContextMenu.Trigger>
      </BoardTableMenuContext.Provider>
      {opened && <ContextMenu.Portal>
        <ContextMenu.Content
          aria-label={
            columnMenu ? `Столбец «${columnMenu.name}»` : frame ? "Действия с фреймом" : labels.actions
          }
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
          {target?.copySelection && (
            <ContextMenu.Item onSelect={target.copySelection} data-shortcut="Mod+C">
              <Copy size={16} aria-hidden="true" />
              Скопировать выделение
            </ContextMenu.Item>
          )}
          {columnMenu ? (
            <>
              <ContextMenu.Label className="board-column-menu-name">
                {columnMenu.name}
              </ContextMenu.Label>
              <TableMenuItems items={columnMenu.items} />
              {columnMenu.hint && (
                <div className="board-column-menu-hint">{columnMenu.hint}</div>
              )}
            </>
          ) : (
            <>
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
              {!frame && data.kind !== "image" && (actions.presentation || data.kind !== "note") && (
                <ContextMenu.Item
                  onSelect={() => {
                    focusAfterClose.current = "properties";
                    actions.inspect(id);
                  }}
                >
                  <SlidersHorizontal size={16} aria-hidden="true" />
                  {labels.properties}
                </ContextMenu.Item>
              )}
              {table && editable && openRows && (
                <ContextMenu.Item onSelect={openRows}>
                  <Rows size={16} aria-hidden="true" />
                  Строки на слайде
                </ContextMenu.Item>
              )}
              {actions.editable && actions.layerMove && (
                <LayerMenuItems
                  actions={actions}
                  kind="node"
                  id={id}
                  onMove={() => { focusAfterClose.current = "card"; }}
                />
              )}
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
              {table && actions.createFilteredTable && actions.editable && !actions.presentation && (
                <ContextMenu.Item disabled={!editable}
                  onSelect={() => {
                    focusAfterClose.current = "properties";
                    actions.createFilteredTable?.(id);
                  }}>
                  <Table size={16} aria-hidden="true" />
                  Создать таблицу с фильтрами
                </ContextMenu.Item>
              )}
              {table && actions.createLinkedChart && actions.editable && !actions.presentation && (
                <ContextMenu.Item disabled={!editable || actions.canSwitchView?.(data) === false}
                  onSelect={() => {
                    focusAfterClose.current = "properties";
                    actions.createLinkedChart?.(id);
                  }}>
                  <ChartBar size={16} aria-hidden="true" />
                  Создать связанный график
                </ContextMenu.Item>
              )}
              {actions.switchView &&
                actions.editable &&
                (table || data.view === "chart") && (
                  <ContextMenu.Item
                    disabled={
                      !editable || actions.canSwitchView?.(data) === false
                    }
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
                  {(actions.presentation || data.kind === "markdown") && actions.duplicate && (
                    <ContextMenu.Item
                      disabled={!editable}
                      onSelect={() => actions.duplicate?.(id)}
                    >
                      <Copy size={16} aria-hidden="true" />
                      Дублировать
                    </ContextMenu.Item>
                  )}
                  <TableMenuItems items={removals?.length
                    ? [{ label: "Удалить", children: [...removals, { ...removeCard(), label: "Таблицу" }] }]
                    : [removeCard()]} />
                </>
              )}
            </>
          )}
        </ContextMenu.Content>
      </ContextMenu.Portal>}
    </ContextMenu.Root>
  );
}
