import * as Menu from "@radix-ui/react-dropdown-menu";
import { ListBullets, ListNumbers } from "@phosphor-icons/react";
import { useRef } from "react";
import type { ListKind } from "./text-list";
import TextFormatMenu from "./TextFormatMenu";

const choices = [
  { kind: "bullet", label: "Маркированный список", Icon: ListBullets },
  { kind: "number", label: "Нумерованный список", Icon: ListNumbers },
] as const;

export default function TextListMenu({
  value, onChange, onReturnToEditor,
}: {
  value?: ListKind;
  onChange: (kind: ListKind) => void;
  onReturnToEditor?: () => void;
}) {
  const selected = choices.find(item => item.kind === value);
  const Icon = selected?.Icon ?? ListBullets;
  const applied = useRef(false);
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        className="board-text-format-action"
        aria-label="Список"
        aria-description={selected?.label}
        aria-pressed={!!selected}
        title={selected?.label ?? "Список"}
      >
        <Icon size={16} aria-hidden="true" />
      </Menu.Trigger>
      <TextFormatMenu
        aria-label="Список"
        aria-orientation="horizontal"
        onKeyDown={event => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
          const from = items.indexOf(event.target as HTMLElement);
          const next = from < 0 ? (event.key === "ArrowLeft" ? 1 : 0) : 1 - from;
          items[next]?.focus();
        }}
        onCloseAutoFocus={event => {
          // The edit restores its own adjusted offsets. On dismissal, only
          // reclaim focus if it hasn't moved to a different control.
          if (applied.current) event.preventDefault();
          else if (onReturnToEditor && document.activeElement === document.body) {
            event.preventDefault();
            onReturnToEditor();
          }
          applied.current = false;
        }}
      >
        <Menu.RadioGroup className="text-format-menu-row" value={value ?? ""}>
          {choices.map(({ kind, label, Icon }) => (
            <Menu.RadioItem
              key={kind}
              value={kind}
              aria-label={label}
              title={label}
              textValue={label}
              onSelect={() => {
                applied.current = true;
                onChange(kind);
              }}
            >
              <Icon size={20} aria-hidden="true" />
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </TextFormatMenu>
    </Menu.Root>
  );
}
