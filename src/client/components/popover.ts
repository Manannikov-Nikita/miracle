/** Include open menus and option lists that Radix portals outside the panel. */
export function isInsidePopover(event: Event, panel: HTMLElement, anchor: HTMLElement | null) {
  const path = event.composedPath();
  if (path.includes(panel) || (anchor && path.includes(anchor))) return true;
  for (const trigger of panel.querySelectorAll('[aria-expanded="true"][aria-controls]')) {
    const id = trigger.getAttribute("aria-controls");
    const popup = id && panel.ownerDocument.getElementById(id);
    if (popup && path.includes(popup)) return true;
  }
  return false;
}
