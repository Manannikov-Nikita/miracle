import { Browser, CaretDown, CornersOut, DeviceMobile, DeviceTablet } from "@phosphor-icons/react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { Fragment, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { PRESENTATION_MAX_SIZE, PRESENTATION_MIN_SIZE } from "../../shared/presentation";
import {
  FRAME_SIZE_LIMITS, FRAME_PRESETS, currentFramePreset, editFrameSize, framePresetSize,
  type FramePreset, type FrameSize,
} from "./frame-aspect";
import TextFormatMenu from "./TextFormatMenu";
import "./frame-aspect-menu.css";

const slideLimits = { min: PRESENTATION_MIN_SIZE, max: PRESENTATION_MAX_SIZE };
const fields = [
  ["width", "Ш", "Ширина"],
  ["height", "В", "Высота"],
] as const;

function PresetIcon({ preset }: { preset: FramePreset }) {
  const icon = { size: 23, "aria-hidden": true } as const;
  if (preset.id === "phone") return <DeviceMobile {...icon} />;
  if (preset.id === "tablet") return <DeviceTablet {...icon} />;
  if (preset.id === "browser") return <Browser {...icon} />;
  if (!preset.ratio) return <CornersOut {...icon} />;
  const width = Math.min(20, 20 * preset.ratio);
  const height = Math.min(20, 20 / preset.ratio);
  return (
    <svg width="23" height="23" viewBox="0 0 24 24" aria-hidden="true">
      <rect x={12 - width / 2} y={12 - height / 2} width={width} height={height}
        rx="1.5" stroke="currentColor" strokeWidth="1.5" fill="none" />
    </svg>
  );
}

function navigate(event: KeyboardEvent<HTMLDivElement>) {
  const options = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  const index = options.indexOf(event.target as HTMLElement);
  if (event.key === "Tab") {
    const checked = options.find(option => option.getAttribute("aria-checked") === "true");
    const stops = [checked ?? options[0], ...event.currentTarget.querySelectorAll<HTMLInputElement>("input")];
    const current = index < 0 ? stops.indexOf(event.target as HTMLElement) : 0;
    event.preventDefault();
    event.stopPropagation();
    stops[(current + (event.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
    return;
  }
  if (index < 0) return;
  const row = Math.floor(index / 3), col = index % 3;
  const targets: Record<string, number> = {
    ArrowLeft: row * 3 + (col + 2) % 3,
    ArrowRight: row * 3 + (col + 1) % 3,
    ArrowUp: (index + options.length - 3) % options.length,
    ArrowDown: (index + 3) % options.length,
  };
  const target = options[targets[event.key]];
  if (!target) return;
  event.preventDefault();
  event.stopPropagation();
  target.focus();
}

function keepInputFocus(event: PointerEvent) {
  if (event.currentTarget.ownerDocument.activeElement instanceof HTMLInputElement) event.preventDefault();
}

export default function FrameAspectMenu({ target = "frame", size, locked, disabled, onResize, onLock }: {
  target?: "frame" | "slide";
  size: FrameSize;
  locked: boolean;
  disabled?: boolean;
  onResize: (size: FrameSize) => void;
  onLock: (locked: boolean) => void;
}) {
  const subject = target === "slide" ? "слайда" : "фрейма";
  const label = "Пропорции " + subject;
  const limits = target === "slide" ? slideLimits : FRAME_SIZE_LIMITS;
  const current = currentFramePreset(size);
  const width = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<{ field: keyof FrameSize; value: string }>();
  const pending = useRef(false);
  const entered = Number(draft?.value);
  const valid = entered >= limits.min && entered <= limits.max;

  function resize(next: FrameSize) {
    if (next.width !== size.width || next.height !== size.height) onResize(next);
  }
  function finish(apply: boolean) {
    // Radix can dismiss the portal before blur, or both can fire in one gesture.
    if (!pending.current) return;
    pending.current = false;
    setDraft(undefined);
    if (!apply || disabled || !draft || !valid || entered === Math.round(size[draft.field])) return;
    resize(editFrameSize(size, draft.field, entered, locked, limits));
  }

  return (
    <Menu.Root modal={false} onOpenChange={open => { if (!open) finish(true); }}>
      <Menu.Trigger className="frame-aspect-trigger" disabled={disabled}
        aria-label={label} aria-description={current.label}
        title={disabled && target === "frame" ? "Размер фрейма зависит от расположения блоков" : label + " · " + current.label}>
        {current.label}
        <CaretDown size={10} weight="bold" aria-hidden="true" />
      </Menu.Trigger>
      <TextFormatMenu aria-label={label} onKeyDownCapture={navigate} onEscapeKeyDown={() => finish(false)}>
        <Menu.RadioGroup className="frame-aspect-presets" value={current.id}>
          {FRAME_PRESETS.map((preset, index) => (
            <Fragment key={preset.id}>
              {index === 6 && <Menu.Separator className="frame-aspect-divider" />}
              <Menu.RadioItem value={preset.id} textValue={preset.label} aria-label={preset.label} disabled={disabled}
                onPointerMove={keepInputFocus} onPointerLeave={keepInputFocus}
                onSelect={event => {
                  if (preset.id === "custom") {
                    event.preventDefault();
                    if (locked) onLock(false);
                    width.current?.focus();
                    width.current?.select();
                  } else if (preset.id !== current.id) resize(framePresetSize(size, preset, limits));
                }}>
                <PresetIcon preset={preset} />
                {preset.label}
              </Menu.RadioItem>
            </Fragment>
          ))}
        </Menu.RadioGroup>
        <Menu.Separator className="frame-aspect-divider" />
        <div className="frame-aspect-fields" onKeyDown={event => event.stopPropagation()}>
          {fields.map(([field, short, name]) => (
            <label key={field}>
              {short}
              <input ref={field === "width" ? width : undefined} type="number" aria-label={name + " " + subject}
                min={limits.min} max={limits.max} step="any" disabled={disabled}
                value={draft?.field === field ? draft.value : Math.round(size[field])}
                aria-invalid={draft?.field === field && !valid || undefined}
                onFocus={event => event.currentTarget.select()}
                onChange={event => {
                  pending.current = true;
                  setDraft({ field, value: event.currentTarget.value });
                }}
                onBlur={() => finish(true)}
                onKeyDown={event => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    finish(true);
                    event.currentTarget.select();
                  }
                }} />
            </label>
          ))}
          <label className="frame-aspect-lock">
            <input type="checkbox" checked={locked} disabled={disabled}
              onChange={event => onLock(event.currentTarget.checked)} />
            Закрепить пропорции
          </label>
        </div>
      </TextFormatMenu>
    </Menu.Root>
  );
}
