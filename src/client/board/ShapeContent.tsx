import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type SVGAttributes,
  type SyntheticEvent,
} from "react";
import {
  isRectangularShape,
  rectangleCornerRadius,
  resolveShape,
  type ShapeKind,
  type ShapeSpec,
} from "../../shared/shapes";
import { fontFamilies } from "./text-fonts";
import { useBoardFont } from "../font-preferences";
import "./shapes.css";
import LineShapeContent from "./LineShapeContent";
import { SHAPE_POLYGON_POINTS } from "./shape-geometry";

const polygonPoints = (type: ShapeKind) =>
  SHAPE_POLYGON_POINTS[type]?.map(({ x, y }) => `${x},${y}`).join(" ");

function Geometry({
  type,
  ...appearance
}: SVGAttributes<SVGElement> & { type: ShapeKind }) {
  if (type === "line")
    return <line x1="5" y1="50" x2="95" y2="50" {...appearance} />;
  if (type === "ellipse")
    return <ellipse cx="50" cy="50" rx="50" ry="50" {...appearance} />;
  if (isRectangularShape(type))
    return <rect width="100" height="100" {...appearance} />;
  return <polygon points={polygonPoints(type)} {...appearance} />;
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
        fill="none"
        stroke="currentColor"
        strokeWidth="7"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function clipPath(type: ShapeKind, cornerRadius: number) {
  if (type === "ellipse") return "ellipse(50% 50% at 50% 50%)";
  if (isRectangularShape(type))
    return `inset(0 round ${cornerRadius}px)`;
  return `polygon(${SHAPE_POLYGON_POINTS[type]!.map(
    ({ x, y }) => `${x}% ${y}%`,
  ).join(", ")})`;
}

const stopPropagation = (event: SyntheticEvent) => event.stopPropagation();

type ShapeContentProps = {
  width: number;
  height: number;
  text: string;
  shape?: ShapeSpec;
  editable: boolean;
  active?: boolean;
  onChange: (text: string) => void;
};

export default function ShapeContent(props: ShapeContentProps) {
  return props.shape?.type === "line" ? (
    <LineShapeContent shape={props.shape} />
  ) : (
    <TextShapeContent {...props} />
  );
}

function TextShapeContent({
  width,
  height,
  text,
  shape,
  editable,
  active = false,
  onChange,
}: ShapeContentProps) {
  const fontFamily = useBoardFont("shape", shape?.fontFamily);
  const spec = { ...resolveShape(shape), fontFamily };
  const rectangular = isRectangularShape(spec.type);
  const outerRadius = rectangular
    ? rectangleCornerRadius(width, height, spec.cornerRadius)
    : 0;
  const halfStroke = spec.strokeWidth / 2;
  const silhouette = clipPath(spec.type, outerRadius);
  const workGradientId = useId();
  const [editing, setEditing] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const isEditing = editable && (editing || active);

  useLayoutEffect(() => {
    if (!editable) setEditing(false);
  }, [editable]);
  useLayoutEffect(() => {
    if (isEditing) editor.current?.focus({ preventScroll: true });
  }, [isEditing]);
  useLayoutEffect(() => {
    const input = editor.current;
    if (!isEditing || !input) return;
    const fit = () => {
      input.style.height = "0px";
      input.style.height = `${input.scrollHeight}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    if (input.parentElement) observer.observe(input.parentElement);
    return () => observer.disconnect();
  }, [isEditing, text, spec.fontSize, spec.fontFamily]);

  const textStyle: CSSProperties = {
    color: spec.textColor,
    fontSize: spec.fontSize,
    fontFamily: fontFamilies[spec.fontFamily],
    fontWeight: spec.bold ? 700 : 400,
    fontStyle: spec.italic ? "italic" : "normal",
    textDecoration: spec.underline ? "underline" : "none",
    textAlign: spec.textAlign,
    justifyContent:
      spec.verticalAlign === "top"
        ? "flex-start"
        : spec.verticalAlign === "bottom"
          ? "flex-end"
          : "center",
  };
  const dash =
    spec.strokeStyle === "dashed"
      ? `${spec.strokeWidth * 4} ${spec.strokeWidth * 2}`
      : spec.strokeStyle === "dotted"
        ? `0 ${spec.strokeWidth * 2.5}`
        : undefined;

  return (
    <div
      className={`board-shape-content board-shape-${spec.type}${isEditing ? " board-shape-editing" : ""}`}
      style={{
        opacity: spec.opacity,
        // A stroke wider than the corner has a square outer join. Clip just that case.
        clipPath:
          outerRadius > 0 && outerRadius < halfStroke ? silhouette : undefined,
      }}
      onDoubleClick={(event) => {
        if (!editable) return;
        event.stopPropagation();
        setEditing(true);
      }}
    >
      <svg
        className="board-shape-outline"
        viewBox={rectangular ? undefined : "0 0 100 100"}
        preserveAspectRatio={rectangular ? undefined : "none"}
        aria-hidden="true"
        focusable="false"
        style={{
          inset: halfStroke,
          width: `calc(100% - ${spec.strokeWidth}px)`,
          height: `calc(100% - ${spec.strokeWidth}px)`,
        }}
      >
        <defs>
          <linearGradient
            id={workGradientId}
            className="board-shape-work-gradient"
            gradientUnits="userSpaceOnUse"
            x1="0%"
            y1="50%"
            x2="100%"
            y2="50%"
            style={{ transformOrigin: "center" }}
          >
            <stop offset="0%" />
            <stop offset="50%" />
            <stop offset="80%" />
            <stop offset="100%" />
          </linearGradient>
        </defs>
        <Geometry
          type={spec.type}
          {...(rectangular && {
            width: "100%",
            height: "100%",
            rx: Math.max(0, outerRadius - halfStroke),
          })}
          fill={spec.fill}
          stroke={spec.stroke}
          style={
            {
              "--agent-shape-stroke": `url(#${workGradientId})`,
            } as CSSProperties
          }
          strokeWidth={spec.strokeWidth}
          strokeDasharray={dash}
          strokeLinecap={spec.strokeStyle === "dotted" ? "round" : "butt"}
          strokeLinejoin={rectangular ? "miter" : "round"}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div
        className="board-shape-text-clip"
        style={{ clipPath: silhouette }}
      >
        <div className="board-shape-text-area" style={textStyle}>
          {isEditing ? (
            <textarea
              ref={editor}
              className="board-shape-editor nodrag nopan nowheel nokey"
              aria-label="Текст фигуры"
              value={text}
              rows={1}
              maxLength={200000}
              onChange={(event) => {
                event.stopPropagation();
                if (editable) onChange(event.target.value);
              }}
              onBlur={() => setEditing(false)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Escape") {
                  event.preventDefault();
                  setEditing(false);
                }
              }}
              onKeyUp={stopPropagation}
              onPointerDown={stopPropagation}
              onPointerUp={stopPropagation}
              onMouseDown={stopPropagation}
              onMouseUp={stopPropagation}
              onClick={stopPropagation}
              onDoubleClick={stopPropagation}
              onCopy={stopPropagation}
              onCut={stopPropagation}
              onPaste={stopPropagation}
            />
          ) : (
            <div className="board-shape-text">{text}</div>
          )}
        </div>
      </div>
    </div>
  );
}
