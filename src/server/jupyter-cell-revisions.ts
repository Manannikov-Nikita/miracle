import type { NotebookCellTarget } from "../shared/agent-work.js";
import type { JupyterService } from "./jupyter-service.js";

// Positional IDs in nbformat < 4.5 cannot survive an arbitrary remote save.
// Retain only confirmed transitions where Miracle knows which positions survived.
type Transition = { next: string; positions: Set<number> | number };
const histories = new WeakMap<JupyterService, Map<string, Transition>>();
const historyLimit = 1024;
const key = (scope: string, path: string, rev: string) => JSON.stringify([scope, path, rev]);

function record(
  runtime: JupyterService, scope: string, path: string, before: string, after: string,
  positions: Transition["positions"],
) {
  if (before === after) return;
  let history = histories.get(runtime);
  if (!history) histories.set(runtime, history = new Map());
  const entry = key(scope, path, before);
  history.set(entry, { next: after, positions });
  if (history.size > historyLimit) history.delete(history.keys().next().value!);
}

export function recordGuardedNotebookSave(
  runtime: JupyterService, scope: string, path: string, before: string, after: string,
  guards: readonly NotebookCellTarget[],
) {
  const positions = new Set<number>();
  for (const { id } of guards) {
    const position = /^legacy:(\d+)(?:$|:)/.exec(id);
    if (position) positions.add(Number(position[1]));
  }
  if (positions.size) record(runtime, scope, path, before, after, positions);
}

export function recordNotebookCellsInPlace(
  runtime: JupyterService, scope: string, path: string, before: string, after: string, cellCount: number,
) {
  record(runtime, scope, path, before, after, cellCount);
}

export function executionCellId(runtime: JupyterService, connectionId: string, path: string, id: string, revision: string) {
  const legacy = /^legacy:(0|[1-9]\d*):(.+)$/.exec(id);
  if (!legacy || legacy[2] === revision) return id;
  const history = histories.get(runtime);
  if (!history) return id;
  const scope = runtime.notebookFileScope(connectionId);
  const index = Number(legacy[1]);
  let current = legacy[2];
  for (let hop = 0; hop < history.size; hop++) {
    const step = history.get(key(scope, path, current));
    if (!step || (typeof step.positions === "number" ? index >= step.positions : !step.positions.has(index))) break;
    if (step.next === revision) return `legacy:${index}:${revision}`;
    current = step.next;
  }
  return id;
}
