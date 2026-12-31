import * as Menu from "@radix-ui/react-dropdown-menu";
import { TextAlignJustify } from "@phosphor-icons/react";
import { useRef, type KeyboardEvent } from "react";
import type { TextStyleSpec } from "../../shared/text-style";
import { textAlignments } from "./text-alignment";
import TextFormatMenu from "./TextFormatMenu";

type Alignment = Pick<TextStyleSpec, "textAlign" | "verticalAlign">;
const mixed = { label: "Разные", Icon: TextAlignJustify };
const label = "Выравнивание текста";

// Intercept the arrows before Radix's one-dimensional roving focus handles them.
function navigate(event: KeyboardEvent<HTMLDivElement>) {
  const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
  if (!horizontal && event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(".text-format-menu-row")];
  const row = rows.findIndex(item => item.contains(event.target as Node));
  if (row < 0) return;
  const items = [...rows[row].querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  const col = items.indexOf(event.target as HTMLElement);
  if (col < 0) return;
  event.preventDefault();
  event.stopPropagation();
  const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
  if (horizontal) {
    items[(col + step + items.length) % items.length].focus();
  } else {
    const next = rows[(row + step + rows.length) % rows.length];
    const choices = next.querySelectorAll<HTMLElement>('[role="menuitemradio"]');
    (choices[col] ?? choices[0]).focus();
  }
}

export default function AlignmentMenu({
  value, onChange, onReturnToEditor, autoAlign, horizontalOnly,
}: {
  value: Alignment;
  autoAlign?: Alignment["textAlign"] | "mixed";
  horizontalOnly?: boolean;
  onChange: (patch: Alignment) => void;
  onReturnToEditor?: () => void;
}) {
  // A table selection with mixed values omits the key. An explicit undefined means Auto.
  const automatic = autoAlign && "textAlign" in value && value.textAlign === undefined;
  const direction = value.textAlign ?? autoAlign;
  const horizontal = textAlignments[0].options.find(item => item.value === direction) ?? mixed;
  const vertical = textAlignments[1].options.find(item => item.value === value.verticalAlign) ?? mixed;
  const description = [automatic && "Авто", horizontal.label, !horizontalOnly && vertical.label]
    .filter(Boolean).join(" · ");
  const restore = useRef(false);

  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        className="board-text-format-action"
        aria-label={label}
        aria-description={description}
        title={automatic ? `${label} · Авто` : label}
      >
        <horizontal.Icon size={16} aria-hidden="true" />
      </Menu.Trigger>
      <TextFormatMenu
        aria-label={label}
        onKeyDownCapture={navigate}
        onEscapeKeyDown={() => { restore.current = true; }}
        onCloseAutoFocus={(event) => {
          if (restore.current && onReturnToEditor) {
            event.preventDefault();
            onReturnToEditor();
          }
          restore.current = false;
        }}
      >
        {textAlignments.map(({ field, label, options }) => {
          if (horizontalOnly && field === "verticalAlign") return null;
          const selected = field === "textAlign" && automatic ? "auto" : value[field];
          return (
            <Menu.RadioGroup key={field} aria-label={label} value={selected ?? "mixed"}>
              {field === "textAlign" && autoAlign && (
                <div className="text-format-menu-row">
                  <Menu.RadioItem
                    value="auto"
                    aria-label="Авто"
                    title="Авто · по настройкам таблицы и типу данных"
                    onSelect={event => {
                      event.preventDefault();
                      if (!automatic) onChange({ textAlign: undefined });
                    }}
                  >
                    Авто
                  </Menu.RadioItem>
                </div>
              )}
              <div className="text-format-menu-row">
                {options.map(({ value: alignment, label, Icon }) => (
                  <Menu.RadioItem
                    key={alignment}
                    value={alignment}
                    aria-label={label}
                    title={label}
                    textValue={label}
                    onSelect={event => {
                      // Keep both axes available for the next choice.
                      event.preventDefault();
                      if (alignment !== selected) onChange({ [field]: alignment });
                    }}
                  >
                    <Icon size={20} aria-hidden="true" />
                  </Menu.RadioItem>
                ))}
              </div>
            </Menu.RadioGroup>
          );
        })}
      </TextFormatMenu>
    </Menu.Root>
  );
}
