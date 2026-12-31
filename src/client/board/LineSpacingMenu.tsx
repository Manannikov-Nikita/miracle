import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check } from "@phosphor-icons/react";
import { useRef } from "react";
import { lineHeights, type TextStyleSpec } from "../../shared/text-style";
import TextFormatMenu from "./TextFormatMenu";

type LineHeight = TextStyleSpec["lineHeight"];
const title = "Межстрочный интервал";
const choices = [
  { height: undefined, label: "Авто" },
  ...lineHeights.map(height => ({
    height,
    label: Number.isInteger(height) ? height.toFixed(1) : String(height),
  })),
];

export default function LineSpacingMenu({
  value, mixed, onChange, onReturnToEditor,
}: {
  value: LineHeight;
  mixed?: boolean;
  onChange: (height: LineHeight) => void;
  onReturnToEditor?: () => void;
}) {
  const restore = useRef(false);
  const current = mixed ? "Разные" : choices.find(item => item.height === value)?.label;
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        className="board-text-format-action"
        aria-label={title}
        aria-description={current}
        title={`${title} · ${current}`}
      >
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor"
          strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 4h7M2 8h7M2 12h7M2 16h7 M15 3v14 M12 6l3-3 3 3 M12 14l3 3 3-3" />
        </svg>
      </Menu.Trigger>
      <TextFormatMenu
        aria-label={title}
        onEscapeKeyDown={() => { restore.current = true; }}
        onCloseAutoFocus={event => {
          if (restore.current && onReturnToEditor) {
            event.preventDefault();
            onReturnToEditor();
          }
          restore.current = false;
        }}
      >
        <Menu.RadioGroup value={current}>
          {choices.map(({ height, label }) => (
            <Menu.RadioItem
              key={label}
              value={label}
              aria-label={label}
              className="text-format-menu-value"
              onSelect={() => {
                restore.current = true;
                if (mixed || height !== value) onChange(height);
              }}
            >
              {label}
              <Menu.ItemIndicator>
                <Check size={15} weight="bold" aria-hidden="true" />
              </Menu.ItemIndicator>
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </TextFormatMenu>
    </Menu.Root>
  );
}
