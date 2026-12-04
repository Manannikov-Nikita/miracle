export const slideTextEditEvent = "miracle:edit-slide-text";

export function requestSlideTextEdit(container: Element | null | undefined) {
  const entry = container?.querySelector("[data-slide-text]");
  return !!entry && entry.dispatchEvent(new Event(slideTextEditEvent));
}
