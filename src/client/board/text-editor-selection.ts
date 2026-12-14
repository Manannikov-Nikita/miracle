export type TextEditorSelection = {
  start: number;
  end: number;
  backwards?: boolean;
};

export function caretAtClick(editor: HTMLElement, click: MouseEvent) {
  if (!click.detail) return;
  const doc = editor.ownerDocument;
  const { clientX: x, clientY: y } = click;
  const caret = doc.caretPositionFromPoint?.(x, y);
  if (caret && editor.contains(caret.offsetNode))
    return { node: caret.offsetNode, offset: caret.offset };
  const range = !caret && doc.caretRangeFromPoint?.(x, y);
  if (range && editor.contains(range.startContainer))
    return { node: range.startContainer, offset: range.startOffset };
}

export function editorOffset(editor: HTMLElement, node: Node, offset: number) {
  const preceding = editor.ownerDocument.createRange();
  preceding.selectNodeContents(editor);
  preceding.setEnd(node, offset);
  return preceding.toString().length;
}

export function readTextSelection(
  editor: HTMLElement,
): TextEditorSelection | undefined {
  const selection = editor.ownerDocument.getSelection();
  if (
    !selection?.anchorNode ||
    !selection.focusNode ||
    !editor.contains(selection.anchorNode) ||
    !editor.contains(selection.focusNode)
  )
    return;
  const anchor = editorOffset(
    editor,
    selection.anchorNode,
    selection.anchorOffset,
  );
  const focus = editorOffset(
    editor,
    selection.focusNode,
    selection.focusOffset,
  );
  return anchor > focus
    ? { start: focus, end: anchor, backwards: true }
    : { start: anchor, end: focus };
}

export function textSelectionRange(
  editor: HTMLElement,
  { start, end }: TextEditorSelection,
) {
  const range = editor.ownerDocument.createRange();
  const walker = editor.ownerDocument.createTreeWalker(
    editor,
    NodeFilter.SHOW_TEXT,
  );
  let length = 0;
  let foundStart = false;
  range.selectNodeContents(editor);
  range.collapse(false);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = length + (node as Text).length;
    if (!foundStart && start <= next) {
      range.setStart(node, Math.max(0, start - length));
      foundStart = true;
    }
    if (end <= next) {
      range.setEnd(node, Math.max(0, end - length));
      break;
    }
    length = next;
  }
  return range;
}

export function restoreTextSelection(
  editor: HTMLElement,
  offsets: TextEditorSelection,
) {
  const range = textSelectionRange(editor, offsets);
  const selection = editor.ownerDocument.getSelection();
  if (offsets.backwards) {
    selection?.setBaseAndExtent(
      range.endContainer,
      range.endOffset,
      range.startContainer,
      range.startOffset,
    );
  } else {
    selection?.setBaseAndExtent(
      range.startContainer,
      range.startOffset,
      range.endContainer,
      range.endOffset,
    );
  }
}
