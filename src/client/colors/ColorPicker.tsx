import * as Dialog from "@radix-ui/react-dialog";
import { CaretDown, Check, Eyedropper, Plus, Trash, X } from "@phosphor-icons/react";
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { ColorFields, ColorOpacity, ColorSurface } from "./ColorControls";
import { useColorEdit } from "./color-edit";
import { ColorSwatches, type DefaultColor } from "./ColorSwatches";
import {
  clamp,
  hexToRgb,
  hsvToRgb,
  normalizeHex,
  rgbToHex,
  rgbToHsv,
  type HSV,
} from "./color-values";
import { MAX_SAVED_COLORS, useSavedColors } from "./saved-colors";
import { colorRoleNames, resolveRoleColor, type ColorRole } from "../../shared/color-roles";
import { isInsidePopover } from "../components/popover";
import { useRoleColors } from "./role-colors";
import "./color-picker.css";

type EyeDropperConstructor = new () => {
  open: (options?: { signal?: AbortSignal }) => Promise<{ sRGBHex: string }>;
};
const getEyeDropper = () =>
  (window as unknown as { EyeDropper?: EyeDropperConstructor }).EyeDropper;
const OPEN_EVENT = "miracle-color-picker-open";

export type ColorPickerProps = {
  value: string;
  onChange: (value: string) => void | boolean;
  label: string;
  disabled?: boolean;
  allowTransparent?: boolean;
  /** Opacity of this paint, stored independently of the selected swatch. */
  opacity?: { value: number | undefined; onChange: (opacity: number) => void };
  transparentLabel?: string;
  compactLabel?: string;
  showValueInTitle?: boolean;
  mixed?: boolean;
  className?: string;
  addTrigger?: boolean;
  defaultOption?: DefaultColor;
  paletteId?: string;
  paletteEditor?: {
    onOpen?: () => void;
    name?: { value: string; change: (value: string) => void; save?: () => void };
    error?: string | null;
    onRemove?: () => boolean;
  };
  beside?: RefObject<HTMLElement | null>;
};

export default function ColorPicker({
  value,
  onChange,
  label,
  disabled = false,
  allowTransparent = false,
  opacity,
  transparentLabel = "Без заливки",
  compactLabel,
  showValueInTitle = true,
  mixed = false,
  className = "",
  addTrigger = false,
  defaultOption,
  paletteId,
  paletteEditor,
  beside,
}: ColorPickerProps) {
  const roles = useRoleColors();
  const resolved = resolveRoleColor(value, roles);
  const role = resolved === value ? undefined : value.slice(5) as ColorRole;
  const [open, setOpen] = useState(false);
  const edit = useColorEdit();
  function changeOpen(next: boolean) {
    edit.onOpenChange(next);
    setOpen(next);
  }
  const [hsv, setHsv] = useState(() =>
    rgbToHsv(hexToRgb(resolved) ?? { r: 255, g: 255, b: 255 }),
  );
  const [transparent, setTransparent] = useState(
    value === "transparent" && allowTransparent,
  );
  const [expanded, setExpanded] = useState(false);
  const [eyeError, setEyeError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const defaultSelected = defaultOption?.selected;
  const trigger = useRef<HTMLButtonElement>(null);
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const eyeAbort = useRef<AbortController | null>(null);
  const lastEmitted = useRef<string | null>(null);
  const id = useId();
  const palette = useSavedColors();
  const color = rgbToHex(hsvToRgb(hsv));
  const triggerDescription = addTrigger
    ? undefined
    : mixed ? "Разные цвета"
    : defaultOption?.selected ? defaultOption.label
    : transparent ? transparentLabel
    : role ? `${colorRoleNames[role]} · ${resolved.toUpperCase()}`
    : (normalizeHex(resolved) ?? color).toUpperCase();
  const isSaved = palette.colors.some(
    (saved) => normalizeHex(saved.color) === color,
  );

  useEffect(() => {
    const next = normalizeHex(resolved);
    setTransparent(value === "transparent" && allowTransparent);
    if (next && next !== lastEmitted.current)
      setHsv((previous) => rgbToHsv(hexToRgb(next)!, previous));
    lastEmitted.current = null;
  }, [value, resolved, allowTransparent]);
  useEffect(() => {
    const closeOther = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id) changeOpen(false);
    };
    window.addEventListener(OPEN_EVENT, closeOther);
    return () => {
      window.removeEventListener(OPEN_EVENT, closeOther);
      eyeAbort.current?.abort();
    };
  }, [id]);
  useEffect(() => {
    if (disabled) changeOpen(false);
  }, [disabled]);
  useEffect(() => {
    if (!open) {
      eyeAbort.current?.abort();
      setEyeError(null);
    }
  }, [open]);

  const dismissOutside = useEffectEvent((event: PointerEvent) => {
    if (!panel || event.button !== 0 || event.ctrlKey || isInsidePopover(event, panel, trigger.current)) return;
    // Let pending short HEX values and saved color names commit before unmount.
    panel.querySelector<HTMLInputElement>("input:focus")?.blur();
    changeOpen(false);
  });
  useEffect(() => {
    if (!open || !panel) return;
    // Both the picker and canvas stop pointer events before they reach Radix's document listener.
    const owner = panel.ownerDocument;
    owner.addEventListener("pointerdown", dismissOutside, true);
    return () => owner.removeEventListener("pointerdown", dismissOutside, true);
  }, [open, panel]);

  useLayoutEffect(() => {
    if (!open || !panel) return;
    const place = () => {
      const anchor = trigger.current?.getBoundingClientRect(),
        content = panel.getBoundingClientRect();
      if (!anchor || !content) return;
      const viewport = window.visualViewport;
      const width = viewport?.width ?? window.innerWidth,
        height = viewport?.height ?? window.innerHeight;
      const x = viewport?.offsetLeft ?? 0,
        y = viewport?.offsetTop ?? 0;
      const available = Math.max(0, height - 16);
      const panelHeight = Math.min(content.height, available);
      // Pick a side by the available space, independent of the animated
      // height. ResizeObserver runs before paint, so move the upper edge
      // synchronously to keep the opposite edge fixed while growing upward.
      const below = anchor.bottom + 8;
      const above = anchor.top - 8;
      const upwards = above - y > y + height - below;
      let top = upwards ? above - panelHeight : below;
      let left = anchor.left;
      // Keep the text visible when the picker fits beside a floating toolbar.
      const bar = beside?.current?.getBoundingClientRect();
      if (bar) {
        const after = bar.right + 8;
        const before = bar.left - 8 - content.width;
        if (after + content.width <= x + width - 8 || before >= x + 8) {
          left = after + content.width <= x + width - 8 ? after : before;
          top = upwards ? bar.bottom - panelHeight : bar.top;
        }
      }
      panel.style.left = `${clamp(left, x + 8, Math.max(x + 8, x + width - content.width - 8))}px`;
      panel.style.top = `${clamp(top, y + 8, Math.max(y + 8, y + height - panelHeight - 8))}px`;
      panel.style.maxHeight = `${available}px`;
    };
    place();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(panel);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
    };
  }, [open, panel, beside]);

  const changeHsv = (next: HSV) => {
    if (disabled) return false;
    const hex = rgbToHex(hsvToRgb(next));
    // The initial custom color can also be the first explicit choice.
    if (
      (mixed || addTrigger || defaultSelected || normalizeHex(value) !== hex) &&
      edit.apply(() => onChange(hex)) === false
    )
      return false;
    setHsv(next);
    setTransparent(false);
    lastEmitted.current = hex;
    return true;
  };
  const choose = (next: string, intent?: HSV) => {
    if (allowTransparent && next === "transparent") {
      if (disabled || edit.apply(() => onChange(next)) === false) return false;
      setTransparent(true);
      lastEmitted.current = next;
      return true;
    }
    const rgb = hexToRgb(next);
    return rgb ? changeHsv(intent ?? rgbToHsv(rgb, hsv)) : false;
  };
  const pickFromScreen = async () => {
    const Constructor = getEyeDropper();
    if (!Constructor || picking || disabled) return;
    const controller = new AbortController();
    eyeAbort.current = controller;
    setPicking(true);
    setEyeError(null);
    try {
      const result = await new Constructor().open({
        signal: controller.signal,
      });
      if (!controller.signal.aborted) choose(result.sRGBHex);
    } catch (error) {
      if (
        !controller.signal.aborted &&
        !(error instanceof DOMException && error.name === "AbortError")
      )
        setEyeError("Не удалось получить цвет с экрана");
    } finally {
      if (eyeAbort.current === controller) {
        eyeAbort.current = null;
        setPicking(false);
      }
    }
  };

  const chartSwatch = paletteEditor && !paletteEditor.name;
  const fields = (
    <ColorFields
      hexOnly={!!paletteEditor}
      active={expanded}
      color={color}
      hue={hsv.h}
      onChange={choose}
    />
  );
  const error = paletteEditor?.error || palette.error || eyeError;

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next && disabled) return;
        if (next) {
          setExpanded(!!paletteEditor);
          paletteEditor?.onOpen?.();
          window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: id }));
        }
        changeOpen(next);
      }}
    >
      <Dialog.Trigger asChild>
        <button
          type="button"
          ref={trigger}
          className={`miracle-color-trigger is-compact nokey nodrag ${addTrigger ? "is-add" : ""} ${className}`}
          aria-label={label}
          aria-description={triggerDescription}
          title={showValueInTitle && triggerDescription ? `${label} · ${triggerDescription}` : label}
          disabled={disabled}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          onKeyUp={(event) => event.stopPropagation()}
        >
          {addTrigger ? (
            <Plus size={16} aria-hidden="true" />
          ) : (
            <>
              <span
                className={`miracle-color-chip ${transparent ? "is-transparent" : ""}`}
                style={
                  transparent
                    ? undefined
                    : { backgroundColor: normalizeHex(resolved) ?? color }
                }
              />
              {compactLabel && <span>{compactLabel}</span>}
            </>
          )}
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Content
          ref={setPanel}
          className="miracle-color-picker nokey nodrag"
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (trigger.current?.isConnected) trigger.current.focus();
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onPointerUp={(event) => event.stopPropagation()}
          onPointerMove={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.stopPropagation()}
          onWheel={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          onKeyUp={(event) => event.stopPropagation()}
          onCopy={(event) => event.stopPropagation()}
          onCut={(event) => event.stopPropagation()}
          onPaste={(event) => event.stopPropagation()}
        >
          <div className="miracle-color-heading">
            <Dialog.Title hidden>{label}</Dialog.Title>
            <Dialog.Close asChild>
              <button
                type="button"
                className="miracle-color-icon"
                aria-label="Закрыть выбор цвета"
                data-shortcut="Escape"
              >
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>
          {chartSwatch && (
            <div className="miracle-color-editor-row">
              {fields}
              {paletteEditor.onRemove && (
                <button
                  type="button"
                  className="miracle-color-icon"
                  aria-label="Удалить цвет"
                  title="Удалить цвет"
                  onClick={() => {
                    if (edit.apply(() => paletteEditor.onRemove?.())) changeOpen(false);
                  }}
                >
                  <Trash size={16} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
          {paletteEditor?.name && (
            <input
              className="miracle-color-name"
              aria-label="Название цвета"
              placeholder="Название цвета"
              maxLength={80}
              value={paletteEditor.name.value}
              onChange={(event) => paletteEditor.name?.change(event.target.value)}
              onBlur={paletteEditor.name.save}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
          )}
          {!paletteEditor && (
            <ColorSwatches
              current={transparent ? "transparent" : mixed || defaultSelected ? null : role ? value : color}
              select={choose}
              saved={palette.colors}
              paletteId={paletteId}
              defaultOption={defaultOption && {
                ...defaultOption,
                onSelect: () => {
                  if (!defaultOption.selected) edit.apply(defaultOption.onSelect);
                },
              }}
              transparentLabel={allowTransparent ? transparentLabel : undefined}
            />
          )}
          {opacity && (
            <ColorOpacity
              value={opacity.value}
              color={transparent || mixed ? "var(--text)" : color}
              disabled={disabled}
              onChange={next => edit.apply(() => opacity.onChange(next))}
            />
          )}
          <div className={paletteEditor ? "miracle-color-editor" : "miracle-color-custom"}>
            {!paletteEditor && <div className="miracle-color-current">
              <button
                type="button"
                aria-label="Свой цвет"
                className="miracle-color-disclosure"
                aria-controls={id}
                aria-describedby={`${id}-value`}
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                <span
                  className={`miracle-color-preview ${transparent ? "is-transparent" : ""}`}
                  aria-label={
                    transparent
                      ? `Текущий цвет ${transparentLabel.toLowerCase()}`
                      : `Текущий цвет ${color.toUpperCase()}`
                  }
                  style={transparent ? undefined : { backgroundColor: color }}
                />
                Свой цвет
                <span
                  className="miracle-color-trigger-value"
                  id={`${id}-value`}
                >
                  {transparent ? transparentLabel : color.toUpperCase()}
                </span>
                <CaretDown size={14} aria-hidden="true" />
              </button>
              {!palette.locked && <button
                type="button"
                className="miracle-color-icon"
                aria-label="Сохранить текущий цвет"
                title={
                  isSaved
                    ? "Цвет уже сохранён"
                    : palette.colors.length >= MAX_SAVED_COLORS
                      ? `Не более ${MAX_SAVED_COLORS} цветов`
                      : "Сохранить текущий цвет"
                }
                disabled={
                  transparent ||
                  isSaved ||
                  palette.colors.length >= MAX_SAVED_COLORS
                }
                onClick={() => palette.add(color)}
              >
                {isSaved && !transparent ? (
                  <Check size={15} />
                ) : (
                  <Plus size={15} />
                )}
              </button>}
            </div>}
            <div
              className="miracle-color-more"
              id={id}
              aria-hidden={!expanded}
              inert={!expanded}
            >
              <div>
                <fieldset disabled={!expanded}>
                  <ColorSurface
                    active={expanded}
                    value={hsv}
                    onChange={changeHsv}
                  />
                  <div className="miracle-color-hue-row">
                    <input
                      type="range"
                      className="miracle-color-hue"
                      aria-label="Оттенок"
                      min={0}
                      max={360}
                      step={1}
                      value={hsv.h}
                      aria-valuetext={`${Math.round(hsv.h)}°`}
                      onChange={(event) =>
                        changeHsv({ ...hsv, h: Number(event.target.value) })
                      }
                    />
                    {getEyeDropper() && (
                      <button
                        type="button"
                        className="miracle-color-icon"
                        aria-label="Пипетка"
                        title="Выбрать цвет с экрана"
                        disabled={picking}
                        onClick={() => void pickFromScreen()}
                      >
                        <Eyedropper size={17} />
                      </button>
                    )}
                  </div>
                  {!chartSwatch && fields}
                </fieldset>
              </div>
            </div>
          </div>
          {error && <p className="miracle-color-error" role="alert">{error}</p>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
