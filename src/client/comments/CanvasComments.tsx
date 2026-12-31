import type { RefObject } from "react";
import { useReactFlow, useViewport } from "@xyflow/react";
import type { Board, BoardEdge, BoardNode, PresentationSlide } from "../../shared/types";
import { commentNode, type CommentBox, type CommentTarget } from "../../shared/agent-comments";
import { useComments } from "./Comments";
import CommentOverlay, { intersects, pointBox } from "./CommentOverlay";

interface Props {
  canvas: RefObject<HTMLElement | null>;
  board: Board;
  slide?: PresentationSlide;
  slideSize: { width: number; height: number };
  nodes: BoardNode[];
  edges: BoardEdge[];
  selection: ReadonlySet<string>;
  edgeId: string | null;
  enabled: boolean;
  finish: () => void;
  restore: () => void;
}

export default function CanvasComments(props: Props) {
  const store = useComments();
  const matches = (target: CommentTarget) =>
    target.kind !== "notebook" && target.boardId === props.board.id &&
    (target.kind === "presentation" ? target.slideId : undefined) === props.slide?.id;
  if (!store || (!props.enabled && !store.entries.some(item => matches(item.note.target)) &&
      !(store.focus && matches(store.focus.note.target)))) return null;
  return <CanvasPins {...props} matches={matches} />;
}

function CanvasPins({ board, slide, slideSize, nodes, edges, selection, edgeId, enabled,
  canvas, finish, restore, matches }: Props & { matches: (target: CommentTarget) => boolean }) {
  const flow = useReactFlow();
  const { x, y, zoom } = useViewport();
  const screen = (box: CommentBox): CommentBox => ({
    x: x + box.x * zoom, y: y + box.y * zoom, width: box.width * zoom, height: box.height * zoom,
  });
  const bounds = (node: BoardNode) => {
    const rendered = flow.getNode(node.id);
    return {
      ...(rendered?.position ?? node.position),
      width: rendered?.measured?.width ?? node.width ?? 1,
      height: rendered?.measured?.height ?? node.height ?? 1,
    };
  };
  function arrowBox(id: string) {
    const area = canvas.current?.getBoundingClientRect();
    const element = canvas.current?.querySelector<SVGElement>('.react-flow__edge[data-id="' + CSS.escape(id) + '"]');
    if (!area || !element) return;
    const rect = element.getBoundingClientRect();
    return { x: (rect.left - area.left) / zoom - x / zoom, y: (rect.top - area.top) / zoom - y / zoom,
      width: Math.max(rect.width, 3) / zoom, height: Math.max(rect.height, 3) / zoom };
  }
  function target(box: CommentBox, blocks: BoardNode[], arrows: BoardEdge[]): CommentTarget {
    const first = blocks.length === 1 && !arrows.length && !box.width && !box.height ? bounds(blocks[0]) : undefined;
    const data = {
      boardId: board.id, name: board.name, box,
      nodes: blocks.slice(0, 50).map(commentNode),
      edges: arrows.slice(0, 50).map(edge => ({ id: edge.id, label: edge.label?.trim().slice(0, 160) || "Стрелка" })),
      offset: first ? { x: (box.x - first.x) / (first.width || 1), y: (box.y - first.y) / (first.height || 1) } : undefined,
    };
    return slide
      ? { kind: "presentation", ...data, slideId: slide.id, slideTitle: slide.title }
      : { kind: "board", ...data };
  }
  return <CommentOverlay
    scope={board.id}
    enabled={enabled}
    matches={matches}
    finish={finish}
    restore={restore}
    selected={() => {
      const blocks = nodes.filter(node => selection.has(node.id));
      const arrows = edges.filter(edge => edge.id === edgeId);
      const rect = blocks.length ? bounds(blocks[0]) : edgeId ? arrowBox(edgeId) : undefined;
      if (!rect) return;
      return target(pointBox(rect.x + rect.width, rect.y), blocks, arrows);
    }}
    hit={(selectionBox, free) => {
      const box = {
        x: (selectionBox.x - x) / zoom, y: (selectionBox.y - y) / zoom,
        width: selectionBox.width / zoom, height: selectionBox.height / zoom,
      };
      if (slide) {
        const right = Math.min(slideSize.width, box.x + box.width);
        const bottom = Math.min(slideSize.height, box.y + box.height);
        box.x = Math.max(box.x, 0);
        box.y = Math.max(box.y, 0);
        if (right < box.x || bottom < box.y) return;
        box.width = right - box.x;
        box.height = bottom - box.y;
      }
      if (free) return target(box, [], []);
      if (box.width || box.height) {
        const blocks = nodes.filter(node => !node.data.sourceOnly && intersects(box, bounds(node)));
        const arrows = edges.filter(edge => {
          const rect = arrowBox(edge.id);
          return rect && intersects(box, rect);
        });
        return target(box, blocks, arrows);
      }
      const root = canvas.current;
      if (root) {
        const area = root.getBoundingClientRect();
        // Let the browser hit-test real shapes, overlapping cards and the painted part of a stroke.
        for (const element of document.elementsFromPoint(area.left + selectionBox.x, area.top + selectionBox.y)) {
          if (!root.contains(element)) continue;
          const item = element.closest<HTMLElement>(".react-flow__node, .react-flow__edge");
          const id = item?.dataset.id;
          if (!id) continue;
          const node = nodes.find(n => n.id === id);
          if (node) return target(box, [node], []);
          const arrow = edges.find(e => e.id === id);
          if (arrow) return target(box, [], [arrow]);
        }
      }
      return target(box, [], []);
    }}
    project={ref => {
      if (ref.kind === "notebook") return;
      const boxes = ref.nodes.flatMap(({ id }) => {
        const node = nodes.find(item => item.id === id);
        return node ? [bounds(node)] : [];
      });
      const outlines = ref.edges.flatMap(({ id }) => arrowBox(id) ?? []);
      if (ref.box.width || ref.box.height) {
        const region = screen(ref.box);
        return { x: region.x + region.width, y: region.y, outlines: [region] };
      }
      const first = boxes[0];
      if (!first && !outlines.length && (ref.nodes.length || ref.edges.length)) return;
      const position = first && ref.offset
        ? pointBox(first.x + ref.offset.x * first.width, first.y + ref.offset.y * first.height)
        : ref.box;
      return { ...screen(position), outlines: [...boxes, ...outlines].map(screen) };
    }}
    reveal={ref => {
      if (ref.kind === "notebook" || ref.nodes.length || ref.edges.length) return;
      const box = ref.box;
      void flow.setCenter(box.x + box.width / 2, box.y + box.height / 2, { zoom: flow.getZoom() });
    }}
  />;
}
