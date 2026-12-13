import { scaleLinear } from "d3-scale";
import type { ChartAxisSettings } from "../../../shared/types";

/** Data and bounds may have been normalized to avoid Float64 overflow in stacks. */
export function numericAxis(
  min: number,
  max: number,
  pixels: [number, number],
  count: number,
  settings?: ChartAxisSettings,
  unit = 1,
  nice = true,
) {
  const lower = settings?.min === undefined ? undefined : settings.min / unit;
  const upper = settings?.max === undefined ? undefined : settings.max / unit;
  const step = settings?.step === undefined ? undefined : settings.step / unit;
  let start = lower ?? min;
  let end = upper ?? max;
  if (start >= end) {
    // All values can fall outside a single user-provided bound.
    const delta = Math.max(
      step && Number.isFinite(step) ? step : 1,
      Math.abs(lower ?? upper ?? start) * 0.1,
    );
    if (upper !== undefined) start = upper - delta;
    else end = start + delta;
  }
  if (![start, end, end - start].every(Number.isFinite) || !(end > start))
    throw new Error("Слишком большой диапазон шкалы. Измените границы.");
  const axis = scaleLinear().domain([start, end]).range(pixels);
  if (nice && !step) {
    const [a, b] = axis.nice(count).domain();
    start = lower ?? a;
    end = upper ?? b;
  }
  let ticks: number[] | undefined;
  if (step && Number.isFinite(step)) {
    const raw = (end - start) / step;
    // Decimal editor values such as (0.3 - 0.2) / 0.1 land just below one.
    const intervals =
      Math.abs(raw - Math.round(raw)) < 1e-10 ? Math.round(raw) : raw;
    // Do not allocate an unbounded tick array for a tiny manual step.
    if (
      intervals <= 100 &&
      (intervals >= 1 || lower === undefined || upper === undefined)
    ) {
      const span = Math.max(1, Math.ceil(intervals)) * step;
      if (
        lower === undefined &&
        upper !== undefined &&
        Number.isFinite(end - span)
      )
        start = Math.min(start, end - span);
      else if (upper === undefined && Number.isFinite(start + span))
        end = Math.max(end, start + span);
      const n = Math.floor((end - start) / step + 1e-10);
      ticks = Array.from({ length: n + 1 }, (_, i) => {
        const value = start + i * step;
        const clean =
          Math.abs(value) < step * 1e-12 ? 0 : Number(value.toPrecision(14));
        return Math.abs(value - clean) < step * 1e-7 ? clean : value;
      });
    }
  }
  axis.domain([start, end]);
  const values = [
    ...new Set(
      (ticks ?? axis.ticks(count)).map((t) => t * unit).filter(Number.isFinite),
    ),
  ];
  const bounded = axis.copy().clamp(true);
  const margin = 4 * Number.EPSILON * Math.max(Math.abs(start), Math.abs(end));
  return {
    axis,
    bounded,
    scale: (v: number) => axis(v / unit),
    ticks: values,
    outside: (value: number) => value < start - margin || value > end + margin,
    automaticStep: settings?.step !== undefined && !ticks,
  };
}

/** Leave manual grid intervals intact while thinning only their text. */
export function labelStride(
  ticks: readonly unknown[],
  pixels: number,
  spacing: number,
) {
  if (ticks.length < 2) return 1;
  return Math.max(
    1,
    Math.ceil(((ticks.length - 1) * spacing) / Math.max(1, pixels)),
  );
}

export function axisMagnitude(
  min: number,
  max: number,
  settings?: ChartAxisSettings,
) {
  const magnitude = Math.max(
    Math.abs(min),
    Math.abs(max),
    Math.abs(settings?.min ?? 0),
    Math.abs(settings?.max ?? 0),
  );
  return magnitude > 1e290 || (magnitude > 0 && magnitude < 1e-290)
    ? magnitude
    : 1;
}
