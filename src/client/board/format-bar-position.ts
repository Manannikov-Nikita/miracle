const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

export function rotationHandleBounds(layer: HTMLElement, card: Element | null, minimap?: Element | null) {
  const handles = card ? Array.from(
    card.querySelectorAll(".shape-transform-controls [data-corner]"),
    handle => handle.getBoundingClientRect(),
  ) : [];
  const map = minimap?.getBoundingClientRect();
  layer.toggleAttribute("data-corner-over-minimap", !!map && handles.some(rect =>
    rect.left < map.right && rect.right > map.left &&
    rect.top < map.bottom && rect.bottom > map.top,
  ));
  return handles;
}

export function placeFormatBar(
  bar: HTMLElement,
  bounds: DOMRect,
  anchor: DOMRect,
  options?: { badge?: DOMRect; back?: DOMRect; handles?: readonly DOMRect[] },
): void {
  const { badge, back, handles = [] } = options ?? {};
  const { offsetWidth: width, offsetHeight: height } = bar;
  const right = bounds.width - width - 6;
  const bottom = bounds.height - height - 6;
  const besideBack = back && back.right - bounds.left + 8 <= right;
  let left = clamp(
    anchor.left - bounds.left + (anchor.width - width) / 2,
    besideBack ? back.right - bounds.left + 8 : 6,
    right,
  );
  // Regions where the bar's top-left corner would put it over a rotation handle.
  const blocked = handles.map(rect => ({
    left: rect.left - bounds.left - width - 6, right: rect.right - bounds.left + 6,
    top: rect.top - bounds.top - height - 6, bottom: rect.bottom - bounds.top + 6,
  }));
  const corners = blocked.filter(rect => left > rect.left && left < rect.right).sort((a, b) => b.top - a.top);
  const above = Math.min(anchor.top - 15, badge ? badge.top - 6 : Infinity) - bounds.top - height;
  let top = besideBack ? 2 : clamp(above, 6, bottom);
  // A rotated shape's corners can lie well beyond its painted bounds.
  for (const rect of corners)
    if (top > rect.top && top < rect.bottom) top = Math.max(6, rect.top);
  if (badge && top + bounds.top + height > badge.top && top + bounds.top < badge.bottom) {
    const before = badge.left - bounds.left - width - 6;
    const after = badge.right - bounds.left + 6;
    if (before >= 6) left = before;
    else if (after <= right) left = after;
  }
  // At the canvas ceiling try the nearest side clear of every corner.
  if (corners.some(rect => top > rect.top && top < rect.bottom)) {
    const row = blocked.filter(rect => top > rect.top && top < rect.bottom);
    const side = row.flatMap(rect => [rect.left, rect.right])
      .filter(x => x >= 6 && x <= right && !row.some(rect => x > rect.left && x < rect.right))
      .sort((a, b) => Math.abs(a - left) - Math.abs(b - left))[0];
    if (side !== undefined) left = side;
    else top = corners.map(rect => rect.bottom)
      .filter(y => y >= 6 && y <= bottom && !corners.some(rect => y > rect.top && y < rect.bottom))
      .sort((a, b) => a - b)[0] ?? top;
  }
  bar.style.left = `${left}px`;
  bar.style.top = `${top}px`;
}
