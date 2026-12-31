import type { ReactFlowInstance } from "@xyflow/react";
import { measureBoard } from "./measure";

// Added only by the benchmark build. Keep the editor, keyboard handlers,
// autosave and network requests of the normal workspace intact.
export function instrumentBoard(
  scene: HTMLElement,
  flow: Pick<ReactFlowInstance, "setViewport" | "getZoom">,
  scope: string,
  count: number,
) {
  if (count !== 400 && count !== 1000) return;
  const surface = scene.closest<HTMLElement>(".board-workspace")!;
  const url = new URL("/api/boards/" + scope.split(":").at(-1), location.origin);
  const lastRequest = () => performance.getEntriesByName(url.href).at(-1);
  const initial = flow.getZoom();
  const start = lastRequest()?.startTime;
  const tools = document.createElement("div");
  tools.style.cssText = "position:absolute;z-index:101;bottom:6px;right:84px;display:flex;align-items:center;gap:6px;background:var(--board-surface);padding:3px";
  const report = document.createElement("output");
  report.id = "board-measurements";
  report.style.cssText = "max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;user-select:text";
  const save = document.createElement("output");
  save.id = "board-save-ms";
  const run = document.createElement("button");
  const reset = document.createElement("button");
  run.textContent = "Замер";
  reset.textContent = "Обзор 15%";
  run.disabled = reset.disabled = true;
  tools.append(report, save, run, reset);
  surface.append(tools);
  reset.onclick = async () => {
    await flow.setViewport({ x: 0, y: 0, zoom: 0.15 });
    reset.textContent = "Масштаб 15%";
  };

  // The workspace can acknowledge its own edit via the event stream before
  // the browser publishes the PATCH timing. Wait for both, in either order.
  let command = 0, acknowledged = 0, received = 0;
  function reportSave() {
    if (!command || !acknowledged || !received) return;
    save.textContent = Math.round(Math.max(acknowledged, received) - command) + " мс";
    command = 0;
  }
  const requests = new PerformanceObserver(list => {
    for (const entry of list.getEntriesByName(url.href)) {
      if (!command || entry.startTime < command) continue;
      received = (entry as PerformanceResourceTiming).responseEnd;
      reportSave();
    }
  });
  requests.observe({ type: "resource" });
  function onCommand(event: Event) {
    if (!scene.isConnected) return;
    if (event instanceof KeyboardEvent
      ? (event.metaKey || event.ctrlKey) && event.code === "KeyS"
      : event.target instanceof Element && event.target.closest('button[aria-label^="Сохранить доску"]')) {
      command = performance.now();
      received = acknowledged = 0;
      save.textContent = "…";
    }
  }
  const status = surface.querySelector(".board-screen-reader-status")!;
  const observer = new MutationObserver(() => {
    if (!command || acknowledged || status.textContent !== "Сохранено") return;
    acknowledged = performance.now();
    reportSave();
  });
  observer.observe(status, { subtree: true, childList: true, characterData: true });
  document.addEventListener("keydown", onCommand, true);
  document.addEventListener("click", onCommand, true);
  const cleanup = new MutationObserver(() => {
    if (scene.isConnected) return;
    cleanup.disconnect();
    observer.disconnect();
    requests.disconnect();
    document.removeEventListener("keydown", onCommand, true);
    document.removeEventListener("click", onCommand, true);
    tools.remove();
  });
  for (let parent = scene.parentElement; parent; parent = parent.parentElement)
    cleanup.observe(parent, { childList: true });
  if (start === undefined || (initial !== 1 && initial !== 0.15)) {
    report.textContent = "Проверьте запрос и масштаб " + initial;
    reset.disabled = false;
    return;
  }
  measureBoard(scene, flow, count, initial, start, async open => {
    report.textContent = JSON.stringify({ ...open, width: scene.clientWidth, height: scene.clientHeight });
    run.disabled = false;
    await new Promise<void>(resolve => {
      run.onclick = () => {
        run.disabled = true;
        report.textContent = "Идёт замер";
        resolve();
      };
    });
  }).then(result => {
    report.textContent = JSON.stringify({ ...result, width: scene.clientWidth, height: scene.clientHeight });
    reset.disabled = false;
  }).catch(error => {
    report.textContent = String(error);
    reset.disabled = false;
  });
}
