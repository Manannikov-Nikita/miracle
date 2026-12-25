import { memo, useId, useMemo, type CSSProperties } from "react";
import { Cursor } from "@phosphor-icons/react";
import BoardChartPlot from "../src/client/board/BoardChartPlot";
import { documentEdgeGeometry } from "../src/client/board/edge-geometry";
import {
  edgeAppearance,
  edgeGeometry,
} from "../src/client/board/edge-appearance";
import { chartSeries } from "../src/client/board/model";
import type {
  BoardDocument,
  BoardNode,
  BoardNodeData,
} from "../src/shared/types";
import { ease } from "./data";
import { Tools } from "./Market";

// Seconds on the canvas and in the agent's progress log.
export const boardCue = {
  question: 1.57,
  comparison: 2.95,
  breakdown: 4.32,
  takeaway: 5.37,
  followUp: 6.37,
  year: 8.3,
  peak: 10.6,
  weekend: 11.25,
};
const chartStarts = [0, boardCue.comparison, boardCue.breakdown];

// The player and the interactive viewer share the same chart inputs. Keep the
// plot mounted while its parent animates, including on replay and pause.
export const ExamplePlot = memo(function ExamplePlot({
  data,
}: {
  data: BoardNodeData;
}) {
  const spec = data.chart!;
  const sheet = data.visualTable!;
  const columns = sheet.columns.map(({ id, name, type }) => ({
    id,
    name,
    type: type === "number" ? "DOUBLE" : "VARCHAR",
  }));
  const rows = sheet.rows!.map((row) =>
    columns.map((column) => row.values[column.id]),
  );
  return (
    <BoardChartPlot
      columns={columns}
      series={chartSeries(columns, rows, spec)}
      spec={spec}
      label={data.title}
      presentationBackground="#202225"
    />
  );
});

function box(node: BoardNode) {
  return {
    left: node.position.x,
    top: node.position.y,
    width: node.width,
    height: node.height,
  };
}

function ChartCard({
  node,
  time,
  start,
}: {
  node: BoardNode;
  time: number;
  start: number;
}) {
  const { data } = node;
  const yearly = data.chart?.heatmapLayout === "year";
  const enter = start === 0 ? 1 : ease(time, start, start + 0.65);
  const draw = yearly
    ? ease(time, start + 0.55, start + 3.1)
    : start === 0
      ? ease(time, -0.58, 2.04)
      : ease(time, start + 0.23, start + 1.52);
  return (
    <div
      className="build-chart"
      data-year={yearly || undefined}
      style={
        {
          ...box(node),
          background: data.chart?.surface?.color,
          opacity: enter,
          transform: `translateY(${(1 - enter) * 25}px)`,
          "--draw": draw,
        } as CSSProperties
      }
    >
      <strong style={{ fontSize: data.titleFontSize }}>{data.title}</strong>
      {data.subtitle && (
        <span style={{ fontSize: data.subtitleFontSize }}>{data.subtitle}</span>
      )}
      <ExamplePlot data={data} />
    </div>
  );
}

function layout(board: BoardDocument) {
  const { nodes, edges } = board;
  const width = Math.max(...nodes.map((node) => node.position.x + node.width!));
  const height = Math.max(
    ...nodes.map((node) => node.position.y + node.height!),
  );
  // The annual calendar sits below the weekly analysis. Frame each part
  // separately so adding it doesn't shrink the first three charts.
  const year = nodes.find((n) => n.data.chart?.heatmapLayout === "year");
  const pan = year?.position.y ?? 0;
  const firstHeight = Math.max(
    ...nodes
      .filter((n) => !year || n.position.y < pan)
      .map((n) => n.position.y + n.height!),
  );
  const scale = Math.min(
    788 / width,
    560 / Math.max(firstHeight, height - pan),
  );
  const notes = edges.map((edge) => {
    const node = nodes.find((n) => n.id === edge.source)!;
    const geometry = documentEdgeGeometry(edge, nodes)!;
    const [path] = edgeGeometry(geometry, edge.appearance, edge.bend);
    const { color, width } = edgeAppearance(edge.appearance);
    return { node, path, color, width };
  });
  return {
    width,
    height,
    scale,
    pan,
    notes,
    charts: nodes.filter((n) => n.data.view === "chart"),
    labels: nodes.filter((n) => n.data.kind === "text"),
  };
}

function Annotation({
  note,
  time,
  start,
}: {
  note: ReturnType<typeof layout>["notes"][number];
  time: number;
  start: number;
}) {
  const marker = useId();
  const { node, path, color, width } = note;
  const shape = node.data.shape!;
  const enter = ease(time, start, start + 0.7);
  const draw = ease(time, start + 0.55, start + 1.63);
  const pointer =
    ease(time, start + 0.33, start + 0.65) -
    ease(time, start + 1.64, start + 1.89);
  return (
    <>
      <div
        className="build-sticky"
        style={{
          ...box(node),
          background: shape.fill,
          color: shape.textColor,
          fontSize: shape.fontSize,
          opacity: enter,
          transform: `translateY(${(enter - 1) * 32}px) rotate(${shape.rotation}deg) scale(${0.92 + enter * 0.08})`,
        }}
      >
        {node.data.text}
      </div>
      <svg
        className="build-arrow"
        fill="none"
        stroke={color}
        strokeWidth={width}
        strokeLinecap="round"
      >
        <defs>
          <marker
            id={marker}
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto"
            strokeWidth="1.7"
          >
            <path d="M1 1L8 5L1 9" />
          </marker>
        </defs>
        <path
          d={path}
          pathLength={1}
          strokeDasharray="1"
          strokeDashoffset={1 - draw}
          opacity={draw > 0 ? 1 : 0}
          markerEnd={draw === 1 ? `url(#${marker})` : undefined}
        />
      </svg>
      {pointer > 0 && (
        <div
          className="agent-hand"
          style={{
            opacity: pointer,
            offsetPath: `path("${path}")`,
            offsetDistance: draw * 100 + "%",
            offsetRotate: "0deg",
            offsetAnchor: "3px 3px",
          }}
        >
          <Cursor weight="fill" size={23} />
          <b>Codex</b>
        </div>
      )}
    </>
  );
}

export function BoardBuild({
  board,
  time,
}: {
  board: BoardDocument;
  time: number;
}) {
  const { width, height, scale, pan, notes, charts, labels } = useMemo(
    () => layout(board),
    [board],
  );
  const offset = pan * ease(time, boardCue.year - 0.2, boardCue.year + 0.85);
  const inCalendar = (node: BoardNode) => pan > 0 && node.position.y >= pan;
  return (
    <div
      className="board-workspace market"
      style={{ backgroundPositionY: 2 - offset * scale }}
    >
      <div
        className="build-canvas"
        style={{
          width,
          height,
          left: (840 - width * scale) / 2,
          top: 24,
          transform: `scale(${scale}) translateY(${-offset}px)`,
        }}
      >
        {charts.map((node, i) => (
          <ChartCard
            key={node.id}
            node={node}
            time={time}
            start={
              inCalendar(node)
                ? boardCue.year
                : (chartStarts[i] ?? boardCue.breakdown)
            }
          />
        ))}
        {labels.map((node, i) => {
          const style = node.data.textStyle!;
          const start = inCalendar(node)
            ? boardCue.peak + (node.position.y - pan) / 400
            : boardCue.takeaway + i * 0.23;
          const enter = ease(time, start, start + 0.65);
          return (
            <div
              key={node.id}
              className="build-label"
              style={{
                ...box(node),
                fontSize: style.fontSize,
                color: style.textColor,
                fontWeight: style.bold ? 600 : 400,
                opacity: enter,
                transform: `translateY(${(1 - enter) * 15}px)`,
              }}
            >
              {node.data.text}
            </div>
          );
        })}
        {notes.map((note, i) => (
          <Annotation
            key={note.node.id}
            note={note}
            time={time}
            start={
              inCalendar(note.node)
                ? boardCue.weekend
                : i === 0
                  ? boardCue.question
                  : boardCue.followUp
            }
          />
        ))}
      </div>
      <Tools />
    </div>
  );
}
