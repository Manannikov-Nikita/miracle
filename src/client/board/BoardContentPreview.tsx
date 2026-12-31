import { memo, useContext, useSyncExternalStore, type ReactNode } from "react";
import type { StoredNotebookOutput } from "../../shared/notebook-output";
import { resolveShape, type ResolvedShape } from "../../shared/shapes";
import { isTextRunBoundary, textSegments } from "../../shared/text-runs";
import { resolveTextStyle, type TextStyleRun } from "../../shared/text-style";
import type { BoardNodeData } from "../../shared/types";
import { readFonts } from "../font-preferences";
import { CanvasCameraContext } from "./board-chart-overview";
import ImageContent from "./ImageContent";
import DrawingStroke from "./DrawingStroke";
import FunctionPlot from "./FunctionPlot";
import { LineSurface } from "./LineShapeContent";
import { ShapeSurface } from "./ShapeContent";
import { textBlockView } from "./TextBlockContent";
import { maxNoteFont, notePadding, noteSide } from "./sticky-note-fit";
import { blockFont, runAppearance, shapeTextInset, textInsets } from "./text-block-layout";
import { formattedListText } from "./text-list";
import "./BoardContentPreview.css";

type Props = { data: BoardNodeData; width: number; height: number; ink?: string };

// Bound both layout work and DOM size in the zoomed-out view.
const maxChars = 1536;
const maxRuns = 12;
const maxDetailedLines = 32;
const noSubscription = () => () => {};
const overview = () => true;

function excerpt(value: string) {
  if (value.length <= maxChars) return value;
  return value.slice(0, isTextRunBoundary(value, maxChars) ? maxChars : maxChars - 1) + "…";
}

function previewRuns(text: string, runs: TextStyleRun[] | undefined, underline: boolean) {
  if (!runs?.length) return text;
  const parts: ReactNode[] = [];
  let start = 0;
  for (const run of runs.slice(0, maxRuns)) {
    if (run.start >= text.length) break;
    if (start < run.start) parts.push(text.slice(start, run.start));
    parts.push(<span key={run.start} style={runAppearance(run, underline)}>
      {text.slice(run.start, run.end)}
    </span>);
    start = run.end;
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}

// Estimate the sticky note fit from its available area and longest word.
// No mirrors, font probes or resize subscriptions while moving the camera.
function noteMetrics({ data, width, height }: Props, text: string) {
  const side = Math.min(width, height);
  const auto = !data.textStyle?.fontSize && !data.textRuns?.slice(0, maxRuns).some(r => r.fontSize);
  const scale = auto ? side / noteSide : 1;
  const padding = auto ? notePadding * scale : Math.min(notePadding, Math.floor(side / 10));
  const w = width - 2 * padding;
  const h = height - 2 * padding;
  const spacing = data.textStyle?.lineHeight ?? 1.35;
  const longest = text.split(/\s+/).reduce((max, word) => Math.max(max, word.length), 1);
  const estimated = Math.min(
    w / (0.63 * longest),
    h / (spacing * text.split("\n").length),
    Math.sqrt(w * h / (spacing * Math.max(1, text.length) * 0.68)),
  );
  const limit = data.textStyle?.fontSize ?? maxNoteFont * scale;
  return { padding, fontSize: Math.min(limit, Math.max((auto ? 8 : 14) * scale, estimated)) };
}

// A card first mounted at low zoom can remain in preview while the user
// zooms in and pans to it. Only oversized labels need a different layout
// across that threshold. Ordinary labels keep their exact layout throughout.
function TextPreview(props: Props & { shape?: ResolvedShape }) {
  const { data, ink, shape } = props;
  const source = data.text ?? "";
  const camera = useContext(CanvasCameraContext);
  const oversized = source.length > maxChars || (data.textRuns?.length ?? 0) > maxDetailedLines ||
    source.split("\n", maxDetailedLines + 1).length > maxDetailedLines;
  const watch = oversized && data.kind !== "note" ? camera : null;
  const zoomedOut = useSyncExternalStore(watch?.subscribe ?? noSubscription,
    watch ? () => watch.snapshot().phase === "overview" : overview, overview);
  const fullText = data.kind !== "note" && !(oversized && zoomedOut);
  const text = fullText ? source : excerpt(source);
  const style = shape ?? data.textStyle;
  const note = data.kind === "note" ? noteMetrics(props, text) : undefined;
  const spec = resolveTextStyle({
    ...(note && { textAlign: "center", verticalAlign: "middle" }),
    ...style,
    fontSize: note?.fontSize ?? style?.fontSize,
    fontFamily: (shape ? data.shape : style)?.fontFamily ?? readFonts()[shape ? "shape" : "text"],
  });
  const className = "board-content-preview board-text-content" + (shape ? " board-shape-text-area" : "");
  if (fullText) {
    const formatted = formattedListText(text, data.textRuns);
    const view = textBlockView(spec, style, shape, textSegments(formatted.text, formatted.textRuns));
    return <div className={className} style={view.appearance}>{view.renderValue()}</div>;
  }
  return (
    <div
      className={className}
      style={{
        ...blockFont(spec),
        inset: shape && shapeTextInset(shape),
        color: style?.textColor ?? ink ?? (note ? "var(--note-ink, #211d1a)" : "var(--board-text)"),
        backgroundColor: data.kind === "text" ? data.textStyle?.background : undefined,
        padding: note?.padding,
        letterSpacing: note ? "-0.02em" : undefined,
        textAlign: spec.textAlign,
        textDecoration: spec.underline ? "underline" : undefined,
        justifyContent: spec.verticalAlign === "top" ? "flex-start" :
          spec.verticalAlign === "bottom" ? "flex-end" : "center",
      }}
    >
      <div className="board-text-value" style={textInsets(data.textStyle?.padding, spec.lineHeight)}>
        {previewRuns(text, data.textRuns, spec.underline)}
      </div>
    </div>
  );
}

function markdownText(value: string) {
  return excerpt(value)
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/!?\[([^\]\n]*)\]\([^\n)]*\)/g, "$1")
    .replace(/\*\*|~~/g, "");
}

function outputText(output: StoredNotebookOutput) {
  switch (output.type) {
    case "markdown": return markdownText(output.text);
    case "text": return excerpt(output.text);
    case "image": return output.image.alt ?? output.image.name;
    case "table": return output.rows.slice(0, 8)
      .map(row => row.slice(0, 6).map(cell => cell.text.slice(0, 32)).join("  ")).join("\n");
    case "plotly": {
      const title = output.figure.layout?.title;
      if (typeof title === "string") return excerpt(title);
      if (title && typeof title === "object" && "text" in title && typeof title.text === "string")
        return excerpt(title.text);
      return output.figure.data.slice(0, 4)
        .map(trace => typeof trace.name === "string" ? excerpt(trace.name) : "").filter(Boolean).join(" · ") || "Plotly";
    }
  }
}

export default memo(function BoardContentPreview(props: Props) {
  const { data, width, height, ink } = props;
  switch (data.kind) {
    case "drawing":
      return <DrawingStroke stroke={data.drawing} />;
    case "function-plot":
      return <FunctionPlot spec={data.functionPlot} width={width} height={height} ink={ink} />;
    case "shape": {
      const spec = resolveShape(data.shape, ink);
      if (spec.type === "line") return <LineSurface spec={spec} size={{ width, height }} />;
      return (
        <ShapeSurface width={width} height={height} spec={spec}>
          {data.text ? <TextPreview {...props} shape={spec} /> : null}
        </ShapeSurface>
      );
    }
    case "text":
    case "note":
      return <TextPreview {...props} />;
    case "markdown":
      return <div className="board-markdown-preview" data-heading={/^#{1,6} /.test(data.text ?? "") || undefined}>
        {markdownText(data.text ?? "")}
      </div>;
    case "image":
      return data.image ? <ImageContent key={data.image.id} image={data.image} title={data.title} size={props} lazy /> : null;
    case "result":
    case "table":
      return <div className="board-output-preview">{excerpt(data.customChart?.description || data.title || "График")}</div>;
    case "notebook-output": {
      const first = data.outputs[0];
      if (first?.type === "image")
        return <ImageContent key={first.image.id} image={first.image} title={data.title} size={props} lazy />;
      const text = data.outputs.slice(0, 3).map(outputText).join("\n");
      return <div className="board-output-preview">{excerpt(text || data.title)}</div>;
    }
    default: return null;
  }
});
