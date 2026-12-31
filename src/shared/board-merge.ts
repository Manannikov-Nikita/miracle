import { jsonValuesEqual as boardValuesEqual } from "./json-values.js";
import { frameMembershipError } from "./board-frames.js";
import type { BoardDocument } from "./types.js";
import { boardKind, PRESENTATION_MAX_SLIDES } from "./presentation.js";

export type BoardMergeConflict = {
  kind: "node" | "edge" | "slide" | "document";
  id: string;
};
export type BoardMergeResult = {
  document: BoardDocument;
  conflicts: BoardMergeConflict[];
};

export { boardValuesEqual };

type Entity = { id: string };
type SlideEntity = Entity & { slideId?: string };

function groupBySlide<T extends SlideEntity>(items: T[]) {
  const groups = new Map<string | undefined, T[]>();
  for (const item of items) {
    const group = groups.get(item.slideId);
    if (group) group.push(item);
    else groups.set(item.slideId, [item]);
  }
  return groups;
}

function reordered<T extends Entity>(base: T[], next: T[]): string[] {
  const beforeIds = new Set(base.map((item) => item.id)),
    afterIds = new Set(next.map((item) => item.id));
  const before = base.filter((item) => afterIds.has(item.id));
  const after = next.filter((item) => beforeIds.has(item.id));
  return before
    .filter((item, index) => item.id !== after[index]?.id)
    .map((item) => item.id);
}

function changedValues<T extends Entity>(base: T[], next: T[]): string[] {
  const before = new Map(base.map((item) => [item.id, item]));
  const after = new Map(next.map((item) => [item.id, item]));
  return [...new Set([...before.keys(), ...after.keys()])].filter(
    (id) => !boardValuesEqual(before.get(id), after.get(id)),
  );
}

function changed<T extends SlideEntity>(
  base: T[],
  next: T[],
  perSlide: boolean,
): string[] {
  const ids = new Set(changedValues(base, next));
  if (perSlide) {
    const nextGroups = groupBySlide(next);
    for (const [slideId, before] of groupBySlide(base))
      for (const id of reordered(before, nextGroups.get(slideId) ?? []))
        ids.add(id);
  } else {
    for (const id of reordered(base, next)) ids.add(id);
  }
  return [...ids];
}

export type BoardChangedEntities = {
  nodeIds: string[];
  edgeIds: string[];
  slideIds?: string[];
  slidesStructureChanged?: boolean;
};

export function boardChangedEntities(
  base: BoardDocument,
  next: BoardDocument,
): BoardChangedEntities {
  const before = base.slides ?? [];
  const after = next.slides ?? [];
  const beforeIds = new Set(before.map((slide) => slide.id));
  const perSlide = boardKind(base) === "presentation";
  return {
    nodeIds: changed(base.nodes, next.nodes, perSlide),
    edgeIds: changed(base.edges, next.edges, perSlide),
    ...(base.slides || next.slides
      ? {
          // Added slides need a board claim; existing slide metadata and
          // deletions also require the corresponding slide claim.
          slideIds: changedValues(before, after).filter((id) =>
            beforeIds.has(id),
          ),
          slidesStructureChanged: !boardValuesEqual(
            before.map((slide) => slide.id),
            after.map((slide) => slide.id),
          ),
        }
      : {}),
  };
}

function hasChangedSlideChildren(
  base: BoardDocument,
  next: BoardDocument,
  slideId: string,
) {
  function hasChange<T extends Entity & { slideId?: string }>(
    before: T[],
    after: T[],
  ) {
    const previous = new Map(before.map((item) => [item.id, item]));
    return (
      after.some((item) => {
        const old = previous.get(item.id);
        return (
          (old?.slideId === slideId || item.slideId === slideId) &&
          !boardValuesEqual(old, item)
        );
      }) ||
      reordered(
        before.filter((item) => item.slideId === slideId),
        after.filter((item) => item.slideId === slideId),
      ).length > 0
    );
  }
  return hasChange(base.nodes, next.nodes) || hasChange(base.edges, next.edges);
}

/** Place additions relative to surviving neighbors without disturbing the chosen draw order. */
function ordered<T extends Entity>(
  values: Map<string, T>,
  primary: T[],
  secondary: T[],
): T[] {
  // IDs are unique in each document. Group a whole run of additions by
  // its next surviving neighbor instead of searching ahead for each one.
  const anchors = new Set(primary.map((item) => item.id));
  const before = new Map<string, T[]>();
  let pending: T[] = [];
  for (const { id } of secondary) {
    const item = values.get(id);
    if (!item) continue;
    if (!anchors.has(id)) pending.push(item);
    else if (pending.length) {
      before.set(id, pending);
      pending = [];
    }
  }
  const result: T[] = [];
  for (const { id } of primary) {
    const item = values.get(id);
    if (!item) continue;
    const additions = before.get(id);
    if (additions) result.push(...additions);
    result.push(item);
  }
  result.push(...pending);
  if (result.length < values.size) {
    const placed = new Set(result.map((item) => item.id));
    for (const [id, item] of values) if (!placed.has(id)) result.push(item);
  }
  return result;
}

/** Three-way entity merge. Conflicts retain the remote value; callers must surface/preserve local drafts. */
export function mergeBoardDocuments(
  base: BoardDocument,
  local: BoardDocument,
  remote: BoardDocument,
): BoardMergeResult {
  const conflicts: BoardMergeConflict[] = [];
  const conflict = (kind: BoardMergeConflict["kind"], id: string) => {
    if (!conflicts.some((item) => item.kind === kind && item.id === id))
      conflicts.push({ kind, id });
  };
  if (
    boardKind(base) !== boardKind(local) ||
    boardKind(base) !== boardKind(remote)
  ) {
    conflict("document", "kind");
    return { document: remote, conflicts };
  }
  function mergeOrder<T extends Entity>(
    values: Map<string, T>,
    before: T[],
    left: T[],
    right: T[],
    kind: "node" | "edge" | "slide",
  ): T[] {
    const localReorder = reordered(before, left).length > 0;
    const remoteReorder = reordered(before, right).length > 0;
    if (localReorder && remoteReorder) {
      const localIds = new Set(left.map((item) => item.id));
      const remoteIds = new Set(right.map((item) => item.id));
      const common = new Set(
        before
          .filter((item) => localIds.has(item.id) && remoteIds.has(item.id))
          .map((item) => item.id),
      );
      if (
        !boardValuesEqual(
          left.filter((item) => common.has(item.id)).map((item) => item.id),
          right.filter((item) => common.has(item.id)).map((item) => item.id),
        )
      ) {
        conflict("document", `${kind}s.order`);
      }
    }
    return localReorder && !remoteReorder
      ? ordered(values, left, right)
      : ordered(values, right, left);
  }
  const presentation = boardKind(base) === "presentation";
  function merge<T extends SlideEntity>(
    before: T[],
    left: T[],
    right: T[],
    kind: "node" | "edge" | "slide",
  ): T[] {
    const b = new Map(before.map((item) => [item.id, item]));
    const l = new Map(left.map((item) => [item.id, item]));
    const r = new Map(right.map((item) => [item.id, item]));
    const values = new Map<string, T>();
    for (const id of new Set([...b.keys(), ...l.keys(), ...r.keys()])) {
      const original = b.get(id),
        wanted = l.get(id),
        current = r.get(id);
      let value: T | undefined;
      if (boardValuesEqual(wanted, original)) value = current;
      else if (
        boardValuesEqual(current, original) ||
        boardValuesEqual(wanted, current)
      )
        value = wanted;
      else {
        conflict(kind, id);
        value = current;
      }
      if (value) values.set(id, value);
    }
    if (!presentation || kind === "slide")
      return mergeOrder(values, before, left, right, kind);

    const beforeGroups = groupBySlide(before);
    const leftGroups = groupBySlide(left);
    const rightGroups = groupBySlide(right);
    const orders = new Map<string | undefined, T[]>();
    for (const [slideId, items] of groupBySlide([...values.values()])) {
      const order = mergeOrder(
        new Map(items.map((item) => [item.id, item])),
        beforeGroups.get(slideId) ?? [],
        leftGroups.get(slideId) ?? [],
        rightGroups.get(slideId) ?? [],
        kind,
      );
      orders.set(slideId, order.reverse());
    }
    // Keep the persisted interleaving of slides. Only the order within a
    // slide affects its draw order, so fill each slot from that slide's order.
    return ordered(values, right, left).map((item) =>
      orders.get(item.slideId)!.pop()!,
    );
  }
  let slides: BoardDocument["slides"];
  if (presentation) {
    const before = base.slides ?? [];
    const left = local.slides ?? [];
    const right = remote.slides ?? [];
    const l = new Map(left.map((slide) => [slide.id, slide]));
    const r = new Map(right.map((slide) => [slide.id, slide]));
    // A slide deletion also removes every child. In a delete/edit race retain
    // the persisted document as a whole, including children the delete did
    // not know about. The caller can keep the local draft for recovery.
    for (const slide of before) {
      const localSlide = l.get(slide.id);
      const remoteSlide = r.get(slide.id);
      if (
        (!localSlide &&
          remoteSlide &&
          (!boardValuesEqual(slide, remoteSlide) ||
            hasChangedSlideChildren(base, remote, slide.id))) ||
        (!remoteSlide &&
          localSlide &&
          (!boardValuesEqual(slide, localSlide) ||
            hasChangedSlideChildren(base, local, slide.id)))
      )
        conflict("slide", slide.id);
    }
    if (conflicts.length) return { document: remote, conflicts };
    slides = merge(before, left, right, "slide");
    if (!slides.length || slides.length > PRESENTATION_MAX_SLIDES) {
      conflict("document", "slides.order");
      return { document: remote, conflicts };
    }
  }
  let nodes = merge(base.nodes, local.nodes, remote.nodes, "node");
  let edges = merge(base.edges, local.edges, remote.edges, "edge");
  const nodeMap = new Map(nodes.map((item) => [item.id, item]));
  const remoteNodes = new Map(remote.nodes.map((item) => [item.id, item]));
  const remoteEdges = new Map(remote.edges.map((item) => [item.id, item]));
  // A deletion cannot erase a concurrently created/changed relationship. Keep the server graph coherent.
  edges = edges.flatMap((edge) => {
    const missing = [edge.source, edge.target].filter(
      (id): id is string => !!id && !nodeMap.has(id),
    );
    if (!missing.length) return [edge];
    if (
      boardValuesEqual(edge, remoteEdges.get(edge.id)) &&
      missing.every((id) => remoteNodes.has(id))
    ) {
      for (const id of missing) {
        conflict("node", id);
        nodeMap.set(id, remoteNodes.get(id)!);
      }
      return [edge];
    }
    conflict("edge", edge.id);
    const fallback = remoteEdges.get(edge.id);
    if (!fallback) return [];
    for (const id of [fallback.source, fallback.target]) {
      if (id && !nodeMap.has(id) && remoteNodes.has(id)) {
        conflict("node", id);
        nodeMap.set(id, remoteNodes.get(id)!);
      }
    }
    return [fallback];
  });
  nodes = ordered(nodeMap, nodes, remote.nodes);
  const references = new Set(nodes.map(n => n.data.linkedTableId));
  for (const n of nodes) {
    const id = n.data.linkedTableId;
    const owner = id ? nodeMap.get(id) : undefined;
    if ((id && (!owner || owner.data.linkedTableId || !["table","result"].includes(owner.data.kind))) ||
        (n.data.sourceOnly && !references.has(n.id))) {
      conflict("node",id ?? n.id);
      return {document:remote,conflicts};
    }
  }
  if (frameMembershipError(nodes)) {
    conflict("document", "frames.membership");
    return { document: remote, conflicts };
  }
  if (slides) {
    const slideIds = new Set(slides.map((slide) => slide.id));
    const invalidMembership = [...nodes, ...edges].some(
      (item) => !item.slideId || !slideIds.has(item.slideId),
    );
    const invalidEdge = edges.some((edge) =>
      [edge.source, edge.target].some(
        (id) => id && nodeMap.get(id)?.slideId !== edge.slideId,
      ),
    );
    if (invalidMembership || invalidEdge) {
      conflict("document", "slides.membership");
      return { document: remote, conflicts };
    }
  }
  return {
    document: { ...remote, ...(slides ? { slides } : {}), nodes, edges },
    conflicts,
  };
}
