const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

export function placeFormatBar(
  bar: HTMLElement,
  bounds: DOMRect,
  anchor: DOMRect,
  options?: { badge?: DOMRect; back?: DOMRect },
): void {
  const { badge, back } = options ?? {};
  const right = bounds.width - bar.offsetWidth - 6;
  const above = Math.min(anchor.top - 15, badge ? badge.top - 6 : Infinity);
  const besideBack = back && back.right - bounds.left + 8 <= right;
  const top = besideBack ? 2 : clamp(above - bounds.top - bar.offsetHeight, 6, bounds.height - bar.offsetHeight - 6);
  let left = clamp(
    anchor.left - bounds.left + (anchor.width - bar.offsetWidth) / 2,
    besideBack ? back.right - bounds.left + 8 : 6,
    right,
  );
  if (badge && top + bounds.top + bar.offsetHeight > badge.top && top + bounds.top < badge.bottom) {
    const before = badge.left - bounds.left - bar.offsetWidth - 6;
    const after = badge.right - bounds.left + 6;
    if (before >= 6) left = before;
    else if (after <= right) left = after;
  }
  bar.style.left = `${left}px`;
  bar.style.top = `${top}px`;
}
