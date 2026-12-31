import {
  type DragEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import * as Dialog from "@radix-ui/react-dialog";
import * as ContextMenu from "@radix-ui/react-context-menu";
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Eye,
  EyeSlash,
  NotePencil,
  X,
  PencilSimple,
} from "@phosphor-icons/react";
import type { BoardDocument, BoardSummary, PresentationSlide } from "../../shared/types";
import {
  PRESENTATION_GRADIENT_ANGLE,
  PRESENTATION_MAX_SLIDES,
  presentationBackground,
} from "../../shared/presentation";
import type { AgentEntityWork } from "../../shared/agent-work";
import { useAnimationsEnabled } from "../appearance";
import { AgentWorkIndicator } from "../agents/AgentWorkIndicator";
import { slideWork } from "./agent-work";
import { PresentationGridSettings } from "./PresentationGrid";
import PresentationThumbnail from "./PresentationThumbnail";
import AddSlideButton from "./AddSlideButton";
import ColorPicker from "../colors/ColorPicker";
import { useLocalColorHistory } from "../colors/color-edit";
import "./presentation-slides.css";

const noSlides: PresentationSlide[] = [];
const defaultEndColor = "#e0e7ff";
const isHexColor = (value: string) => /^#[0-9a-f]{6}$/i.test(value);

function SlideColorField({
  label,
  hexLabel,
  value,
  fallback,
  onChange,
}: {
  label: string;
  hexLabel: string;
  value: string;
  fallback: string;
  onChange: (value: string) => void;
}) {
  const valid = isHexColor(value.trim());
  const errorId = useId();
  return (
    <div className="presentation-slide-colors">
      <label>
        {label}
        <ColorPicker
          label={label}
          value={(valid ? value.trim() : fallback).toLowerCase()}
          onChange={onChange}
        />
      </label>
      <label>
        {hexLabel}
        <input
          type="text"
          aria-label={hexLabel}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-invalid={!valid || undefined}
          aria-describedby={valid ? undefined : errorId}
        />
      </label>
      {!valid && (
        <span id={errorId} className="presentation-slide-color-error">
          Введите цвет в формате #RRGGBB.
        </span>
      )}
    </div>
  );
}

type SlideDrag = {
  boardId: string;
  id: string;
  initialOrder: string[];
  order: string[];
};

interface Props {
  boardId: string;
  document: BoardDocument;
  selected: PresentationSlide;
  structureEditable: boolean;
  metadataEditable: boolean;
  deletionEditable: boolean;
  presentationActions?: ReactNode;
  onUseTemplate?(trigger: HTMLElement): void;
  agentLocks?: AgentEntityWork[];
  onSelect(id: string): void;
  onAdd(): void;
  templates?: BoardSummary[];
  onInsertTemplateSlide?(template: BoardDocument, slideId: string): void;
  onDuplicate(id: string): void;
  onUpdate(
    id: string,
    patch: Partial<
      Pick<
        PresentationSlide,
        | "title"
        | "background"
        | "backgroundGradient"
        | "grid"
        | "speakerNotes"
        | "skipped"
      >
    >,
  ): void;
  onRemove(id: string): void;
  onReorder(from: string, to: string): void;
}

export default function PresentationSlides({
  boardId,
  document,
  selected,
  structureEditable,
  metadataEditable,
  deletionEditable,
  presentationActions,
  onUseTemplate,
  agentLocks = [],
  onSelect,
  onAdd,
  templates,
  onInsertTemplateSlide,
  onDuplicate,
  onUpdate,
  onRemove,
  onReorder,
}: Props) {
  const slides = document.slides ?? noSlides;
  const [dialog, setDialog] = useState<{
    slide: PresentationSlide;
    action: "edit" | "delete";
  } | null>(null);
  const [title, setTitle] = useState("");
  const [notesOpen, setNotesOpen] = useState(false);
  const notesField = useRef<HTMLTextAreaElement>(null);
  const [background, setBackground] = useState("#ffffff");
  const [gradientEnabled, setGradientEnabled] = useState(false);
  const [gradientEnd, setGradientEnd] = useState(defaultEndColor);
  const [gradientAngle, setGradientAngle] = useState(
    String(PRESENTATION_GRADIENT_ANGLE),
  );
  const colors = { background, gradientEnd };
  const setColor = { background: setBackground, gradientEnd: setGradientEnd };
  const colorHistory = useLocalColorHistory<{
    field: keyof typeof colors;
    value: string;
  }>(
    dialog?.action === "edit",
    ({ field, value }, expected) => {
      if (colors[field] !== expected.value) return false;
      setColor[field](value);
      return true;
    },
  );
  function changeColor(field: keyof typeof colors, value: string) {
    colorHistory.record({ field, value: colors[field] }, { field, value });
    setColor[field](value);
  }
  const backgroundColor = background.trim();
  const endColor = gradientEnd.trim();
  const angle = Number(gradientAngle);
  const validAngle =
    gradientAngle !== "" &&
    Number.isInteger(angle) &&
    angle >= 0 &&
    angle <= 359;
  const validBackground =
    isHexColor(backgroundColor) &&
    (!gradientEnabled || (isHexColor(endColor) && validAngle));
  const gradient = gradientEnabled ? { endColor, angle } : null;
  const dragSlide = useRef<SlideDrag | null>(null);
  const [previewOrder, setPreviewOrder] = useState<string[] | null>(null);
  const orderKey = JSON.stringify(slides.map(({ id }) => id));
  const currentDrag = () => {
    const drag = dragSlide.current;
    return drag &&
      structureEditable &&
      drag.boardId === boardId &&
      JSON.stringify(drag.initialOrder) === orderKey
      ? drag
      : null;
  };
  const slideNumbers = useMemo(() => {
    const ids = currentDrag() && previewOrder ? previewOrder : slides.map(({ id }) => id);
    return new Map(ids.map((id, index) => [id, index + 1]));
  }, [slides, previewOrder, boardId, structureEditable]);
  const cancelDrag = () => {
    dragSlide.current = null;
    setPreviewOrder(null);
  };
  const animationsEnabled = useAnimationsEnabled();
  const previousPositions = useRef(new Map<string, DOMRect>());
  const animations = useRef(new Map<string, Animation>());
  const [menuSlide, setMenuSlide] = useState<string | null>(null);
  const openMenuRef = useRef<string | null>(null);
  const menuFocus = useRef<"thumbnail" | "notes" | "dialog" | "outside">(
    "thumbnail",
  );
  const stripRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => {
    const strip = stripRef.current;
    const list = listRef.current;
    if (!strip || !list) return;
    const fitThumbnails = () => {
      if (!strip.clientHeight) return;
      // Include the top inset and any template label, independent of scroll position.
      const top = list.getBoundingClientRect().top - strip.getBoundingClientRect().top + strip.scrollTop;
      const available = strip.clientHeight - top;
      const gap = 8;
      // Aim for eight full slides and half of the next. In short panes keep previews legible.
      const full = Math.max(1, Math.min(8, Math.floor((available + gap / 2) / (74 + gap) - 0.5)));
      const height = (available - full * gap) / (full + 0.5);
      strip.style.setProperty("--slide-thumbnail-height", `${height}px`);
    };
    fitThumbnails();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fitThumbnails);
    observer.observe(strip.parentElement!);
    if (list.previousElementSibling) observer.observe(list.previousElementSibling);
    return () => observer.disconnect();
  }, [document.isTemplate]);

  const previousCount = useRef(slides.length);
  useLayoutEffect(() => {
    const strip = stripRef.current;
    const appended = slides.length > previousCount.current && selected.id === slides.at(-1)?.id;
    previousCount.current = slides.length;
    if (!strip || !appended) return;
    // Keep the new thumbnail and the add button together in either strip layout.
    strip.scrollTop = strip.scrollHeight;
    strip.scrollLeft = strip.scrollWidth;
  }, [slides.length, selected.id]);
  useEffect(() => {
    cancelDrag();
  }, [boardId, orderKey, structureEditable]);
  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !dragSlide.current) return;
      event.preventDefault();
      cancelDrag();
    };
    window.addEventListener("keydown", cancel, true);
    return () => {
      window.removeEventListener("keydown", cancel, true);
      for (const animation of animations.current.values()) animation.cancel();
    };
  }, []);
  useLayoutEffect(() => {
    const before = previousPositions.current;
    previousPositions.current = new Map();
    for (const animation of animations.current.values()) animation.cancel();
    animations.current.clear();
    if (!animationsEnabled || !before.size) return;
    for (const item of Array.from(listRef.current?.children ?? [])) {
      if (!(item instanceof HTMLElement)) continue;
      const id = item.dataset.slideId!;
      const from = before.get(id);
      if (!from || id === dragSlide.current?.id || !item.animate) continue;
      const to = item.getBoundingClientRect();
      const x = from.left - to.left;
      const y = from.top - to.top;
      if (x || y)
        animations.current.set(
          id,
          item.animate(
            [
              { transform: `translate(${x}px, ${y}px)` },
              { transform: "translate(0, 0)" },
            ],
            { duration: 160, easing: "ease-out" },
          ),
        );
    }
  }, [slideNumbers, animationsEnabled]);
  const previewAt = (clientX: number, clientY: number) => {
    const drag = currentDrag();
    const list = listRef.current;
    if (!drag || !list) return;
    const horizontal = getComputedStyle(list).flexDirection === "row";
    const pointer = horizontal ? clientX : clientY;
    const items = Array.from(list.children) as HTMLElement[];
    const targetIndex = items.filter((item) => {
      if (item.dataset.slideId === drag.id) return false;
      const rect = item.getBoundingClientRect();
      return (
        pointer >
        (horizontal ? rect.left + rect.width / 2 : rect.top + rect.height / 2)
      );
    }).length;
    if (targetIndex === drag.order.indexOf(drag.id)) return;
    const next = drag.order.filter((id) => id !== drag.id);
    next.splice(targetIndex, 0, drag.id);
    if (animationsEnabled && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      previousPositions.current = new Map(
        items.map((item) => [
          item.dataset.slideId!,
          item.getBoundingClientRect(),
        ]),
      );
    }
    drag.order = next;
    setPreviewOrder(next);
  };
  const previewDrag = (event: DragEvent<HTMLOListElement>) => {
    if (!currentDrag()) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    previewAt(event.clientX, event.clientY);
  };
  const [visible, setVisible] = useState<Set<string>>(() => new Set());
  const slidesWithContent = useMemo(
    () =>
      new Set(
        [...document.nodes, ...document.edges].map(({ slideId }) => slideId),
      ),
    [document.nodes, document.edges],
  );
  useEffect(() => {
    const list = listRef.current;
    const strip = stripRef.current;
    if (!list || !strip) return;
    const items = new Map<Element, string>(
      Array.from(list.children, (item) => [
        item,
        (item as HTMLElement).dataset.slideId!,
      ]),
    );

    if (typeof IntersectionObserver === "function") {
      const slideIds = new Set(items.values());
      let observing = true;
      const observer = new IntersectionObserver(
        (entries) => {
          if (!observing) return;
          setVisible((previous) => {
            const next = new Set(
              [...previous].filter((id) => slideIds.has(id)),
            );
            for (const { target, isIntersecting } of entries) {
              const id = items.get(target);
              if (!id) continue;
              if (isIntersecting) next.add(id);
              else next.delete(id);
            }
            return next;
          });
        },
        { root: strip },
      );
      for (const item of items.keys()) observer.observe(item);
      return () => {
        observing = false;
        observer.disconnect();
      };
    }

    // Keep the fallback bounded to the scroll range too; a deck can hold 100 slides.
    const scan = () => {
      const viewport = strip.getBoundingClientRect();
      const next = new Set<string>();
      for (const [item, id] of items) {
        const bounds = item.getBoundingClientRect();
        if (
          Math.min(bounds.right, viewport.right) >
            Math.max(bounds.left, viewport.left) &&
          Math.min(bounds.bottom, viewport.bottom) >
            Math.max(bounds.top, viewport.top)
        )
          next.add(id);
      }
      setVisible((previous) =>
        previous.size === next.size && [...next].every((id) => previous.has(id))
          ? previous
          : next,
      );
    };
    scan();
    strip.addEventListener("scroll", scan, { passive: true });
    window.addEventListener("resize", scan);
    const observer =
      typeof ResizeObserver === "function" ? new ResizeObserver(scan) : null;
    observer?.observe(strip);
    return () => {
      strip.removeEventListener("scroll", scan);
      window.removeEventListener("resize", scan);
      observer?.disconnect();
    };
  }, [slideNumbers]);
  function focusThumbnail(id?: string) {
    const list = listRef.current;
    const target =
      id &&
      Array.from(list?.children ?? []).find(
        (item) => (item as HTMLElement).dataset.slideId === id,
      );
    const button =
      (target &&
        target.querySelector<HTMLButtonElement>(
          ".presentation-slide-thumbnail",
        )) ||
      list?.querySelector<HTMLButtonElement>(
        '.presentation-slide-thumbnail[aria-current="true"]',
      );
    button?.focus({ preventScroll: true });
  }
  const startDialog = (slide: PresentationSlide, action: "edit" | "delete") => {
    menuFocus.current = "dialog";
    setTitle(slide.title);
    setBackground(slide.background);
    setGradientEnabled(Boolean(slide.backgroundGradient));
    setGradientEnd(slide.backgroundGradient?.endColor ?? defaultEndColor);
    setGradientAngle(
      String(slide.backgroundGradient?.angle ?? PRESENTATION_GRADIENT_ANGLE),
    );
    setDialog({ slide, action });
  };
  const canAdd = structureEditable && slides.length < PRESENTATION_MAX_SLIDES;
  const canDelete = (slide: PresentationSlide) =>
    deletionEditable && slides.length > 1 && selected.id === slide.id;
  const canSubmitDialog = dialog?.action === "delete"
    ? canDelete(dialog.slide)
    : dialog?.slide.id === selected.id && metadataEditable && !!title.trim() && validBackground;

  const thumbnails = (
    <nav className="presentation-slides" aria-label="Слайды презентации" ref={stripRef}>
      {document.isTemplate && (
        <div className="presentation-template-label">
          Шаблон
          {onUseTemplate && (
            <button type="button" onClick={event => onUseTemplate(event.currentTarget)}>
              Создать из шаблона
            </button>
          )}
        </div>
      )}
      <ol
        className="presentation-slide-list"
        ref={listRef}
        onDragEnter={previewDrag}
        onDragOver={previewDrag}
        onDrop={(event) => {
          const drag = currentDrag();
          if (!drag) return;
          event.preventDefault();
          event.stopPropagation();
          previewAt(event.clientX, event.clientY);
          const target = drag.initialOrder[drag.order.indexOf(drag.id)];
          cancelDrag();
          if (target !== drag.id) onReorder(drag.id, target);
        }}
      >
        {slides.map((slide, index) => (
          <li
            key={slide.id}
            data-slide-id={slide.id}
            style={{ order: slideNumbers.get(slide.id) }}
            className={`presentation-slide-item${currentDrag()?.id === slide.id ? " is-dragging" : ""}`}
          >
            <ContextMenu.Root
              open={menuSlide === slide.id}
              modal={false}
              onOpenChange={(open) => {
                if (open) {
                  openMenuRef.current = slide.id;
                  onSelect(slide.id);
                  focusThumbnail(slide.id);
                  menuFocus.current = "thumbnail";
                  setMenuSlide(slide.id);
                } else {
                  if (openMenuRef.current === slide.id)
                    openMenuRef.current = null;
                  setMenuSlide((id) => (id === slide.id ? null : id));
                }
              }}
            >
              <ContextMenu.Trigger
                asChild
                aria-haspopup="menu"
                aria-keyshortcuts={
                  canDelete(slide) ? "Shift+F10 ContextMenu Backspace" : "Shift+F10 ContextMenu"
                }
                onKeyDown={(event) => {
                  if (event.key === "Backspace" || event.code === "Backspace") {
                    if (
                      event.currentTarget !== event.currentTarget.ownerDocument.activeElement ||
                      event.defaultPrevented || event.repeat || event.nativeEvent.isComposing ||
                      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
                      menuSlide || dialog || currentDrag() || !canDelete(slide)
                    ) return;
                    event.preventDefault();
                    event.stopPropagation();
                    startDialog(slide, "delete");
                    return;
                  }
                  if (
                    event.key !== "ContextMenu" &&
                    !(event.shiftKey && event.key === "F10")
                  )
                    return;
                  event.preventDefault();
                  event.stopPropagation();
                  const bounds = event.currentTarget.getBoundingClientRect();
                  event.currentTarget.dispatchEvent(
                    new MouseEvent("contextmenu", {
                      bubbles: true,
                      cancelable: true,
                      button: 2,
                      clientX: bounds.left + 12,
                      clientY: bounds.top + 12,
                    }),
                  );
                }}
              >
                <button
                  type="button"
                  className={`presentation-slide-thumbnail${slideWork(agentLocks, boardId, slide.id) ? " agent-work-active" : ""}`}
                  aria-current={slide.id === selected.id ? "true" : undefined}
                  aria-label={`${slideNumbers.get(slide.id)}. ${slide.title}${slide.skipped ? " · Пропущен при показе" : ""}`}
                  title={
                    slide.skipped
                      ? slide.title + " · Пропущен при показе"
                      : slide.title
                  }
                  draggable={structureEditable}
                  onClick={() => onSelect(slide.id)}
                  onDragStart={(event) => {
                    if (!structureEditable) {
                      event.preventDefault();
                      return;
                    }
                    const order = slides.map(({ id }) => id);
                    dragSlide.current = {
                      boardId,
                      id: slide.id,
                      initialOrder: order,
                      order,
                    };
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData(
                      "application/x-miracle-slide",
                      slide.id,
                    );
                    const card = event.currentTarget.parentElement;
                    if (card && event.dataTransfer.setDragImage) {
                      const bounds = card.getBoundingClientRect();
                      event.dataTransfer.setDragImage(
                        card,
                        event.clientX - bounds.left,
                        event.clientY - bounds.top,
                      );
                    }
                    setPreviewOrder(order);
                  }}
                  onDragEnd={cancelDrag}
                >
                  <span className="presentation-slide-number">
                    {slideNumbers.get(slide.id)}
                    <AgentWorkIndicator work={slideWork(agentLocks, boardId, slide.id)} compact />
                    {slide.skipped && <EyeSlash size={13} aria-hidden="true" />}
                  </span>
                  <span className="presentation-thumbnail-slot" aria-hidden="true" />
                </button>
              </ContextMenu.Trigger>
              {menuSlide === slide.id && (
                <ContextMenu.Portal>
                  <ContextMenu.Content
                    className="dropdown-menu"
                    aria-label="Действия со слайдом"
                    collisionPadding={8}
                    onInteractOutside={() => {
                      menuFocus.current = "outside";
                    }}
                    onCloseAutoFocus={(event) => {
                      event.preventDefault();
                      if (openMenuRef.current) return;
                      if (menuFocus.current === "notes")
                        notesField.current?.focus();
                      else if (menuFocus.current === "thumbnail")
                        focusThumbnail();
                    }}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    <ContextMenu.Item
                      disabled={!metadataEditable || selected.id !== slide.id}
                      onSelect={() => startDialog(slide, "edit")}
                    >
                      <PencilSimple size={16} aria-hidden="true" /> Название и
                      фон
                    </ContextMenu.Item>
                    <ContextMenu.Item
                      onSelect={() => {
                        menuFocus.current = "notes";
                        onSelect(slide.id);
                        setNotesOpen(true);
                      }}
                    >
                      <NotePencil size={16} aria-hidden="true" /> Заметки
                      докладчика
                    </ContextMenu.Item>
                    <ContextMenu.Item
                      disabled={!metadataEditable || selected.id !== slide.id}
                      onSelect={() =>
                        onUpdate(slide.id, { skipped: !slide.skipped })
                      }
                    >
                      {slide.skipped ? (
                        <Eye size={16} />
                      ) : (
                        <EyeSlash size={16} />
                      )}
                      {slide.skipped
                        ? "Включить в показ"
                        : "Пропустить при показе"}
                    </ContextMenu.Item>
                    <ContextMenu.Item
                      disabled={!canAdd}
                      onSelect={() => onDuplicate(slide.id)}
                    >
                      <Copy size={16} aria-hidden="true" /> Дублировать слайд
                    </ContextMenu.Item>
                    <ContextMenu.Item
                      disabled={!structureEditable || index < 1}
                      onSelect={() => onReorder(slide.id, slides[index - 1].id)}
                    >
                      <ArrowLeft size={16} aria-hidden="true" /> Переместить
                      раньше
                    </ContextMenu.Item>
                    <ContextMenu.Item
                      disabled={
                        !structureEditable || index >= slides.length - 1
                      }
                      onSelect={() => onReorder(slide.id, slides[index + 1].id)}
                    >
                      <ArrowRight size={16} aria-hidden="true" /> Переместить
                      позже
                    </ContextMenu.Item>
                    <ContextMenu.Separator />
                    <ContextMenu.Item
                      className="board-menu-danger"
                      disabled={!canDelete(slide)}
                      onSelect={() => startDialog(slide, "delete")}
                    >
                      Удалить слайд
                    </ContextMenu.Item>
                  </ContextMenu.Content>
                </ContextMenu.Portal>
              )}
            </ContextMenu.Root>
            <PresentationThumbnail
              boardId={boardId}
              document={document}
              slide={slide}
              visible={visible.has(slide.id) && slidesWithContent.has(slide.id)}
            />
          </li>
        ))}
      </ol>
      <AddSlideButton
        disabled={!canAdd}
        onAdd={onAdd}
        templates={templates}
        onInsert={onInsertTemplateSlide}
      />
    </nav>
  );

  return (
    <>
      <div
        className="board-tools presentation-slide-tools"
        role="group"
        aria-label="Команды презентации"
      >
        {presentationActions}
        <AgentWorkIndicator
          work={slideWork(agentLocks, boardId, selected.id)}
          compact
        />
        <PresentationGridSettings
          key={selected.id}
          grid={selected.grid}
          disabled={!metadataEditable}
          onChange={(grid) => onUpdate(selected.id, { grid })}
        />
      </div>
      {thumbnails}
      {notesOpen &&
        listRef.current?.closest(".board-workspace") &&
        createPortal(
          <section
            className="presentation-notes-dock nokey"
            aria-label="Заметки докладчика"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setNotesOpen(false);
                focusThumbnail();
              }
              event.stopPropagation();
            }}
          >
            <label>
              Заметки докладчика
              <textarea
                ref={notesField}
                aria-label="Заметки докладчика"
                rows={3}
                maxLength={12000}
                readOnly={!metadataEditable}
                value={selected.speakerNotes ?? ""}
                onChange={(event) =>
                  onUpdate(selected.id, { speakerNotes: event.target.value })
                }
              />
            </label>
            <button
              type="button"
              aria-label="Закрыть заметки"
              data-shortcut="Escape"
              onClick={() => {
                setNotesOpen(false);
                focusThumbnail();
              }}
            >
              <X size={16} />
            </button>
          </section>,
          listRef.current.closest(".board-workspace")!,
        )}
      <Dialog.Root
        open={!!dialog}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="board-dialog-overlay" />
          <Dialog.Content
            className="board-dialog"
            onKeyDownCapture={colorHistory.onKeyDownCapture}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (!openMenuRef.current) focusThumbnail();
            }}
          >
            <Dialog.Title>
              {dialog?.action === "delete"
                ? "Удалить слайд?"
                : "Название и фон слайда"}
            </Dialog.Title>
            <Dialog.Description>
              {dialog?.action === "delete"
                ? `Слайд «${dialog.slide.title}» и его блоки будут удалены.`
                : "Настройки применяются к выбранному слайду."}
            </Dialog.Description>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!dialog || !canSubmitDialog) return;
                if (dialog.action === "delete") onRemove(dialog.slide.id);
                else
                  onUpdate(dialog.slide.id, {
                    title: title.trim(),
                    background: backgroundColor,
                    ...(gradient || dialog.slide.backgroundGradient
                      ? { backgroundGradient: gradient }
                      : {}),
                  });
                setDialog(null);
              }}
            >
              {dialog?.action === "edit" && (
                <>
                  <label>
                    Название
                    <input
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                      maxLength={200}
                      required
                    />
                  </label>
                  <SlideColorField
                    label="Цвет фона"
                    hexLabel="Код цвета фона"
                    value={background}
                    fallback={dialog.slide.background}
                    onChange={(value) => changeColor("background", value)}
                  />
                  <label className="presentation-gradient-toggle">
                    <input
                      type="checkbox"
                      aria-label="Двухцветный градиент"
                      checked={gradientEnabled}
                      onChange={(event) =>
                        setGradientEnabled(event.target.checked)
                      }
                    />
                    Двухцветный градиент
                  </label>
                  {gradientEnabled && (
                    <>
                      <SlideColorField
                        label="Второй цвет"
                        hexLabel="Код второго цвета"
                        value={gradientEnd}
                        fallback={
                          dialog.slide.backgroundGradient?.endColor ??
                          defaultEndColor
                        }
                        onChange={(value) => changeColor("gradientEnd", value)}
                      />
                      <div className="presentation-gradient-preview">
                        <label>
                          Угол, °
                          <input
                            type="number"
                            aria-label="Угол градиента"
                            aria-invalid={!validAngle || undefined}
                            value={gradientAngle}
                            min={0}
                            max={359}
                            step={1}
                            required
                            onChange={(event) =>
                              setGradientAngle(event.target.value)
                            }
                          />
                        </label>
                        <div
                          aria-hidden="true"
                          className="presentation-gradient-swatch"
                          style={{
                            background: validBackground
                              ? presentationBackground({
                                  background: backgroundColor,
                                  backgroundGradient: gradient,
                                })
                              : presentationBackground(dialog.slide),
                          }}
                        />
                      </div>
                    </>
                  )}
                </>
              )}
              <div className="board-dialog-actions">
                <button type="button" onClick={() => setDialog(null)}>
                  Отмена
                </button>
                <button
                  type="submit"
                  className={
                    dialog?.action === "delete"
                      ? "board-danger"
                      : "board-primary"
                  }
                  disabled={!canSubmitDialog}
                >
                  {dialog?.action === "delete" ? "Удалить" : "Сохранить"}
                </button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
