import type { ReactFlowInstance } from "@xyflow/react";

const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));

// Use the editor's actual drawing tools and coalesced pen events. Cancel the
// gesture after its last preview so repetitions keep exactly the same board.
export async function traceInk(scene: HTMLElement, flow: Pick<ReactFlowInstance, "setViewport">, erase: boolean) {
  const host = scene.parentElement!;
  const button = (label: string) => host.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]')!;
  await flow.setViewport({ x: 0, y: 0, zoom: 0.15 });
  const start = await frame();
  let time = start;
  while (time - start < 800 || scene.querySelectorAll(".react-flow__node-artifact").length < 800) {
    time = await frame();
    if (time - start > 10000) throw Error("Для пера увеличьте окно до появления 800 блоков в обзоре");
  }
  const enabled = button("Рисовать");
  if (enabled.getAttribute("aria-pressed") !== "true") enabled.click();
  await frame();
  const surface = host.querySelector<HTMLElement>(".drawing-surface")!;
  const label = erase ? "Ластик" : "Кисть";
  if (button(label).getAttribute("aria-pressed") !== "true") button(label).click();
  await frame();
  const rect = surface.getBoundingClientRect();
  const steps = 120, perEvent = 8;
  const point = (index: number, type = "pointermove") => {
    const t = index / (steps * perEvent) * Math.PI * 2;
    return new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: "pen", isPrimary: true,
      button: type === "pointerdown" ? 0 : -1, buttons: 1, pressure: .6 + .35 * Math.sin(t * 3),
      clientX: rect.x + rect.width * (.5 + .41 * Math.sin(t * 5)),
      clientY: rect.y + rect.height * (.47 + .31 * Math.cos(t * 7)),
    });
  };
  let updates = 0;
  const observer = new MutationObserver(() => updates++);
  observer.observe(surface, { subtree: true, childList: true, attributes: true, attributeFilter: [erase ? "style" : "d"] });
  const gaps: number[] = [];
  let touched = 0, dispatch = 0;
  try {
    surface.dispatchEvent(point(0, "pointerdown"));
    let last = await frame();
    for (let i = 0; i < steps; i++) {
      const samples = Array.from({ length: perEvent }, (_, j) => point(i * perEvent + j + 1));
      const event = samples.pop()!;
      Object.defineProperty(event, "getCoalescedEvents", { value: () => samples });
      const before = performance.now();
      surface.dispatchEvent(event);
      dispatch += performance.now() - before;
      const now = await frame();
      gaps.push(now - last);
      last = now;
    }
    await frame();
    await frame();
    touched = host.querySelectorAll(erase ? "[data-erasing]" : ".drawing-preview path").length;
    if (!touched || !updates) throw Error("Штрих не появился");
  } finally {
    observer.disconnect();
    surface.dispatchEvent(point(0, "lostpointercapture"));
    await frame();
    button("Завершить рисование").click();
    await frame();
  }
  const remaining = host.querySelectorAll("[data-erasing], .drawing-preview").length;
  return { gaps, steps, samples: steps * perEvent, updates, touched, remaining, dispatch: Math.round(dispatch * 10) / 10 };
}
