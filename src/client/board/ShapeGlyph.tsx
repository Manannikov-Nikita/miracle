import type { SVGAttributes } from "react";
import { isRectangularShape, type ShapeKind } from "../../shared/shapes";
import {
  CYLINDER_FACE_OPACITY,
  SHAPE_CURVES,
  SHAPE_POLYGON_POINTS,
  type ShapeCurveCommand,
} from "./shape-geometry";

export function curvePath(commands: readonly ShapeCurveCommand[], width = 100, height = 100) {
  return commands.map(([op, ...coordinates]) =>
    op + coordinates.map((value, i) => value * (i % 2 ? height : width) / 100).join(" "),
  ).join(" ");
}

export function Geometry({
  type,
  ...appearance
}: SVGAttributes<SVGElement> & { type: ShapeKind }) {
  if (type === "line")
    return <line x1="5" y1="50" x2="95" y2="50" {...appearance} />;
  if (type === "ellipse")
    return <ellipse cx="50" cy="50" rx="50" ry="50" {...appearance} />;
  if (appearance.d) return <path {...appearance} />;
  if (isRectangularShape(type) || type === "pill")
    return <rect width="100" height="100" {...appearance} />;
  const curve = SHAPE_CURVES[type];
  if (curve) {
    const shaded = appearance.fill !== "transparent" && appearance.fill !== "none";
    return (
      <>
        <path d={curvePath(curve.outline)} {...appearance} />
        {curve.face && (
          <path
            d={curvePath(curve.face)}
            {...appearance}
            fill={shaded ? "#000" : "none"}
            fillOpacity={CYLINDER_FACE_OPACITY * Number(appearance.fillOpacity ?? 1)}
          />
        )}
      </>
    );
  }
  const points = SHAPE_POLYGON_POINTS[type]?.map(({ x, y }) => x + "," + y).join(" ");
  return <polygon points={points} {...appearance} />;
}

export function ShapeGlyph({
  type,
  className,
  size = 20,
}: {
  type: ShapeKind;
  className?: string;
  size?: number;
}) {
  const wide = type === "cloud" || type === "parallelogram" || type === "horizontal-cylinder";
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="-5 -5 110 110"
      aria-hidden="true"
      focusable="false"
    >
      <Geometry
        type={type}
        {...(type === "rounded-rectangle" && { rx: 16 })}
        {...(type === "pill" && { y: 16, height: 68, rx: 34 })}
        {...(wide && { transform: "translate(0 10) scale(1 0.8)" })}
        fill="none"
        stroke="currentColor"
        strokeWidth="7"
        strokeLinejoin="round"
      />
    </svg>
  );
}
