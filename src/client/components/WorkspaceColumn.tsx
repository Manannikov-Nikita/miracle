import {
  ArrowsLeftRight,
  ArrowsOutSimple,
  Columns,
  DotsThree,
  FileText,
  Minus,
  Plus,
  Presentation,
  SquaresFour,
} from "@phosphor-icons/react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  useLayoutEffect,
  useRef,
  useState,
  useEffectEvent,
  type ReactNode,
} from "react";
import { catalogDragType } from "../catalog-drag";
import { SQL_TAB_DRAG_TYPE } from "./sql-column-layout";
import { IconButton } from "./UI";
import type { Pane } from "../workspace-panes";
import type { BoardKind } from "../../shared/types";

export type NewDocumentKind = "sql" | BoardKind;
export const documentChoices = [
  { kind: "sql", label: "SQL-файл", action: "Создать SQL-запрос", Icon: FileText },
  { kind: "board", label: "Доска", action: "Создать доску", Icon: SquaresFour },
  { kind: "presentation", label: "Презентация", action: "Создать презентацию", Icon: Presentation },
] as const;

export const paneTabDragType = "application/x-miracle-pane-tab";
export function startPaneTabDrag(data: DataTransfer, pane: Pane) {
  data.setData(paneTabDragType, pane);
  data.effectAllowed = "move";
}

/** A lone column can split along either outer quarter or collect tabs in its center. */
function columnDropEdge(host: HTMLElement, clientX: number, paired: boolean) {
  if (paired) return;
  const { left, width } = host.getBoundingClientRect();
  if (!width || !Number.isFinite(clientX)) return;
  const fraction = (clientX - left) / width;
  return fraction < 0.25 ? "left" : fraction > 0.75 ? "right" : undefined;
}

export const paneLabels: Record<Pane, string> = {
  sql: "Редактор",
  secondary: "Второй редактор",
  board: "Доска",
  presentation: "Презентация",
  chat: "Чат с агентом",
  chat2: "Чат с агентом",
};

export default function WorkspaceColumn({
  pane,
  tabs,
  title,
  onMaximize,
  onPopOutChat,
  onNewChatBeside,
  paired,
  onSwap,
  onClose,
  onLauncher,
  leading,
  visible,
  activeColumn,
  fileDestination,
  onFocus,
  onDrop,
  children,
}: {
  pane: Pane;
  tabs: ReactNode;
  title?: string;
  onMaximize?: () => void;
  onPopOutChat?: () => void;
  onNewChatBeside?: () => void;
  paired: boolean;
  onSwap: () => void;
  onClose: () => void;
  onLauncher: (trigger: HTMLButtonElement) => void;
  leading?: boolean;
  visible: boolean;
  activeColumn: boolean;
  fileDestination?: boolean;
  onFocus: () => void;
  onDrop: (data: DataTransfer, edge?: "left" | "right") => void;
  children: ReactNode;
}) {
  const label = title ?? paneLabels[pane];
  const split = visible && paired;
  const destination = fileDestination ?? activeColumn;
  const description = [
    activeColumn && "Активная колонка.",
    destination && "Файлы откроются здесь.",
  ]
    .filter(Boolean)
    .join(" ");
  const [over, setOver] = useState<"left" | "right" | "center" | null>(null);
  const tabList = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const openingChat = useRef(false);
  useLayoutEffect(() => {
    if (!visible || !activeColumn) return;
    function handleTabShortcut(event: KeyboardEvent) {
      if (event.ctrlKey && event.target instanceof Element && event.target.closest(".project-terminal")) return;
      if (
        event.metaKey === event.ctrlKey || event.shiftKey || event.altKey ||
        event.isComposing || event.defaultPrevented || !event.cancelable
      ) return;
      const key = event.code || event.key.toLowerCase();
      const closeTab = key === "KeyW" || key === "w";
      const digit = /^(?:Digit)?([1-9])$/.exec(key);
      if (!closeTab && !digit) return;
      const openOverlay = document.querySelector(
        '[role="dialog"]:not([data-state="closed"]), [role="alertdialog"], ' +
        '[role="menu"][data-state="open"], [role="listbox"][data-state="open"]',
      );
      if (openOverlay) return;

      // The strip includes the SQL portal, in the same order the user sees.
      const strip = tabList.current;
      const tabs = strip?.querySelectorAll<HTMLButtonElement>('button[role="tab"]');
      if (!tabs?.length) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (digit) {
        tabs[Number(digit[1]) - 1]?.click();
        return;
      }
      const close = strip?.querySelector<HTMLButtonElement>('.query-tab.active [data-close-tab]');
      close?.click();
    }
    window.addEventListener("keydown", handleTabShortcut, true);
    return () => window.removeEventListener("keydown", handleTabShortcut, true);
  }, [visible, activeColumn]);
  useLayoutEffect(() => {
    const strip = tabList.current;
    if (!strip || !visible) return;
    const scrollWithWheel = (event: WheelEvent) => {
      if (
        event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey ||
        Math.abs(event.deltaX) >= Math.abs(event.deltaY)
      ) return;
      const max = strip.scrollWidth - strip.clientWidth;
      if (max <= 0) return;
      let distance = event.deltaY;
      if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) distance *= 16;
      if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) distance *= strip.clientWidth;
      const next = Math.max(0, Math.min(max, strip.scrollLeft + distance));
      if (next === strip.scrollLeft) return;
      event.preventDefault();
      strip.scrollLeft = next;
    };
    strip.addEventListener("wheel", scrollWithWheel, { passive: false });
    function revealSelection() {
      if (!strip || !strip.clientWidth) return;
      const selected = strip.querySelector<HTMLElement>(
        '[role="tab"][aria-selected="true"]',
      );
      if (!selected) return;
      const item = selected.closest(".query-tab") ?? selected;
      const bounds = strip.getBoundingClientRect();
      const tab = item.getBoundingClientRect();
      if (tab.left < bounds.left) strip.scrollLeft += tab.left - bounds.left;
      else if (tab.right > bounds.right)
        strip.scrollLeft += Math.min(
          tab.left - bounds.left,
          tab.right - bounds.right,
        );
    }
    // SQL tabs arrive through a portal owned by the document store.
    const selection = new MutationObserver(revealSelection);
    selection.observe(strip, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-selected"],
    });
    const resize = new ResizeObserver(revealSelection);
    resize.observe(strip);
    revealSelection();
    return () => {
      strip.removeEventListener("wheel", scrollWithWheel);
      selection.disconnect();
      resize.disconnect();
    };
  }, [visible]);

  const focusColumn = useEffectEvent((event: Event) => {
    // The launcher selects its destination only when the user chooses an action.
    if (event.target instanceof Element && event.target.closest(".column-create-document")) return;
    onFocus();
  });
  const dropTab = useEffectEvent(onDrop);
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !visible) return;
    function accepts(data: DataTransfer | null): data is DataTransfer {
      return (
        !!data &&
        [paneTabDragType, SQL_TAB_DRAG_TYPE, catalogDragType].some((type) =>
          data.types.includes(type),
        )
      );
    }
    function dragOver(event: DragEvent) {
      if (!accepts(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = event.dataTransfer.types.includes(
        catalogDragType,
      )
        ? "copy"
        : "move";
      setOver(columnDropEdge(host!, event.clientX, paired) ?? "center");
    }
    function leave(event: DragEvent) {
      if (!(
        event.relatedTarget instanceof Node &&
        host!.contains(event.relatedTarget)
      ))
        setOver(null);
    }
    function drop(event: DragEvent) {
      if (!accepts(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      setOver(null);
      dropTab(event.dataTransfer, columnDropEdge(host!, event.clientX, paired));
    }
    const end = () => setOver(null);
    // Observe the physical column, including document portals with a React owner elsewhere.
    host.addEventListener("pointerdown", focusColumn, true);
    host.addEventListener("focusin", focusColumn, true);
    host.addEventListener("dragover", dragOver, true);
    host.addEventListener("dragleave", leave);
    host.addEventListener("dragend", end);
    host.addEventListener("drop", drop, true);
    return () => {
      host.removeEventListener("pointerdown", focusColumn, true);
      host.removeEventListener("focusin", focusColumn, true);
      host.removeEventListener("dragover", dragOver, true);
      host.removeEventListener("dragleave", leave);
      host.removeEventListener("dragend", end);
      host.removeEventListener("drop", drop, true);
    };
  }, [visible, paired]);
  return (
    <div
      ref={hostRef}
      className="pane-host"
      data-pane={pane}
      inert={!visible}
      data-drop-target={over || undefined}
    >
      <div
        className="column-heading"
        data-tauri-drag-region=""
        data-leading={leading || undefined}
        data-active-column={split ? activeColumn : undefined}
        data-file-destination={(split && destination) || undefined}
      >
        <div
          ref={tabList}
          className="workspace-tabs"
          data-tauri-drag-region=""
          role="tablist"
          aria-label={`Вкладки колонки: ${label}`}
          aria-description={(split && description) || undefined}
        >
          {tabs}
        </div>
        {visible && (
          <IconButton label="Создать документ" className="column-create-document"
            title={/Mac/.test(navigator.platform) ? "Создать документ (⌘T)" : "Создать документ (Ctrl+T)"}
            aria-keyshortcuts={activeColumn ? "Meta+T Control+T" : undefined}
            aria-haspopup="dialog" onClick={(event) => onLauncher(event.currentTarget)}>
            <Plus size={15} aria-hidden="true" />
          </IconButton>
        )}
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
              onCloseAutoFocus={(event) => {
                if (openingChat.current) event.preventDefault();
                openingChat.current = false;
              }}
            >
              {onNewChatBeside && (
                <Menu.Item onSelect={() => {
                  openingChat.current = true;
                  onNewChatBeside();
                }}>
                  <Columns size={15} />
                  Новый чат рядом
                </Menu.Item>
              )}
              {onPopOutChat && (
                <Menu.Item onSelect={() => {
                  openingChat.current = true;
                  onPopOutChat();
                }}>
                  <ArrowsOutSimple size={15} />
                  Вернуть в плавающее окно
                </Menu.Item>
              )}
              <Menu.Item disabled={!paired} onSelect={onSwap}>
                <ArrowsLeftRight size={15} />
                Поменять колонки местами
              </Menu.Item>
              {onMaximize && (
                <Menu.Item onSelect={onMaximize}>
                  {paired ? "Развернуть редактор" : "Вернуть колонки"}
                </Menu.Item>
              )}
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
