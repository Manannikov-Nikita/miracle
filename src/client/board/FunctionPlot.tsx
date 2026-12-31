import { scaleLinear } from "d3-scale";
import { memo } from "react";
import type { FunctionPlotSpec } from "../../shared/function-plot";
import { compilePlotFunction, functionPlotPath } from "../../shared/function-plot-math";
import { dataLabelLayout } from "./chart-kit/data-label-layout";
import "./function-plot.css";

type Props = {
  spec: FunctionPlotSpec;
  width: number;
  height: number;
  ink?: string;
};

function axis(min: number, max: number, length: number, inverted = false) {
  // When zero is offscreen, keep the axis and its scale at the nearest edge.
  const scale = scaleLinear()
    .domain([min, max])
    .range(inverted ? [length, 0] : [0, length])
    .clamp(true);
  const count = Math.max(2, Math.min(60, Math.round(length / 44)));
  return {
    zero: scale(0),
    ticks: scale.ticks(count).map(value => ({
      value,
      at: scale(value),
      label: (Math.abs(value) >= 1e6 ? value.toExponential() : String(value))
        .replace(".", ",").replace("-", "−"),
    })),
  };
}

function FunctionPlot({ spec, width, height, ink }: Props) {
  const { showGrid, showX, showY } = spec;
  const visible = spec.functions.filter(f => f.visible);
  const scale = Math.max(0.85, Math.min(1.6, width / 480, height / 300));
  const columns = Math.max(1, Math.floor(width / (135 * scale)));
  const rows = Math.min(Math.ceil(visible.length / columns), Math.floor(height / (90 * scale)));
  const legendHeight = rows * 22 * scale;
  const pad = showX || showY ? 20 : 6;
  const w = Math.max(1, width / scale - 2 * pad);
  const h = Math.max(1, (height - legendHeight) / scale - 2 * pad);
  const x = axis(spec.xMin, spec.xMax, w);
  const y = axis(spec.yMin, spec.yMax, h, true);
  const reserve = dataLabelLayout(11);
  const sharedZero = showX && spec.xMin <= 0 && spec.xMax >= 0;
  const labelsOnRight = x.zero < Math.max(...y.ticks.map(t => t.label.length)) * 7 - 8;
  const curves = visible.map(f => {
    const label = `${f.variable === "x" ? "y" : "x"} = ${f.expression}`;
    try {
      const fn = compilePlotFunction(f.expression, f.variable);
      return { ...f, label, d: functionPlotPath(fn, f.variable, spec, w, h), invalid: false };
    } catch {
      // An unfinished expression should not interrupt the other curves.
      return { ...f, label, d: "", invalid: true };
    }
  });
  const description = curves.map(f => f.label).join(", ");
  return (
    <div className="function-plot" style={{ color: ink }}>
      <svg
        role="img"
        aria-label={description ? `График функций. ${description}` : "Координатная плоскость"}
        viewBox={`${-pad} ${-pad} ${w + 2 * pad} ${h + 2 * pad}`}
      >
        {showGrid && (
          <g className="function-plot-grid">
            {x.ticks.map(t => <line key={`x${t.value}`} x1={t.at} x2={t.at} y2={h} />)}
            {y.ticks.map(t => <line key={`y${t.value}`} y1={t.at} y2={t.at} x2={w} />)}
          </g>
        )}
        {showX && (
          <g className="function-plot-axis" data-axis="x" transform={`translate(0 ${y.zero})`}>
            <path d={`M0 0 H${w + 3} m-5 -3 5 3 -5 3`} />
            <text x={w + 12} y={0}>x</text>
            {x.ticks.map(t => {
              const half = t.label.length * 3.6;
              const center = showY && Math.abs(t.at - x.zero) < half + 3
                ? x.zero + (x.zero < half + 3 ? half + 6 : -half - 6)
                : t.at;
              const left = Math.max(half - 12, Math.min(center, w + 12 - half));
              return (
                <g key={t.value}>
                  <line x1={t.at} x2={t.at} y1={-3} y2={3} />
                  {reserve(t.label, left, y.zero + 12, "middle") && (
                    <text x={left} y={12}>{t.label}</text>
                  )}
                </g>
              );
            })}
          </g>
        )}
        {showY && (
          <g className="function-plot-axis" data-axis="y" transform={`translate(${x.zero} 0)`}>
            <path d={`M0 ${h} V-3 m-3 5 3 -5 3 5`} />
            <text x={0} y={-13}>y</text>
            {y.ticks.map(t => {
              const left = labelsOnRight ? 7 : -7;
              const anchor = labelsOnRight ? "start" : "end";
              const top = showX && Math.abs(t.at - y.zero) < 8 ? y.zero - 10 : t.at;
              return (
                <g key={t.value}>
                  <line x1={-3} x2={3} y1={t.at} y2={t.at} />
                  {(!sharedZero || t.value !== 0) && reserve(t.label, x.zero + left, top, anchor) && (
                    <text x={left} y={top} textAnchor={anchor}>{t.label}</text>
                  )}
                </g>
              );
            })}
          </g>
        )}
        <svg className="function-plot-curves" width={w} height={h} overflow="hidden">
          {curves.map(f => f.d && <path key={f.id} d={f.d} stroke={f.color} />)}
        </svg>
      </svg>
      {rows > 0 && (
        <div className="function-plot-legend" aria-hidden="true"
          style={{ height: legendHeight, fontSize: 12 * scale }}>
          {curves.map(f => (
            <span key={f.id} title={f.label} data-invalid={f.invalid || undefined}
              style={{ maxWidth: `${100 / Math.ceil(curves.length / rows)}%` }}>
              <i style={{ backgroundColor: f.color }} />
              <span>{f.label}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export default memo(FunctionPlot);
