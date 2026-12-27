import * as Menu from "@radix-ui/react-dropdown-menu";
import { useRef, useState, type ReactNode } from "react";
import "./shape-field-menu.css";

export default function ShapeFieldMenu({
  label, description, trigger, triggerClassName, onOpen, onReturnToEditor, children,
}: {
  label: string;
  description: string;
  trigger: ReactNode;
  triggerClassName?: string;
  onOpen?: () => void;
  onReturnToEditor?: () => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const restore = useRef(false);
  return (
    <Menu.Root modal={false} open={open} onOpenChange={next => {
      if (next) onOpen?.();
      setOpen(next);
    }}>
      <Menu.Trigger
        className={triggerClassName ?? "board-text-format-action"}
        title={`${label} · ${description}`}
        aria-label={label}
        aria-description={description}
      >
        {trigger}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="shape-field-menu menu-surface nodrag nopan nowheel nokey"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          updatePositionStrategy="always"
          hideWhenDetached
          onFocus={event => {
            if (event.target === event.currentTarget)
              event.currentTarget.querySelector("input")?.focus({ preventScroll: true });
          }}
          onEscapeKeyDown={() => { restore.current = true; }}
          onCloseAutoFocus={event => {
            if (restore.current && onReturnToEditor) {
              event.preventDefault();
              onReturnToEditor();
            }
            restore.current = false;
          }}
        >
          <div
            className="shape-field-controls"
            onFocus={event => {
              if (event.target instanceof HTMLInputElement && event.currentTarget.contains(event.target))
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
              if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
                event.preventDefault();
                restore.current = true;
                setOpen(false);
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
