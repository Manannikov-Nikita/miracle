import * as Menu from "@radix-ui/react-dropdown-menu";
import "./text-format-menu.css";

type Props = Pick<Menu.DropdownMenuContentProps,
  "aria-label" | "aria-orientation" | "children" | "onKeyDown" | "onKeyDownCapture" |
  "onEscapeKeyDown" | "onCloseAutoFocus"
>;

export default function TextFormatMenu({ onKeyDown, ...props }: Props) {
  return (
    <Menu.Portal>
      <Menu.Content
        {...props}
        className="text-format-menu menu-surface nodrag nopan nowheel nokey"
        align="center"
        sideOffset={9}
        collisionPadding={8}
        updatePositionStrategy="always"
        hideWhenDetached
        loop
        onKeyDown={event => {
          event.stopPropagation();
          onKeyDown?.(event);
        }}
      />
    </Menu.Portal>
  );
}
