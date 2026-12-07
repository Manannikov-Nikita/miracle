import type { ButtonHTMLAttributes } from "react";

/** Native buttons handle ordinary Enter/Space. Handle modified keys explicitly
 * because the click synthesized by a browser can omit the keyboard modifiers. */
export function fileOpenEvents(
  open: (append: boolean) => void,
): Pick<ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "onKeyDown"> {
  return {
    onClick(event) {
      if (event.detail < 2) open(event.altKey);
    },
    onKeyDown(event) {
      if (event.altKey && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) open(true);
      }
    },
  };
}
