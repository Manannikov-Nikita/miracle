import {
  changedFrameMembers,
  getBoardFrame,
  frameSelectionIds,
} from "../../shared/board-frames";
import type { AgentEntityWork } from "../../shared/agent-work";
import type { BoardDocument, BoardEdge } from "../../shared/types";
import {
  boardChangedEntities,
  boardValuesEqual,
} from "../../shared/board-merge";

interface BoardWorkIndex {
  nodes: ReadonlyMap<string, AgentEntityWork>;
  edges: ReadonlyMap<string, AgentEntityWork>;
  protectedNodes: ReadonlySet<string>;
}

const emptyBoardWork = {
  nodes: new Map<string, AgentEntityWork>(),
  edges: new Map<string, AgentEntityWork>(),
  protectedNodes: new Set<string>(),
};
/** Render and event-time permissions share a projection of the current locks.
 * A locked endpoint protects the edge and both endpoints from deletion,
 * including edges to nodes outside the currently visible slide. */
export function indexBoardWork(locks: AgentEntityWork[], boardId: string, edges: BoardEdge[]): BoardWorkIndex {
  if (!locks.length) return emptyBoardWork;
  const nodes = new Map<string, AgentEntityWork>();
  const lockedEdges = new Map<string, AgentEntityWork>();
  const protectedNodes = new Set<string>();
  for (const work of locks) {
    const target = work.target;
    if (!("boardId" in target) || target.boardId !== boardId) continue;
    if (target.kind === "board-node" && !nodes.has(target.id)) {
      nodes.set(target.id, work);
      protectedNodes.add(target.id);
    } else if (target.kind === "board-edge" && !lockedEdges.has(target.id)) {
      lockedEdges.set(target.id, work);
    }
  }
  if (!nodes.size && !lockedEdges.size) return emptyBoardWork;
  for (const edge of edges) {
    const work = lockedEdges.get(edge.id) ??
      (edge.source ? nodes.get(edge.source) : undefined) ??
      (edge.target ? nodes.get(edge.target) : undefined);
    if (!work) continue;
    lockedEdges.set(edge.id, work);
    if (edge.source) protectedNodes.add(edge.source);
    if (edge.target) protectedNodes.add(edge.target);
  }
  return { nodes, edges: lockedEdges, protectedNodes };
}

export function nodeWork(
  locks: AgentEntityWork[],
  boardId: string,
  id: string,
) {
  return locks.find(
    ({ target }) =>
      target.kind === "board-node" &&
      target.boardId === boardId &&
      target.id === id,
  );
}
export function edgeWork(
  locks: AgentEntityWork[],
  boardId: string,
  id: string,
  document: BoardDocument,
) {
  const direct = locks.find(
    ({ target }) =>
      target.kind === "board-edge" &&
      target.boardId === boardId &&
      target.id === id,
  );
  const edge = document.edges.find((edge) => edge.id === id);
  return (
    direct ||
    (edge?.source ? nodeWork(locks, boardId, edge.source) : undefined) ||
    (edge?.target ? nodeWork(locks, boardId, edge.target) : undefined)
  );
}
export function boardWork(
  locks: AgentEntityWork[],
  boardId: string,
  any = false,
) {
  return locks.find(
    ({ target }) =>
      (target.kind === "board" && target.id === boardId) ||
      (any && "boardId" in target && target.boardId === boardId),
  );
}

export function slideWork(
  locks: AgentEntityWork[],
  boardId: string,
  id: string,
) {
  return locks.find(
    ({ target }) =>
      target.kind === "board-slide" &&
      target.boardId === boardId &&
      target.id === id,
  );
}

export function slideDeletionWork(
  locks: AgentEntityWork[],
  boardId: string,
  id: string,
  document: BoardDocument,
) {
  return (
    boardWork(locks, boardId) ||
    slideWork(locks, boardId, id) ||
    document.nodes
      .filter((node) => node.slideId === id)
      .map((node) => nodeWork(locks, boardId, node.id))
      .find(Boolean) ||
    document.edges
      .filter((edge) => edge.slideId === id)
      .map((edge) => edgeWork(locks, boardId, edge.id, document))
      .find(Boolean)
  );
}

function sameEntityOrder<T extends { id: string }>(
  left: T[],
  right: T[],
  ids: string[],
) {
  const l = new Map(left.map((item, index) => [item.id, index]));
  const r = new Map(right.map((item, index) => [item.id, index]));
  return ids.every(
    (id) =>
      !l.has(id) ||
      !r.has(id) ||
      [...l.keys()].every(
        (other) =>
          !r.has(other) ||
          Math.sign(l.get(id)! - l.get(other)!) ===
            Math.sign(r.get(id)! - r.get(other)!),
      ),
  );
}

/** Keep protected objects at their base value; independent changes still apply. */
export function protectBoardChanges(
  boardId: string,
  base: BoardDocument,
  next: BoardDocument,
  locks: AgentEntityWork[],
) {
  const changes = boardChangedEntities(base, next);
  const nodes = new Set(
    changes.nodeIds.filter((id) => nodeWork(locks, boardId, id)),
  );
  const edges = new Set(
    changes.edgeIds.filter(
      (id) =>
        edgeWork(locks, boardId, id, base) ||
        edgeWork(locks, boardId, id, next),
    ),
  );
  // Deleting an endpoint must not delete or strand a protected arrow.
  for (const id of changes.nodeIds) {
    if (next.nodes.some((node) => node.id === id)) continue;
    for (const edge of base.edges) {
      if (
        (edge.source === id || edge.target === id) &&
        edgeWork(locks, boardId, edge.id, base)
      ) {
        nodes.add(id);
        edges.add(edge.id);
      }
    }
  }
  // Moving a frame or changing its membership is atomic with its contents.
  if (locks.length) {
    const changed = new Set(changes.nodeIds);
    const before = new Map(base.nodes.map((node) => [node.id, node]));
    const after = new Map(next.nodes.map((node) => [node.id, node]));
    const blockedGroups: Set<string>[] = [];
    for (const id of changed) {
      const old = getBoardFrame(before.get(id)?.data);
      const frame = getBoardFrame(after.get(id)?.data);
      if (!old && !frame) continue;
      const group = new Set([
        ...frameSelectionIds(base.nodes, new Set([id])),
        ...frameSelectionIds(next.nodes, new Set([id])),
      ]);
      for (const member of changedFrameMembers(old, frame))
        if (nodeWork(locks, boardId, member)) nodes.add(id);
      blockedGroups.push(group);
    }
    let previousSize = -1;
    while (previousSize !== nodes.size) {
      previousSize = nodes.size;
      for (const group of blockedGroups)
        if ([...group].some((id) => nodes.has(id)))
          for (const member of group)
            if (changed.has(member)) nodes.add(member);
    }
    for (const edge of [...base.edges, ...next.edges])
      if (
        changes.edgeIds.includes(edge.id) &&
        ((edge.source && nodes.has(edge.source)) ||
          (edge.target && nodes.has(edge.target)))
      )
        edges.add(edge.id);
  }
  const beforeSlides = base.slides ?? [];
  const nextSlides = next.slides ?? [];
  const beforeSlideIds = new Set(beforeSlides.map((slide) => slide.id));
  const nextSlideIds = new Set(nextSlides.map((slide) => slide.id));
  const structureProtected =
    !!changes.slidesStructureChanged && !!boardWork(locks, boardId);
  const slides = new Set(
    (changes.slideIds ?? []).filter((id) => slideWork(locks, boardId, id)),
  );
  for (const slide of beforeSlides) {
    if (
      nextSlideIds.has(slide.id) ||
      !slideDeletionWork(locks, boardId, slide.id, base)
    )
      continue;
    slides.add(slide.id);
    for (const node of base.nodes)
      if (node.slideId === slide.id) nodes.add(node.id);
    for (const edge of base.edges)
      if (edge.slideId === slide.id) edges.add(edge.id);
  }
  if (!nodes.size && !edges.size && !slides.size && !structureProtected)
    return next;
  const restore = <T extends { id: string }>(
    before: T[],
    after: T[],
    ids: Set<string>,
    forceOrder = false,
    protectOrder = true,
  ) => {
    const values = new Map(
      [
        ...after.filter((value) => !ids.has(value.id)),
        ...before.filter((value) => ids.has(value.id)),
      ].map((value) => [value.id, value]),
    );
    const orderProtected =
      forceOrder || (protectOrder && !sameEntityOrder(before, after, [...ids]));
    const primary = orderProtected ? before : after;
    const secondary = orderProtected ? after : before;
    const order = primary
      .map((value) => value.id)
      .filter((id) => values.has(id));
    for (let index = 0; index < secondary.length; index++) {
      const id = secondary[index].id;
      if (!values.has(id) || order.includes(id)) continue;
      const successor = secondary
        .slice(index + 1)
        .find((value) => order.includes(value.id));
      if (successor) order.splice(order.indexOf(successor.id), 0, id);
      else order.push(id);
    }
    return order.map((id) => values.get(id)!);
  };
  const restoredSlides = restore(
    beforeSlides,
    structureProtected
      ? nextSlides.filter((slide) => beforeSlideIds.has(slide.id))
      : nextSlides,
    slides,
    structureProtected,
    false,
  );
  const slideIds = new Set(restoredSlides.map((slide) => slide.id));
  const restoredNodes = restore(base.nodes, next.nodes, nodes).filter(
    (node) => !node.slideId || slideIds.has(node.slideId),
  );
  const ids = new Set(restoredNodes.map((node) => node.id));
  return {
    ...next,
    ...(next.slides ? { slides: restoredSlides } : {}),
    nodes: restoredNodes,
    edges: restore(base.edges, next.edges, edges).filter(
      (edge) =>
        (!edge.slideId || slideIds.has(edge.slideId)) &&
        (!edge.source || ids.has(edge.source)) &&
        (!edge.target || ids.has(edge.target)),
    ),
  };
}

/** An SSE echo may contain unrelated server changes and skip many revisions. */
export function containsBoardChanges(
  base: BoardDocument,
  sent: BoardDocument,
  remote: BoardDocument,
) {
  const changes = boardChangedEntities(base, sent);
  const sentSlides = sent.slides ?? [];
  const remoteSlides = remote.slides ?? [];
  const slideIds = new Set([
    ...(changes.slideIds ?? []),
    ...sentSlides
      .filter((slide) => !base.slides?.some((item) => item.id === slide.id))
      .map((slide) => slide.id),
  ]);
  return (
    (!changes.slidesStructureChanged ||
      sameEntityOrder(
        sentSlides,
        remoteSlides,
        sentSlides.map((slide) => slide.id),
      )) &&
    [...slideIds].every((id) =>
      boardValuesEqual(
        sentSlides.find((slide) => slide.id === id),
        remoteSlides.find((slide) => slide.id === id),
      ),
    ) &&
    sameEntityOrder(sent.nodes, remote.nodes, changes.nodeIds) &&
    sameEntityOrder(sent.edges, remote.edges, changes.edgeIds) &&
    changes.nodeIds.every((id) =>
      boardValuesEqual(
        sent.nodes.find((node) => node.id === id),
        remote.nodes.find((node) => node.id === id),
      ),
    ) &&
    changes.edgeIds.every((id) =>
      boardValuesEqual(
        sent.edges.find((edge) => edge.id === id),
        remote.edges.find((edge) => edge.id === id),
      ),
    )
  );
}
