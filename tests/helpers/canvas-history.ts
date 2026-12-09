export function pressCanvasHistory(canvas: HTMLElement, redo = false) {
  canvas.focus();
  const event = new KeyboardEvent("keydown", {
    key: redo ? "Я" : "я",
    code: "KeyZ",
    metaKey: true,
    shiftKey: redo,
    bubbles: true,
    cancelable: true,
  });
  canvas.dispatchEvent(event);
  return event;
}
