import type { BoardNode } from "../../shared/types.js";
import type { ActiveAgent, AgentManager } from "./manager.js";

// Keep live observations separate from idempotent mutation receipts. A closed
// tab or an expired request must never turn a committed edit into a failure.
export async function chartRendering(
  manager: AgentManager,
  active: ActiveAgent,
  id: string,
  revision: number,
  ids: string[],
) {
  const viewId = active.turn.context.browserViewId;
  const nodeIds = [...new Set(ids)];
  if (!viewId || active.worker || !nodeIds.length || nodeIds.length > 8) return;
  const inspect = async (group: string[]) => {
    try {
      const { nodes } = await manager.windows.inspect(
        viewId, id, group, active.turn.id, () => manager.isActive(active), revision,
      );
      return nodes;
    } catch {
      return group.map(nodeId => ({ nodeId, observed: false as const }));
    }
  };
  const pages = [inspect(nodeIds.slice(0, 4))];
  if (nodeIds.length > 4) pages.push(inspect(nodeIds.slice(4)));
  return { revision, nodes: (await Promise.all(pages)).flat() };
}

export function changedChartIds(nodes: BoardNode[], operations: unknown) {
  const touched = new Set<string>();
  if (Array.isArray(operations)) {
    for (const op of operations) {
      if (op?.type === "add_node" && typeof op.node?.id === "string") touched.add(op.node.id);
      if (op?.type === "update_node" && typeof op.id === "string") touched.add(op.id);
    }
  }
  return nodes.filter(n => touched.has(n.id) && (n.data.view === "chart" || n.data.view === "custom"))
    .map(n => n.id);
}
