type Waiting = { tasks: Set<() => void>; observer: MutationObserver };
const waiting = new WeakMap<Element, Waiting>();

// The observer includes this band for prefetch. Rank cards using its existing
// geometry, without a layout read per card during a zoom.
export const cardPrefetchMargin = 200;
function mountPriority({ rootBounds: root, boundingClientRect: card }: IntersectionObserverEntry) {
  if (!root || !card) return 0;
  const outside = card.right <= root.left + cardPrefetchMargin ||
    card.left >= root.right - cardPrefetchMargin ||
    card.bottom <= root.top + cardPrefetchMargin ||
    card.top >= root.bottom - cardPrefetchMargin;
  const cx = root.left + root.width / 2, cy = root.top + root.height / 2;
  const distance = Math.hypot(
    Math.max(card.left - cx, cx - card.right, 0),
    Math.max(card.top - cy, cy - card.bottom, 0),
  );
  return distance + (outside ? root.width + root.height : 0);
}

// React can batch the updates until after the callback returns. Cap the work
// submitted as well as time spent dispatching. Only one grid/editor per frame.
const budget = 8;
const cost = { artwork: 1, note: 2, output: 4, chart: 4, editor: budget, table: budget };
type Mount = { task: () => void; priority: number; cost: number };
type MountQueue = { tasks: Set<Mount>; frame: number; ordered?: Mount[] };
const mounts = new WeakMap<Element, MountQueue>();

export function scheduleCardMount(
  viewport: Element,
  entry: IntersectionObserverEntry,
  kind: keyof typeof cost,
  task: () => void,
) {
  let queue = mounts.get(viewport);
  if (!queue) {
    const tasks = new Set<Mount>();
    const batch: MountQueue = { tasks, frame: 0 };
    const next = () => {
      const deadline = performance.now() + 4;
      let remaining = budget;
      // Re-sort only when new intersections arrive. Pop from the end without
      // shifting the queue for each card or losing FIFO order on equal scores.
      const ordered = batch.ordered ??= [...tasks].sort((a, b) => a.priority - b.priority).reverse();
      while (ordered.length) {
        const mount = ordered[ordered.length - 1];
        if (mount.cost > remaining) break;
        ordered.pop();
        if (!tasks.delete(mount)) continue;
        mount.task();
        remaining -= mount.cost;
        if (!remaining || performance.now() >= deadline) break;
      }
      if (tasks.size) batch.frame = requestAnimationFrame(next);
      else if (mounts.get(viewport) === batch) mounts.delete(viewport);
    };
    batch.frame = requestAnimationFrame(next);
    mounts.set(viewport, batch);
    queue = batch;
  }
  const mount = { task, priority: mountPriority(entry), cost: cost[kind] };
  queue.tasks.add(mount);
  queue.ordered = undefined;
  return () => {
    if (queue.tasks.delete(mount) && !queue.tasks.size) {
      cancelAnimationFrame(queue.frame);
      mounts.delete(viewport);
    }
  };
}

/** Coalesce deferred card work behind the active viewport's gesture. */
export function afterCameraMove(viewport: Element, task: () => void) {
  if (!viewport.classList.contains("board-camera-moving")) {
    task();
    return;
  }
  let group = waiting.get(viewport);
  if (!group) {
    const tasks = new Set<() => void>();
    const observer = new MutationObserver(() => {
      if (viewport.classList.contains("board-camera-moving")) return;
      observer.disconnect();
      waiting.delete(viewport);
      for (const ready of tasks) ready();
      tasks.clear();
    });
    observer.observe(viewport, { attributes: true, attributeFilter: ["class"] });
    group = { tasks, observer };
    waiting.set(viewport, group);
  }
  group.tasks.add(task);
  return () => {
    group.tasks.delete(task);
    if (!group.tasks.size && waiting.get(viewport) === group) {
      group.observer.disconnect();
      waiting.delete(viewport);
    }
  };
}
