import { describe, expect, it } from "vitest";
import { Position } from "@xyflow/react";
import {
  edgeBendPoint,
  edgeGeometry,
} from "../src/client/board/edge-appearance";
import { documentEdgeGeometry } from "../src/client/board/edge-geometry";
import { angularRoute } from "../src/client/board/edge-routing";

const geometry = {
  sourceX: 0,
  sourceY: 0,
  targetX: 200,
  targetY: 100,
  sourcePosition: Position.Right,
  targetPosition: Position.Left,
};
describe("manual arrow bends", () => {
  it("only simplifies automatic cubics with aligned, inward-facing handles", () => {
    const horizontal = { ...geometry, targetY: 0 };
    const vertical = { ...geometry, targetX: 0, sourcePosition: Position.Bottom, targetPosition: Position.Top };
    for (const props of [horizontal, vertical]) {
      const back = { ...props, sourcePosition: props.targetPosition, targetPosition: props.sourcePosition };
      const reversed = { ...back, sourceX: props.targetX, sourceY: props.targetY, targetX: 0, targetY: 0 };
      for (const line of [props, reversed])
        expect(edgeGeometry(line, { path: "bezier" })).toEqual(edgeGeometry(line, { path: "straight" }));
      expect(edgeGeometry(back, { path: "bezier" })[0]).toContain("C");
      expect(edgeGeometry(props, { path: "bezier" }, { x: 30, y: 30 })[0]).toContain("C");
    }
    expect(edgeGeometry(geometry, { path: "bezier" })[0]).toContain("C");
  });

  it("moves the central segment between facing blocks without extra corners", () => {
    const wide = { ...geometry, targetX: 600 };
    expect(edgeBendPoint(wide)).toEqual({ x: 300, y: 50 });
    const [path] = edgeGeometry(wide, {}, { x: 70, y: 12 });
    expect(path.match(/Q/g)).toHaveLength(2);
    expect(path).toContain("Q370,0");
    expect(path).toContain("Q370,100");
  });
  it("keeps the minimum turns for vertical, same-side and mixed handles", () => {
    const turns = (
      sourcePosition: Position,
      targetPosition: Position,
      x: number,
      y: number,
    ) =>
      edgeGeometry(
        { ...geometry, sourcePosition, targetPosition },
        {},
        { x, y },
      )[0].match(/Q/g)?.length;
    expect(turns(Position.Bottom, Position.Top, 25, -10)).toBe(2);
    expect(turns(Position.Right, Position.Right, 155, 10)).toBe(2);
    expect(turns(Position.Right, Position.Top, -40, 20)).toBe(3);
  });
  it("uses a single detour around an aligned pair of blocks", () => {
    const [path] = edgeGeometry(
      { ...geometry, targetY: 0 },
      {},
      { x: 0, y: 60 },
    );
    expect(path.match(/Q/g)).toHaveLength(4);
    expect(path).toContain(",60");
  });
  it("avoids backtracking when the gap is narrower than two default offsets", () => {
    const [path] = edgeGeometry({ ...geometry, targetX: 24 });
    expect(path.match(/Q/g)).toHaveLength(2);
    expect(path).toContain("Q12,0");
    expect(path).toContain("Q12,100");
  });
  it("handles coinciding free endpoints with finite coordinates", () => {
    const coinciding = { ...geometry, targetX: 0, targetY: 0 };
    expect(edgeBendPoint(coinciding)).toEqual({ x: 0, y: 0 });
    expect(edgeGeometry(coinciding, {}, { x: 0, y: 0 })[0]).not.toMatch(
      /NaN|Infinity|undefined/,
    );
  });
  it("rotates the anchor and outgoing direction with text before the canvas measures it", () => {
    const edge = { id: "e", source: "text", targetPoint: { x: 900, y: 900 } };
    const geometry = documentEdgeGeometry(edge, [{
      id: "text", type: "artifact", position: { x: 100, y: 100 },
      width: 200, height: 40, data: { kind: "text", title: "", rotation: 90 },
    }]);
    expect(geometry).toMatchObject({ sourceX: 200, sourceY: 220, sourcePosition: Position.Bottom });
  });
  it("uses document coordinates for navigation to bent connections and slide export", () => {
    const edge = {
      id: "e",
      source: "block",
      targetPoint: { x: 2000, y: 1200 },
      bend: { x: -40, y: 360 },
    };
    const input = documentEdgeGeometry(edge, [
      {
        id: "block",
        type: "artifact",
        position: { x: 1000, y: 900 },
        width: 200,
        height: 100,
        data: { kind: "note", title: "Заметка" },
      },
    ]);
    expect(input).toMatchObject({
      sourceX: 1200,
      sourceY: 950,
      targetX: 2000,
      targetY: 1200,
    });
    expect(edgeBendPoint(input!, {}, edge.bend)).toEqual({ x: 1560, y: 1435 });
  });
  it("anchors connectors on curved shapes before the canvas measures their handles", () => {
    const edge = {
      id: "e", source: "person", sourceHandle: "left" as const,
      target: "document", targetHandle: "bottom" as const,
    };
    const geometry = documentEdgeGeometry(edge, [
      {
        id: "person", type: "artifact", position: { x: 100, y: 200 }, width: 100, height: 100,
        data: { kind: "shape", title: "", shape: { type: "person" } },
      },
      {
        id: "document", type: "artifact", position: { x: 300, y: 200 }, width: 100, height: 100,
        data: { kind: "shape", title: "", shape: { type: "document", rotation: 90 } },
      },
    ]);
    expect(geometry).toMatchObject({ sourceX: 100, sourceY: 288, targetX: 310, targetY: 250 });
  });
  it("keeps a waypoint outside the blocks without folding the route back across itself", () => {
    const from = Position.Left;
    const bend = { x: -55, y: 200 };
    const { points } = angularRoute(
      { ...geometry, sourcePosition: from, targetPosition: from },
      bend,
    );
    expect(points).toHaveLength(6);
    expect(points[1].x).toBe(bend.x);
    expect(points[2]).toEqual(bend);
    expect(points.at(-2)!.x).toBeGreaterThan(bend.x);
  });
  it("moves the midpoint of a cubic curve through the requested waypoint", () => {
    const [path] = edgeGeometry(geometry, { path: "bezier" }, { x: 0, y: 60 });
    const n = path.match(/[-+]?(?:\d*\.)?\d+(?:e[-+]?\d+)?/gi)!.map(Number);
    expect(n[0]).toBe(0);
    expect(n[1]).toBe(0);
    expect(n[6]).toBe(200);
    expect(n[7]).toBe(100);
    expect((n[0] + 3 * n[2] + 3 * n[4] + n[6]) / 8).toBeCloseTo(100);
    expect((n[1] + 3 * n[3] + 3 * n[5] + n[7]) / 8).toBeCloseTo(110);
  });
  it("keeps a bend relative to the endpoint midpoint during translation and resize", () => {
    expect(
      edgeBendPoint(geometry, { path: "bezier" }, { x: 20, y: 40 }),
    ).toEqual({ x: 120, y: 90 });
    expect(
      edgeBendPoint(
        { ...geometry, sourceX: 10, sourceY: 20, targetX: 210, targetY: 120 },
        { path: "bezier" },
        { x: 20, y: 40 },
      ),
    ).toEqual({ x: 130, y: 110 });
    expect(
      edgeBendPoint(
        { ...geometry, targetX: 300 },
        { path: "bezier" },
        { x: 20, y: 40 },
      ),
    ).toEqual({ x: 170, y: 90 });
  });
  it.each(
    Object.values(Position).flatMap((sourcePosition) =>
      Object.values(Position).map(
        (targetPosition) => [sourcePosition, targetPosition] as const,
      ),
    ),
  )(
    "deforms angular routes continuously for %s → %s",
    (sourcePosition, targetPosition) => {
      const inputs = { ...geometry, sourcePosition, targetPosition };
      const initial = edgeGeometry(inputs, { path: "smoothstep" })[0];
      const anchor = edgeBendPoint(inputs, { path: "smoothstep" });
      const unchanged = { x: anchor.x - 100, y: anchor.y - 50 };
      expect(edgeGeometry(inputs, { path: "smoothstep" }, unchanged)[0]).toBe(
        initial,
      );
      const moved = edgeGeometry(
        inputs,
        { path: "smoothstep" },
        { x: unchanged.x + 40, y: unchanged.y + 40 },
      )[0];
      expect(moved).not.toBe(initial);
      expect(moved).not.toMatch(/NaN|Infinity|C/);
    },
  );
});
