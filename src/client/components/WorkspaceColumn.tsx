import {
  ArrowsLeftRight,
  DotsSixVertical,
  DotsThree,
  Minus,
} from "@phosphor-icons/react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { useState, type DragEvent, type ReactNode } from "react";
import { SQL_TAB_DRAG_TYPE } from "./sql-column-layout";
import { IconButton } from "./UI";
import type { Pane } from "../workspace-panes";

export const columnDragType = "application/x-miracle-workspace-column";
export const paneLabels: Record<Pane, string> = {
  sql: "Редактор",
  secondary: "Второй редактор",
  board: "Доска",
  presentation: "Презентация",
  chat: "Чат с агентом",
};

export function startColumnDrag(data: DataTransfer, pane: Pane) {
  data.setData(columnDragType, pane);
  data.effectAllowed = "move";
}

export default function WorkspaceColumn({
  pane,
  title,
  paired,
  onSwap,
  onClose,
  visible,
  onFocus,
  onDrop,
  children,
}: {
  pane: Pane;
  title?: string;
  paired: boolean;
  onSwap: () => void;
  onClose: () => void;
  visible: boolean;
  onFocus: () => void;
  onDrop: (event: DragEvent) => void;
  children: ReactNode;
}) {
  const label = title || paneLabels[pane];
  const [over, setOver] = useState(false);
  function accepts(event: DragEvent) {
    // Events from the other SQL editor bubble through its React portal owner.
    return (
      visible &&
      event.currentTarget.contains(event.target as Node) &&
      (event.dataTransfer.types.includes(columnDragType) ||
        event.dataTransfer.types.includes(SQL_TAB_DRAG_TYPE))
    );
  }
  return (
    <div
      className="pane-host"
      data-pane={pane}
      inert={!visible}
      data-drop-target={over || undefined}
      onFocusCapture={(event) => {
        if (event.currentTarget.contains(event.target)) onFocus();
      }}
      onPointerDownCapture={(event) => {
        if (event.currentTarget.contains(event.target as Node)) onFocus();
      }}
      onDragOverCapture={(event) => {
        if (!accepts(event)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!(
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        ))
          setOver(false);
      }}
      onDragEnd={() => setOver(false)}
      onDropCapture={(event) => {
        if (accepts(event)) {
          setOver(false);
          onDrop(event);
        }
      }}
    >
      <div className="column-heading">
        <div
          className="column-grip"
          draggable={paired}
          title={paired ? "Перетащите заголовок в соседнюю колонку" : label}
          onDragStart={(event) => startColumnDrag(event.dataTransfer, pane)}
        >
          <DotsSixVertical size={14} aria-hidden="true" />
          <span>{label}</span>
        </div>
        <Menu.Root>
          <Menu.Trigger asChild>
            <IconButton label={`Действия колонки: ${label}`}>
              <DotsThree size={17} weight="bold" />
            </IconButton>
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content
              className="dropdown-menu column-menu"
              align="end"
              sideOffset={4}
            >
              <Menu.Item disabled={!paired} onSelect={onSwap}>
                <ArrowsLeftRight size={15} />
                Поменять колонки местами
              </Menu.Item>
              <Menu.Item onSelect={onClose}>
                <Minus size={15} />
                Скрыть колонку
              </Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      </div>
      <div className="column-body">{children}</div>
    </div>
  );
}
