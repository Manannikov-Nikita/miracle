import type { ReactFlowInstance } from "@xyflow/react";

const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
const ms = (value: number) => Math.round(value * 10) / 10;

async function localDrag(scene: HTMLElement, flow: Pick<ReactFlowInstance, "getViewport" | "getNode">) {
  const { x, y, zoom } = flow.getViewport();
  const width = scene.clientWidth, height = scene.clientHeight;
  if (x !== 0 || y !== 0 || zoom !== 1 || width < 960 || height < 660 || document.hidden)
    throw new Error("Нужен видимый холст от 960 × 660 в исходном положении при 100%");
  const nodes = scene.querySelectorAll(".react-flow__node-artifact");
  const bounds = scene.getBoundingClientRect();
  const visible = [...nodes].filter(node => {
    const rect = node.getBoundingClientRect();
    return rect.left < bounds.right && rect.right > bounds.left &&
      rect.top < bounds.bottom && rect.bottom > bounds.top;
  }).length;
  const shape = scene.querySelector<HTMLElement>('.react-flow__node[data-id="34"] .board-shape-content');
  const before = flow.getNode("34")?.position;
  if (visible !== 40 || !shape || !before) throw new Error("Не загружены все 40 фигур");
  const box = shape.getBoundingClientRect();
  const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  if (!target || !shape.contains(target)) throw new Error("Фигура закрыта");
  const direction = before.y < 460 ? 1 : -1;
  const mouse = (name: string, t: number) => {
    // d3-drag listens on the window after the initial press. The first
    // movement crosses XYFlow's drag threshold before the timed path.
    const advance = t < 0 ? 0 : direction * (2 + 112 * t);
    const init = {
      bubbles: true, cancelable: true, view: window, buttons: name === "mouseup" ? 0 : 1,
      clientX: box.x + box.width / 2 + 2 * advance, clientY: box.y + box.height / 2 + advance,
    };
    (name === "mousedown" ? target : scene).dispatchEvent(new MouseEvent(name, init));
  };
  const gaps: number[] = [];
  let prev = await frame();
  mouse("mousedown", -1);
  try {
    for (let i = 0; i <= 56; i++) {
      mouse("mousemove", i / 56);
      const now = await frame();
      gaps.push(now - prev);
      prev = now;
    }
  } finally {
    mouse("mouseup", 1);
  }
  await frame();
  await frame();
  const after = flow.getNode("34")?.position;
  if (!after || Math.abs(after.x - before.x - direction * 224) > 5 ||
      Math.abs(after.y - before.y - direction * 112) > 5)
    throw new Error("Положение фигуры после перетаскивания не совпало");
  gaps.sort((a, b) => a - b);
  return {
    width, height, mounted: nodes.length, visible, before, after, frames: gaps.length,
    total: ms(gaps.reduce((a, b) => a + b, 0)), p95: ms(gaps[Math.ceil(gaps.length * .95) - 1]),
    max: ms(gaps.at(-1)!), stalls: gaps.filter(n => n > 50).length,
  };
}

export function instrumentBoard(
  scene: HTMLElement, flow: ReactFlowInstance, scope: string, count: number,
) {
  const panel = document.createElement("div");
  panel.style.cssText = "position:absolute;z-index:101;bottom:6px;right:84px;display:flex;gap:6px";
  const report = document.createElement("output");
  report.id = "board-measurements";
  report.style.cssText = "max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;user-select:text";
  const run = document.createElement("button");
  run.textContent = "Замер";
  panel.append(report, run);
  scene.append(panel);
  run.onclick = async () => {
    run.disabled = true;
    report.textContent = "Идёт замер";
    try {
      report.textContent = JSON.stringify({ count, ...await localDrag(scene, flow) });
    } catch (error) {
      report.textContent = String(error);
    } finally {
      run.disabled = false;
    }
  };
}
