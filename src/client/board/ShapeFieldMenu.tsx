import * as Menu from "@radix-ui/react-dropdown-menu";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import "./shape-field-menu.css";

export default function ShapeFieldMenu({
  label, description, trigger, triggerClassName, disabled, open, onOpen, onClose,
  contentRef, container, controlsClassName = "shape-field-controls", onReturnToEditor, children,
}: {
  label: string;
  description: string;
  trigger: ReactNode;
  triggerClassName?: string;
  disabled?: boolean;
  open?: boolean;
  onOpen?: () => void;
  onClose?: (cancelled: boolean) => void;
  contentRef?: RefObject<HTMLDivElement | null>;
  container?: HTMLElement | null;
  controlsClassName?: string;
  onReturnToEditor?: () => void;
  children: ReactNode;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const closeKey = useRef<"Enter" | "Escape" | null>(null);
  function changeOpen(next: boolean) {
    if (open === undefined) setLocalOpen(next);
    if (next) {
      closeKey.current = null;
      onOpen?.();
    } else onClose?.(closeKey.current === "Escape");
  }
  return (
    <Menu.Root modal={false} open={open ?? localOpen} onOpenChange={changeOpen}>
      <Menu.Trigger
        disabled={disabled}
        className={triggerClassName ?? "board-text-format-action"}
        title={`${label} · ${description}`}
        aria-label={label}
        aria-description={description}
      >
        {trigger}
      </Menu.Trigger>
      <Menu.Portal container={container}>
        <Menu.Content
          ref={contentRef}
          className="shape-field-menu menu-surface nodrag nopan nowheel nokey"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          updatePositionStrategy="always"
          hideWhenDetached
          onFocus={event => {
            if (event.target !== event.currentTarget) return;
            const first = event.currentTarget.querySelector<HTMLInputElement>('input:is([type="number"],[type="text"]):enabled')
              ?? event.currentTarget.querySelector<HTMLButtonElement>("button:enabled");
            first?.focus({ preventScroll: true });
          }}
          onEscapeKeyDown={() => { closeKey.current = "Escape"; }}
          onCloseAutoFocus={event => {
            if (closeKey.current && onReturnToEditor) {
              event.preventDefault();
              onReturnToEditor();
            } else if (open !== undefined && !closeKey.current) {
              // A sibling menu or the canvas may already own the focus.
              event.preventDefault();
            }
            closeKey.current = null;
          }}
        >
          <div
            className={controlsClassName}
            onFocus={event => {
              if (event.target instanceof HTMLInputElement && (event.target.type === "number" || event.target.type === "text") &&
                  event.currentTarget.contains(event.target))
                event.target.select();
            }}
            onKeyDownCapture={event => {
              // The color trigger stops bubbling. Leave its portalled dialog to manage its own focus.
              if (event.key !== "Tab" || !event.currentTarget.contains(event.target as Node)) return;
              event.preventDefault();
              event.stopPropagation();
              const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("input:enabled,button:enabled")];
              const index = controls.indexOf(event.target as HTMLElement);
              controls[(index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
            }}
            onKeyDown={event => {
              event.stopPropagation();
              if (event.key === "Enter" && !event.nativeEvent.isComposing &&
                  event.target instanceof HTMLInputElement && event.currentTarget.contains(event.target)) {
                event.preventDefault();
                closeKey.current = "Enter";
                changeOpen(false);
              }
            }}
          >
            {children}
          </div>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
