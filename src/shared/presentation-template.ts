import { copyFrameNode } from "./board-frames.js";
import type { BoardDocument } from "./types.js";

/** Re-key the deck's own objects, retaining project images and SQL snapshots. */
export function instantiatePresentationTemplate(
  document: BoardDocument,
): BoardDocument {
  if (document.kind !== "presentation" || !document.slides?.length)
    throw new Error("Для шаблона нужна презентация со слайдами.");

  const slideIds = new Map(
    document.slides.map(({ id }) => [id, crypto.randomUUID()]),
  );
  const nodeIds = new Map(
    document.nodes.map(({ id }) => [id, crypto.randomUUID()]),
  );
  const groupIds = new Map<string, string>();
  const nodes = document.nodes.map((node) => ({
    ...copyFrameNode(node, nodeIds, groupIds),
    slideId: slideIds.get(node.slideId!),
  }));
  const edges = document.edges.map((edge) => {
    const copy = structuredClone(edge);
    copy.id = crypto.randomUUID();
    copy.slideId = slideIds.get(edge.slideId!);
    if (edge.source) copy.source = nodeIds.get(edge.source);
    if (edge.target) copy.target = nodeIds.get(edge.target);
    if (edge.groupId) {
      copy.groupId = groupIds.get(edge.groupId) ?? crypto.randomUUID();
      groupIds.set(edge.groupId, copy.groupId);
    }
    return copy;
  });
  return {
    schemaVersion: document.schemaVersion,
    kind: "presentation",
    slides: document.slides.map((slide) => ({
      ...structuredClone(slide),
      id: slideIds.get(slide.id)!,
    })),
    nodes,
    edges,
  };
}
