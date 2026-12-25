import { Fragment, type KeyboardEvent } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  AlignLeft,
  AlignCenterVertical,
  AlignRight,
  AlignTop,
  AlignCenterHorizontal,
  AlignBottom,
  Columns,
  Rows,
  BoundingBox,
  PresentationChart,
  SquaresFour,
  SlidersHorizontal,
  CaretDown,
} from "@phosphor-icons/react";
import type { AlignmentAction } from "./alignment";

const commands = [
  { action: "left", label: "Выровнять по левому краю", Icon: AlignLeft },
  {
    action: "center-x",
    label: "Выровнять по центру по горизонтали",
    Icon: AlignCenterVertical,
  },
  { action: "right", label: "Выровнять по правому краю", Icon: AlignRight },
  { action: "top", label: "Выровнять по верхнему краю", Icon: AlignTop },
  {
    action: "center-y",
    label: "Выровнять по центру по вертикали",
    Icon: AlignCenterHorizontal,
  },
  { action: "bottom", label: "Выровнять по нижнему краю", Icon: AlignBottom },
  {
    action: "distribute-x",
    label: "Распределить с равными интервалами по горизонтали",
    Icon: Columns,
  },
  {
    action: "distribute-y",
    label: "Распределить с равными интервалами по вертикали",
    Icon: Rows,
  },
] satisfies {
  action: AlignmentAction;
  label: string;
  Icon: typeof AlignLeft;
}[];

function navigateRow(event: KeyboardEvent<HTMLDivElement>) {
  const { key, currentTarget, target } = event;
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) return;
  const items = Array.from(currentTarget.querySelectorAll<HTMLElement>(
    'button:not(:disabled), [role="menuitem"]:not([aria-disabled="true"])',
  ));
  if (!items.length) return;
  const current = items.indexOf(target as HTMLElement);
  let next = 0;
  if (key === "End") next = items.length - 1;
  if (key === "ArrowLeft") next = current <= 0 ? items.length - 1 : current - 1;
  if (key === "ArrowRight") next = (current + 1) % items.length;
  event.preventDefault();
  items[next]?.focus();
}

export function AlignmentToolbar({
  count,
  onAlign,
  canGroup,
  canUngroup,
  locked,
  onGroup,
  onTransfer,
  onInspect,
  inspecting,
}: {
  count: number;
  onAlign: (action: AlignmentAction) => void;
  canGroup: boolean;
  canUngroup: boolean;
  locked: boolean;
  onGroup: (group: boolean) => void;
  onTransfer?: () => void;
  onInspect?: () => void;
  inspecting?: boolean;
}) {
  return (
    <div
      className="board-alignment-toolbar nodrag nopan"
      role="toolbar"
      aria-label="Действия с выбранными блоками"
      onKeyDown={navigateRow}
    >
      <span className="board-selection-count" aria-live="polite">
        Выбрано: {count}
      </span>
      {onInspect && (
        <button
          type="button"
          aria-label="Общие свойства"
          title="Общие свойства"
          aria-pressed={inspecting}
          onClick={onInspect}
        >
          <SlidersHorizontal size={18} aria-hidden="true" />
        </button>
      )}
      {canGroup && (
        <button
          type="button"
          aria-label="Сгруппировать"
          title="Сгруппировать (Ctrl/⌘ + G)"
          onClick={() => onGroup(true)}
          disabled={locked}
        >
          <BoundingBox size={18} aria-hidden="true" />
        </button>
      )}
      {canUngroup && (
        <button
          type="button"
          aria-label="Разгруппировать"
          title="Разгруппировать (Ctrl/⌘ + Shift + G)"
          onClick={() => onGroup(false)}
          disabled={locked}
        >
          <SquaresFour size={18} aria-hidden="true" />
        </button>
      )}
      {onTransfer && (
        <button
          type="button"
          aria-label="Добавить в презентацию"
          title="Добавить в презентацию"
          onClick={onTransfer}
        >
          <PresentationChart size={18} aria-hidden="true" />
        </button>
      )}
      {!canUngroup && (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger
            className="board-alignment-trigger"
            aria-label="Выравнивание"
            title="Выравнивание"
          >
            <AlignLeft size={18} aria-hidden="true" />
            <CaretDown size={12} aria-hidden="true" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              className="dropdown-menu board-alignment-menu nodrag nopan nowheel nokey"
              aria-label="Выравнивание"
              aria-orientation="horizontal"
              align="end"
              sideOffset={10}
              collisionPadding={8}
              onKeyDown={event => {
                event.stopPropagation();
                navigateRow(event);
              }}
            >
              {commands.map(({ action, label, Icon }) => (
                <Fragment key={action}>
                  {(action === "top" || action === "distribute-x") && (
                    <DropdownMenu.Separator aria-orientation="vertical" />
                  )}
                  <DropdownMenu.Item
                    aria-label={label}
                    title={label}
                    textValue={label}
                    disabled={action.startsWith("distribute-") && count < 3}
                    onSelect={() => onAlign(action)}
                  >
                    <Icon size={17} aria-hidden="true" />
                  </DropdownMenu.Item>
                </Fragment>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
    </div>
  );
}
