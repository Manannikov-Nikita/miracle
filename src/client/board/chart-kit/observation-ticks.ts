import type { Geometry, Sample } from "./cartesian-focus";

/** Draw a notch at each visible endpoint of a repeated category. Bin only
 * the ink, never the data used for scales, hover and keyboard inspection. */
export function observationTicks(g: Geometry, mark: Sample["mark"]) {
  if (g.stacked || mark.points.length < 2) return "";
  const bar = mark.style === "bar";
  const width = Math.min(12, (bar ? g.barWidth : g.slot) * 0.8);
  const offset = bar ? mark.offset + g.barWidth / 2 : 0;
  const counts = new Map<number, number>();
  for (const p of mark.points)
    if (p.value !== null)
      counts.set(p.category, (counts.get(p.category) ?? 0) + 1);

  const ticks = new Map<number, Map<number, { at: number; count: number }>>();
  for (const p of mark.points) {
    if (p.value === null || p.clipped || counts.get(p.category)! < 2) continue;
    let band = ticks.get(p.category);
    if (!band) ticks.set(p.category, (band = new Map()));
    const bin = Math.round(p.endPx / 3);
    const tick = band.get(bin);
    if (tick) tick.count++;
    else band.set(bin, { at: p.endPx, count: 1 });
  }
  const commands = [];
  for (const [category, band] of ticks) {
    const start = g.center(category) + offset - width / 2;
    for (const { at, count } of band.values()) {
      // Split a notch where several observations share the same pixels.
      const parts = Math.min(count, 3, Math.max(1, Math.floor(width / 4)));
      const length = (width - (parts - 1) * 2) / parts;
      for (let i = 0; i < parts; i++) {
        const cross = start + i * (length + 2);
        commands.push(
          g.horizontal
            ? `M${at} ${cross}v${length}`
            : `M${cross} ${at}h${length}`,
        );
      }
    }
  }
  return commands.join("");
}
