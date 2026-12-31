import { memo, useId, useMemo } from "react";
import type { Drawing } from "../../shared/drawing";
import { resolveRoleColor } from "../../shared/color-roles";
import { useRoleColors } from "../colors/role-colors";
import { nibPath, smoothPath, strokeWidth } from "./drawing-geometry";
import "./drawing.css";

export default memo(function DrawingStroke({ stroke }: { stroke: Drawing }) {
  const id = useId().replace(/:/g, "");
  const color = resolveRoleColor(stroke.color, useRoleColors());
  const width = strokeWidth(stroke);
  const dot = stroke.points.length === 1;
  const nib = stroke.brush === "pen" || stroke.brush === "brush";
  const line = useMemo(() => smoothPath(stroke.points), [stroke.points]);
  const outline = useMemo(() => nib && !dot ? nibPath(stroke) : undefined, [stroke, nib, dot]);
  return (
    <svg className="board-drawing" viewBox={`0 0 ${stroke.width} ${stroke.height}`} preserveAspectRatio="none"
      aria-label="Рисунок" role="img" width="100%" height="100%" color={color} fill="none" strokeLinecap="round" strokeLinejoin="round">
      {stroke.brush === "crayon" && (
        <defs>
          <pattern id={id} width="6" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(-24)">
            <path fill="currentColor" opacity=".66" d="M0 0h3v.9H0zM4 1h2v1H4zM1 2h3v1H1zM0 4h1v1H0zM3 3h2v1H3z" />
            <path fill="currentColor" opacity=".42" d="M3 0h2v.6H3zM0 1h2v1H0zM2 3h1v2H2zM5 4h1v1H5z" />
          </pattern>
        </defs>
      )}
      {outline ? (
        <path d={outline} fill="currentColor" fillRule="nonzero" stroke="currentColor" strokeWidth={width * .11}
          opacity={stroke.brush === "brush" ? .86 : 1} />
      ) : (
        <path d={line} stroke="currentColor" strokeWidth={width}
          opacity={stroke.brush === "marker" ? .43 : stroke.brush === "crayon" ? .27 : 1} />
      )}
      {stroke.brush === "crayon" && <path d={line} stroke={`url(#${id})`} strokeWidth={width} />}
      {stroke.brush === "brush" && !dot && <path d={line} stroke="currentColor" strokeWidth={width * .11} opacity=".55" />}
      <path d={line} className="board-drawing-target" stroke="transparent" strokeWidth={Math.max(10, width)} />
    </svg>
  );
});
