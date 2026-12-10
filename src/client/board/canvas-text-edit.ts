export const canvasTextEditEvent = "miracle:edit-canvas-text";

export function requestCanvasTextEdit(container: Element | null | undefined) {
  const entry = container?.querySelector("[data-editable-text]");
  return !!entry && entry.dispatchEvent(new Event(canvasTextEditEvent));
}
