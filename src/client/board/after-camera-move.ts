type Waiting = { tasks: Set<() => void>; observer: MutationObserver };
const waiting = new WeakMap<Element, Waiting>();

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
