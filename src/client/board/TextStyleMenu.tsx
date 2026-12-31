import { CaretDown, CaretRight, Check, MagnifyingGlass } from "@phosphor-icons/react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { useContext, useRef, useState, type PointerEvent } from "react";
import { resolveRoleColor } from "../../shared/color-roles";
import type { TextFont, TextStyleSpec } from "../../shared/text-style";
import { useRoleColors } from "../colors/role-colors";
import { textStylesFor, useFonts } from "../font-preferences";
import { useFontChoices } from "../local-fonts";
import { BoardActions } from "./board-actions";
import { fontLabel, fontStack } from "./text-fonts";
import "./text-style-menu.css";

type StyleChange = (patch: Pick<TextStyleSpec, "fontSize" | "fontFamily" | "textColor">) => void;
type MenuKind = "style" | "size";

const sizes = [10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 44, 48, 56, 64, 72, 80, 88, 96, 112, 128, 144];
const displaySize = (value: number) => String(Number(value.toFixed(2)));
const popup = {
  className: "text-style-menu menu-surface nodrag nopan nowheel nokey",
  sideOffset: 6,
  collisionPadding: 8,
  updatePositionStrategy: "always",
  hideWhenDetached: true,
} as const;

function Selected() {
  return (
    <Menu.ItemIndicator className="text-style-check">
      <Check size={16} weight="bold" aria-hidden="true" />
    </Menu.ItemIndicator>
  );
}

function SizeChoices({ size, autoSize, choose, direct = false }: {
  size?: number;
  autoSize?: boolean;
  choose: StyleChange;
  direct?: boolean;
}) {
  const field = useRef<HTMLInputElement>(null);
  // The initial value is selected for replacement, not a filter on the list.
  const [query, setQuery] = useState<string>();
  const initial = direct && size !== undefined ? displaySize(size) : "";
  const input = (query ?? "").trim().replace(",", ".");
  const entered = Number(input);
  const valid = /^\d+(?:\.\d+)?$/.test(input) && entered >= 8 && entered <= 144;
  const options = sizes.filter(item => String(item).startsWith(input));
  if (valid && !options.includes(entered)) options.unshift(entered);
  if (!input && size !== undefined && !options.includes(size)) {
    options.push(size);
    options.sort((a, b) => a - b);
  }
  function keepInputFocus(event: PointerEvent) {
    if (field.current?.matches(":focus")) event.preventDefault();
  }
  return (
    <>
      <label className="text-size-search">
        {!direct && <MagnifyingGlass size={16} aria-hidden="true" />}
        <input
          ref={field}
          autoFocus
          inputMode="decimal"
          aria-label="Свой размер текста"
          placeholder={direct && size === undefined ? "Разные" : "Введите размер"}
          value={query ?? initial}
          onFocus={event => event.currentTarget.select()}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Escape") return;
            event.stopPropagation();
            if (event.key === "Enter") {
              event.preventDefault();
              if (valid) choose({ fontSize: entered });
              else if (query === undefined && initial) choose({ fontSize: size });
            } else if (event.key === "ArrowDown" || event.key === "Tab") {
              event.preventDefault();
              event.currentTarget.closest('[role="menu"]')
                ?.querySelector<HTMLElement>('[role="menuitemradio"]')?.focus();
            }
          }}
        />
        {direct && <span aria-hidden="true">px</span>}
      </label>
      <Menu.RadioGroup value={autoSize ? "auto" : String(size)} className="text-style-scroll">
        {autoSize !== undefined && !input && (
          <Menu.RadioItem value="auto" className="text-style-option"
            onPointerMove={keepInputFocus} onPointerLeave={keepInputFocus}
            onSelect={() => choose({ fontSize: undefined })}>
            Авто
            <Selected />
          </Menu.RadioItem>
        )}
        {options.map(fontSize => (
          <Menu.RadioItem key={fontSize} value={String(fontSize)} className="text-style-option"
            onPointerMove={keepInputFocus} onPointerLeave={keepInputFocus}
            onSelect={() => choose({ fontSize })}>
            {fontSize}
            <Selected />
          </Menu.RadioItem>
        ))}
        {!options.length && <div role="status" className="text-size-hint">Введите от 8 до 144 px</div>}
      </Menu.RadioGroup>
    </>
  );
}

function FontChoices({ family, choose }: { family?: TextFont; choose: StyleChange }) {
  const { fonts, missing } = useFontChoices(family ?? "");
  return (
    <Menu.RadioGroup value={family ?? ""} className="text-style-scroll">
      {fonts.map(({ value, fontFamily, label }) => (
        <Menu.RadioItem key={value} value={value} className="text-style-option"
          textValue={label} onSelect={() => choose({ fontFamily: value })}>
          <span className="text-style-name" style={{ fontFamily }}>
            {label}{missing && value === family && " · недоступен"}
          </span>
          <Selected />
        </Menu.RadioItem>
      ))}
    </Menu.RadioGroup>
  );
}

export default function TextStyleMenu({
  fontSize, autoSize, fontFamily, textColor, hexOnly, selection, onChange, onReturnToEditor,
}: {
  fontSize?: number;
  /** Omit for controls that only accept numeric sizes. */
  autoSize?: boolean;
  fontFamily?: TextFont;
  textColor?: string;
  /** Table cell formatting stores literal colors, unlike text blocks and runs. */
  hexOnly?: boolean;
  selection: boolean;
  onChange: StyleChange;
  onReturnToEditor?: () => void;
}) {
  const { presentation } = useContext(BoardActions);
  const colors = useRoleColors();
  const presets = textStylesFor(useFonts(), presentation).map(({ textColor, ...style }) => {
    const swatch = textColor && resolveRoleColor(textColor, colors);
    return { ...style, swatch, textColor: hexOnly ? swatch : textColor };
  });
  const matchesColor = (color?: string) => !color || color.toLowerCase() === textColor?.toLowerCase();
  const current = autoSize ? undefined : presets.find(preset => preset.fontSize === fontSize &&
    (!preset.fontFamily || preset.fontFamily === fontFamily) && matchesColor(preset.textColor));
  const [open, setOpen] = useState<{ kind: MenuKind; offset: number }>();
  const sizeTrigger = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  const label = selection ? "Стиль выделенного текста" : "Стиль текста";
  const sizeLabel = selection ? "Размер выделенного текста" : "Размер текста";
  const family = fontFamily ? fontLabel(fontFamily) : "Разные";
  const size = fontSize === undefined ? "Разные" : displaySize(fontSize);
  const sizeDescription = fontSize === undefined ? size : (autoSize ? "Авто · " : "") + size + " px";
  const description = [current?.name, sizeDescription, family].filter(Boolean).join(" · ");

  const choose: StyleChange = patch => {
    restore.current = true;
    const sizeChanged = patch.fontSize === undefined ? autoSize === false : autoSize || patch.fontSize !== fontSize;
    if (!matchesColor(patch.textColor) || ("fontSize" in patch && sizeChanged) ||
        (patch.fontFamily !== undefined && patch.fontFamily !== fontFamily)) onChange(patch);
    setOpen(undefined);
  };

  function toggle(kind: MenuKind, show: boolean) {
    if (show) {
      // Both menus start at the left edge of the compound control.
      setOpen({ kind, offset: kind === "size" ? -(sizeTrigger.current?.offsetLeft ?? 0) : 0 });
    } else {
      setOpen(active => active?.kind === kind ? undefined : active);
    }
  }

  const content: Menu.DropdownMenuContentProps = {
    ...popup,
    align: "start",
    alignOffset: open?.offset,
    loop: true,
    onKeyDown: event => event.stopPropagation(),
    onEscapeKeyDown: () => { restore.current = true; },
    onCloseAutoFocus: event => {
      // Switching between the two triggers must not steal focus from the new menu.
      if (!restore.current || onReturnToEditor) event.preventDefault();
      if (restore.current) onReturnToEditor?.();
      restore.current = false;
    },
  };

  return (
    <span className="text-style-control" role="group" aria-label="Стиль и размер текста">
      <Menu.Root modal={false} open={open?.kind === "style"} onOpenChange={show => toggle("style", show)}>
        <Menu.Trigger className="text-style-trigger" aria-label={label} aria-description={description} title={open ? undefined : label}>
          {current && <span className="text-style-name">{current.name}</span>}
          <CaretDown size={11} weight="bold" aria-hidden="true" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content {...content}>
            <Menu.RadioGroup value={current?.name ?? ""}>
              {presets.map(({ name, fontSize, fontFamily, textColor, swatch }) => (
                <Menu.RadioItem className="text-style-option" key={name}
                  value={name} textValue={name} aria-label={name + " " + fontSize}
                  aria-description={swatch}
                  onSelect={() => choose({ fontSize, ...(fontFamily && { fontFamily }), ...(textColor && { textColor }) })}>
                  <span className="text-style-name" style={{
                    fontFamily: fontFamily && fontStack(fontFamily),
                    fontSize: Math.min(19, Math.max(12, 13 + 2.3 * Math.log2(fontSize / 16))),
                  }}>{name}</span>
                  <span className="text-style-number">{fontSize}</span>
                  {swatch && <span className="text-style-swatch" style={{ backgroundColor: swatch }} aria-hidden="true" />}
                  <Selected />
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
            <Menu.Separator className="text-style-separator" />
            <Menu.Sub>
              <Menu.SubTrigger className="text-style-option" aria-label={selection ? "Шрифт выделенного текста" : "Шрифт"}>
                Шрифт <span className="text-style-number text-style-name">{family}</span>
                <CaretRight size={14} aria-hidden="true" />
              </Menu.SubTrigger>
              <Menu.Portal>
                <Menu.SubContent {...popup} loop>
                  <FontChoices family={fontFamily} choose={choose} />
                </Menu.SubContent>
              </Menu.Portal>
            </Menu.Sub>
            <Menu.Sub>
              <Menu.SubTrigger className="text-style-option">
                Свой размер
                <CaretRight size={14} aria-hidden="true" />
              </Menu.SubTrigger>
              <Menu.Portal>
                <Menu.SubContent {...popup} className={popup.className + " text-size-submenu"} loop>
                  <SizeChoices size={fontSize} autoSize={autoSize} choose={choose} />
                </Menu.SubContent>
              </Menu.Portal>
            </Menu.Sub>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      <Menu.Root modal={false} open={open?.kind === "size"} onOpenChange={show => toggle("size", show)}>
        <Menu.Trigger ref={sizeTrigger} className="text-size-trigger"
          aria-label={sizeLabel} aria-description={sizeDescription} title={open ? undefined : sizeLabel}>
          {autoSize ? "Авто" : current ? size : sizeDescription}
        </Menu.Trigger>
        <Menu.Portal>
          {/* A temporarily zero-sized canvas would hide the input and drop its focus. */}
          <Menu.Content
            {...content}
            hideWhenDetached={false}
            className={popup.className + " text-size-submenu text-size-direct"}
          >
            <SizeChoices direct size={fontSize} autoSize={autoSize} choose={choose} />
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
    </span>
  );
}
