import * as Menu from "@radix-ui/react-dropdown-menu";
import { CaretDown, Minus } from "@phosphor-icons/react";
import { useRef } from "react";
import type { TextStyleSpec } from "../../shared/text-style";
import type { textAlignments } from "./text-alignment";

type Alignment = Pick<TextStyleSpec, "textAlign" | "verticalAlign">;
const automatic = { value: "auto", label: "Авто", Icon: () => <span>Авто</span> } as const;
const mixed = { value: "mixed", label: "Разные", Icon: Minus } as const;

export default function AlignmentMenu({
  axis: { field, label, options }, value, onChange, onReturnToEditor, autoAlign,
}: {
  axis: (typeof textAlignments)[number];
  value: Alignment[keyof Alignment] | "auto";
  autoAlign?: Alignment["textAlign"] | "mixed";
  onChange: (patch: Alignment) => void;
  onReturnToEditor?: () => void;
}) {
  const choices = autoAlign ? [automatic, ...options] : options;
  const selected = value ?? "mixed";
  const direction = selected === "auto" || selected === "mixed" ? autoAlign : selected;
  const trigger = options.find(item => item.value === direction) ?? mixed;
  const description = selected === "auto" ? `Авто · ${trigger.label}` : trigger.label;
  const restore = useRef(false);
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        className="board-text-alignment"
        aria-label={label}
        aria-description={description}
        title={`${label} · ${description}`}
      >
        <trigger.Icon size={16} aria-hidden="true" />
        <CaretDown size={10} weight="bold" aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="board-text-alignment-menu menu-surface nodrag nopan nowheel nokey"
          aria-orientation="horizontal"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          updatePositionStrategy="always"
          hideWhenDetached
          loop
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
            const focused = items.indexOf(event.target as HTMLElement);
            const from = focused < 0 ? Math.max(0, choices.findIndex(item => item.value === selected)) : focused;
            const step = event.key === "ArrowRight" ? 1 : -1;
            items[(from + step + items.length) % items.length]?.focus();
          }}
          onEscapeKeyDown={() => { restore.current = true; }}
          onCloseAutoFocus={(event) => {
            if (restore.current && onReturnToEditor) {
              event.preventDefault();
              onReturnToEditor();
            }
            restore.current = false;
          }}
        >
          <Menu.RadioGroup value={selected}>
            {choices.map(({ value: alignment, label, Icon }) => (
              <Menu.RadioItem
                key={alignment}
                value={alignment}
                aria-label={label}
                title={alignment === "auto" ? "Авто · по настройкам таблицы и типу данных" : label}
                textValue={label}
                onSelect={() => {
                  restore.current = true;
                  if (alignment !== selected) onChange({ [field]: alignment === "auto" ? undefined : alignment });
                }}
              >
                <Icon size={18} aria-hidden="true" />
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
