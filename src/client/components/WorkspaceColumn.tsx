import {
  ArrowsLeftRight,
  ArrowsOutSimple,
  Rows,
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
import type { Pane, PaneEdge } from "../workspace-panes";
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

/** A drop on the tab strip always joins the group. The body previews the nearest free edge. */
export function columnDropEdge(host: HTMLElement, event: DragEvent, horizontal: boolean, vertical: boolean): PaneEdge | undefined {
  const { left, width, top, height } = host.getBoundingClientRect();
  const x = (event.clientX - left) / width;
  const y = (event.clientY - top) / height;
  if (event.target instanceof Element && event.target.closest(".column-heading")) return;
  if (horizontal && width && (x < 0.25 || x > 0.75)) return x < 0.5 ? "left" : "right";
  if (vertical && height && (y < 0.25 || y > 0.75)) return y < 0.5 ? "top" : "bottom";
}

export const paneLabels: Record<Pane, string> = {
  sql: "Редактор",
  secondary: "Второй редактор",
  tertiary: "Третий редактор",
  quaternary: "Четвёртый редактор",
  board: "Доска",
  presentation: "Презентация",
  chat: "Чат с агентом",
  chat2: "Чат с агентом",
  chat3: "Чат с агентом",
  chat4: "Чат с агентом",
  canvas3: "Третий холст",
  canvas4: "Четвёртый холст",
};

// Editors, terminals and chats can stay mounted under inactive tabs.
export function focusPaneContent(pane: Pane, previous?: HTMLElement) {
  const body = document.querySelector<HTMLElement>(
    `.pane-host[data-pane="${pane}"]:not([inert]) > .column-body`,
  );
  if (!body) return;
  const available = (element: HTMLElement) =>
    !element.closest("[hidden], [inert]") && !element.matches(":disabled");
  if (previous && body.contains(previous) && available(previous)) {
    previous.focus({ preventScroll: true });
    if (document.activeElement === previous) return;
  }
  const target = Array.from(body.querySelectorAll<HTMLElement>([
    ".editor-area :is(.cm-content, .native-edit-context, textarea)",
    ".jupyter-remote-file :is(.cm-content, .native-edit-context, textarea)",
    '.jupyter-cell[data-selected="true"]', '.jupyter-cells[tabindex="0"]',
    ".project-terminal textarea", ".agent-composer textarea",
    ".board-workspace", ".workspace-empty-cell button",
  ].join(", "))).find(available);
  target?.focus({ preventScroll: true });
  if (!body.contains(document.activeElement)) body.focus({ preventScroll: true });
}

export default function WorkspaceColumn({
  pane,
  tabs,
  title,
  onMaximize,
  onPopOutChat,
  onNewChatBeside,
  paired,
  horizontal = !paired,
  vertical = false,
  onSplit,
  onSwap,
  onClose,
  onLauncher,
  leading,
  visible,
  activeColumn,
  fileDestination,
  onFocus,
  onCyclePane,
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
  horizontal?: boolean;
  vertical?: boolean;
  onSplit?: (edge: "right" | "bottom") => void;
  onSwap: () => void;
  onClose: () => void;
  onLauncher: (trigger: HTMLButtonElement) => void;
  leading?: boolean;
  visible: boolean;
  activeColumn: boolean;
  fileDestination?: boolean;
  onFocus: () => void;
  onCyclePane?: (step: -1 | 1) => void;
  onDrop: (data: DataTransfer, edge?: PaneEdge) => void;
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
  const [over, setOver] = useState<PaneEdge | "center" | null>(null);
  const tabList = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const movingFocus = useRef(false);
  const cyclePane = useEffectEvent((step: -1 | 1) => onCyclePane?.(step));
  const canCycle = paired && !!onCyclePane;
  useLayoutEffect(() => {
    if (!visible || !activeColumn) return;
    function handleTabShortcut(event: KeyboardEvent) {
      if (event.ctrlKey && event.target instanceof Element && event.target.closest(".project-terminal")) return;
      if (
        event.metaKey === event.ctrlKey || event.altKey ||
        event.isComposing || event.defaultPrevented || !event.cancelable
      ) return;
      const key = event.code || event.key.toLowerCase();
      let step: -1 | 1 | undefined;
      if (canCycle && event.metaKey && event.shiftKey) {
        if (key === "BracketLeft" || key === "[" || key === "{") step = -1;
        if (key === "BracketRight" || key === "]" || key === "}") step = 1;
      }
      const closeTab = !event.shiftKey && (key === "KeyW" || key === "w");
      const digit = !event.shiftKey && /^(?:Digit)?([1-9])$/.exec(key);
      if (!step && !closeTab && !digit) return;
      const openOverlay = document.querySelector(
        '[role="dialog"]:not([data-state="closed"]), [role="alertdialog"], ' +
        '[role="menu"][data-state="open"], [role="listbox"][data-state="open"]',
      );
      if (openOverlay) return;
      if (step) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) cyclePane(step);
        return;
      }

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
  }, [visible, activeColumn, canCycle]);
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
    // Count actual tab buttons, including SQL tabs rendered through a portal.
    function updateStrip() {
      if (!strip) return;
      strip.parentElement?.toggleAttribute(
        "data-single-tab", strip.querySelectorAll('button[role="tab"]').length === 1,
      );
      revealSelection();
    }
    const selection = new MutationObserver(updateStrip);
    selection.observe(strip, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-selected"],
    });
    const resize = new ResizeObserver(revealSelection);
    resize.observe(strip);
    updateStrip();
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
      setOver(columnDropEdge(host!, event, horizontal, vertical) ?? "center");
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
      dropTab(event.dataTransfer, columnDropEdge(host!, event, horizontal, vertical));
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
  }, [visible, horizontal, vertical]);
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
          data-shortcuts-active={activeColumn}
          data-tauri-drag-region=""
          role="tablist"
          aria-label={`Вкладки колонки: ${label}`}
          aria-description={(split && description) || undefined}
        >
          {tabs}
        </div>
        {visible && (
          <IconButton label="Создать документ" className="column-create-document"
            data-shortcut={activeColumn ? "Mod+T" : undefined}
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
                if (movingFocus.current) event.preventDefault();
                movingFocus.current = false;
              }}
            >
              {horizontal && onSplit && (
                <Menu.Item onSelect={() => {
                  movingFocus.current = true;
                  onSplit("right");
                }}>
                  <Columns size={15} /> Разделить вправо
                </Menu.Item>
              )}
              {vertical && onSplit && (
                <Menu.Item onSelect={() => {
                  movingFocus.current = true;
                  onSplit("bottom");
                }}>
                  <Rows size={15} /> Разделить вниз
                </Menu.Item>
              )}
              {onSplit && (horizontal || vertical) && <Menu.Separator />}
              {onNewChatBeside && (
                <Menu.Item onSelect={() => {
                  movingFocus.current = true;
                  onNewChatBeside();
                }}>
                  <Columns size={15} />
                  Новый чат рядом
                </Menu.Item>
              )}
              {onPopOutChat && (
                <Menu.Item onSelect={() => {
                  movingFocus.current = true;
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
      <div className="column-body" tabIndex={-1}>{children}</div>
    </div>
  );
}
