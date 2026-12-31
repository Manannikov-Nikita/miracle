import { useLayoutEffect, useReducer, useRef, type RefObject } from "react";
import type { CommentBox, CommentTarget, NotebookCommentTarget } from "../../shared/agent-comments";
import { useComments } from "./Comments";
import CommentOverlay, { intersects, pointBox } from "./CommentOverlay";

interface Props {
  connectionId: string;
  path: string;
  viewport: RefObject<HTMLDivElement | null>;
  cellIds: (string | undefined)[];
  keys: string[];
  selected: number;
  enabled: boolean;
  finish: () => void;
  restore: () => void;
}

export default function NotebookComments(props: Props) {
  const store = useComments();
  const matches = (target: CommentTarget): target is NotebookCommentTarget =>
    target.kind === "notebook" && target.connectionId === props.connectionId && target.path === props.path;
  const previous = useRef(new Map<string, string>());
  useLayoutEffect(() => {
    const byKey = new Map(props.keys.map((key, index) => [key, index]));
    const before = previous.current;
    previous.current = new Map(props.cellIds.flatMap((id, i) => id ? [[id, props.keys[i]] as const] : []));
    if (!before.size || !store) return;
    store.actions.remapCells(props.connectionId, props.path, cell => {
      const key = before.get(cell.id);
      const index = key === undefined ? undefined : byKey.get(key);
      const id = index === undefined ? undefined : props.cellIds[index];
      return id && index !== undefined && (id !== cell.id || index !== cell.index) ? { id, index } : cell;
    });
  }, [store?.actions, props.cellIds, props.keys, props.connectionId, props.path]);
  if (!store || (!props.enabled && !store.entries.some(item => matches(item.note.target)) &&
      !(store.focus && matches(store.focus.note.target)))) return null;
  return <NotebookPins {...props} matches={matches} />;
}

function NotebookPins({ connectionId, path, viewport, cellIds, selected, enabled, finish, restore, matches }:
  Props & { matches: (target: CommentTarget) => boolean }) {
  const [, refresh] = useReducer(value => value + 1, 0);
  useLayoutEffect(() => {
    const root = viewport.current;
    if (!root) return;
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; refresh(); });
    };
    root.addEventListener("scroll", schedule);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : undefined;
    root.querySelectorAll(".jupyter-cell").forEach(row => observer?.observe(row));
    observer?.observe(root);
    return () => {
      root.removeEventListener("scroll", schedule);
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [viewport, cellIds.length]);

  function cellRect(index: number) {
    const root = viewport.current;
    const element = root?.querySelector<HTMLElement>('[data-cell-index="' + index + '"]');
    if (!root || !element) return;
    const area = root.getBoundingClientRect();
    const cell = element.getBoundingClientRect();
    return { x: cell.x - area.x, y: cell.y - area.y, width: cell.width, height: cell.height };
  }
  function target(box: CommentBox, indices: number[]): NotebookCommentTarget {
    const cells = indices.flatMap(index => {
      const id = cellIds[index];
      return id ? [{ index, id }] : [];
    }).slice(0, 50);
    const first = cells.length === 1 && !box.width && !box.height ? cellRect(cells[0].index) : undefined;
    return {
      kind: "notebook", connectionId, path, cells,
      box: { ...box, x: box.x + (viewport.current?.scrollLeft ?? 0), y: box.y + (viewport.current?.scrollTop ?? 0) },
      offset: first ? { x: (box.x - first.x) / (first.width || 1), y: (box.y - first.y) / (first.height || 1) } : undefined,
    };
  }
  return <CommentOverlay
    scope={connectionId + "/" + path}
    enabled={enabled}
    matches={matches}
    finish={finish}
    restore={restore}
    scroll={(dx, dy) => viewport.current?.scrollBy(dx, dy)}
    selected={() => {
      const rect = cellRect(selected);
      if (rect) return target(pointBox(rect.x + rect.width - 4, rect.y + 8), [selected]);
    }}
    hit={(box, free) => {
      const root = viewport.current;
      if (!root || free) return target(box, []);
      const area = root.getBoundingClientRect();
      if (!box.width && !box.height) {
        const elements = document.elementsFromPoint(area.x + box.x, area.y + box.y);
        const row = elements.find(item => item.matches(".jupyter-cell") && root.contains(item));
        return target(box, row ? [Number(row.getAttribute("data-cell-index"))] : []);
      }
      const indices: number[] = [];
      for (const element of root.querySelectorAll<HTMLElement>(".jupyter-cell")) {
        const rect = element.getBoundingClientRect();
        if (intersects(box, { x: rect.x - area.x, y: rect.y - area.y, width: rect.width, height: rect.height }))
          indices.push(Number(element.dataset.cellIndex));
      }
      return target(box, indices);
    }}
    project={ref => {
      const root = viewport.current;
      if (!root || ref.kind !== "notebook") return;
      const boxes = ref.cells.flatMap(cell => cellRect(cellIds.indexOf(cell.id)) ?? []);
      const box = { ...ref.box, x: ref.box.x - root.scrollLeft, y: ref.box.y - root.scrollTop };
      if (box.width || box.height) return { x: box.x + box.width, y: box.y, outlines: [box] };
      if (!boxes.length && ref.cells.length) return;
      const first = boxes[0];
      if (first && ref.offset) return {
        x: first.x + ref.offset.x * first.width, y: first.y + ref.offset.y * first.height, outlines: boxes,
      };
      return { x: box.x, y: box.y, outlines: boxes };
    }}
    reveal={ref => {
      if (ref.kind !== "notebook" || ref.cells.length || !viewport.current) return;
      viewport.current.scrollTop = Math.max(0, ref.box.y - viewport.current.clientHeight / 2);
    }}
  />;
}
