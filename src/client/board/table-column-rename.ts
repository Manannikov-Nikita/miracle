import {
  readTextSelection,
  restoreTextSelection,
} from "./text-editor-selection";
import "./table-column-rename.css";

function placeCaret(editor: HTMLElement, click: MouseEvent) {
  const doc = editor.ownerDocument;
  const selection = doc.getSelection();
  if (click.detail) {
    const { clientX: x, clientY: y } = click;
    const caret = doc.caretPositionFromPoint?.(x, y);
    const range = !caret && doc.caretRangeFromPoint?.(x, y);
    if (caret && editor.contains(caret.offsetNode))
      return selection?.collapse(caret.offsetNode, caret.offset);
    if (range && editor.contains(range.startContainer))
      return selection?.collapse(range.startContainer, range.startOffset);
  }
  // Keyboard activation or a click in the unused part of the header.
  selection?.collapse(editor, editor.childNodes.length);
}

const singleLine = (text: string) =>
  text.replace(/[\r\n\t]/g, " ").slice(0, 200);

// A paste can move the caret beyond the clipped lines without scrolling them.
// Only scroll the caption, accounting for the board's zoom.
function revealCaret(editor: HTMLElement) {
  const selection = editor.ownerDocument.getSelection();
  if (!selection?.isCollapsed || !editor.contains(selection.focusNode)) return;
  if (editor.scrollHeight <= editor.clientHeight) return;
  const bounds = editor.getBoundingClientRect();
  const caret = selection.getRangeAt(0).getBoundingClientRect();
  if (!bounds.height || !caret.height) return;
  const dy = Math.min(0, caret.top - bounds.top) ||
    Math.max(0, caret.bottom - bounds.bottom);
  if (dy) editor.scrollTop += dy * editor.clientHeight / bounds.height;
}

/** Edit the existing caption so the text keeps its alignment and line breaks. */
export function editTableColumnName(
  button: HTMLButtonElement,
  click: MouseEvent,
  name: string,
  rename: (name: string) => boolean,
) {
  const editor = button.querySelector("span");
  if (!editor || editor.hasAttribute("contenteditable")) return;
  const listeners = new AbortController();
  const { signal } = listeners;
  editor.classList.add("table-column-rename", "nodrag", "nopan", "nokey");
  editor.setAttribute("role", "textbox");
  editor.setAttribute("aria-label", `Название столбца ${name}`);
  editor.setAttribute("contenteditable", "plaintext-only");
  editor.setAttribute("spellcheck", "false");
  editor.tabIndex = -1;

  const finish = (commit: boolean, returnFocus: boolean) => {
    const next = singleLine(editor.textContent ?? "").trim();
    const changed = commit && next.length > 0 && next !== name;
    const saved = changed && rename(next);
    if (changed && !saved && returnFocus) {
      editor.setAttribute("aria-invalid", "true");
      return;
    }
    listeners.abort();
    editor.classList.remove("table-column-rename", "nodrag", "nopan", "nokey");
    for (const attr of [
      "role",
      "aria-label",
      "aria-invalid",
      "contenteditable",
      "spellcheck",
      "tabindex",
    ])
      editor.removeAttribute(attr);
    editor.textContent = saved ? next : name;
    editor.scrollTop = editor.scrollLeft = 0;
    if (returnFocus) button.focus({ preventScroll: true });
  };

  editor.addEventListener("blur", () => finish(true, false), { signal });
  editor.addEventListener(
    "input",
    (event) => {
      editor.removeAttribute("aria-invalid");
      if (event instanceof InputEvent && event.isComposing) return;
      const value = singleLine(editor.textContent ?? "");
      if (value !== editor.textContent) {
        const cursor = readTextSelection(editor);
        editor.textContent = value;
        if (cursor) restoreTextSelection(editor, cursor);
      }
      revealCaret(editor);
    },
    { signal },
  );
  editor.addEventListener(
    "keydown",
    (event) => {
      event.stopPropagation();
      if (
        event.isComposing ||
        (event.key !== "Escape" && event.key !== "Enter")
      )
        return;
      event.preventDefault();
      finish(event.key === "Enter", true);
    },
    { signal },
  );
  for (const type of [
    "click",
    "dblclick",
    "mousedown",
    "contextmenu",
    "copy",
    "cut",
    "paste",
  ])
    editor.addEventListener(type, (event) => event.stopPropagation(), {
      signal,
    });
  editor.focus({ preventScroll: true });
  placeCaret(editor, click);
  revealCaret(editor);
}
