// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import BoardGuideChart from "../src/client/board/BoardGuideChart";
import { chooseSelectOption } from "./helpers/select";

it("recomputes the practice chart, remembers the method and completes only for the average", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onComplete = vi.fn();
  const render = async (active: boolean, key = 0) => act(async () => {
    root.render(createElement(BoardGuideChart, { active, onComplete, key }));
  });
  const field = () => host.querySelector<HTMLButtonElement>('[aria-label="Агрегация · Выручка"]')!;
  const bars = () => host.querySelector('[role="img"]')?.getAttribute("aria-label");
  try {
    await render(true);
    expect(field().textContent).toBe("Сумма");
    expect(bars()).toBe("Янв 80, Фев 120, Мар 180");
    await chooseSelectOption(field(), "Минимум");
    expect(bars()).toBe("Янв 35, Фев 50, Мар 60");
    await render(false);
    expect(field().disabled).toBe(true);
    await render(true);
    expect(field().textContent).toBe("Минимум");
    await chooseSelectOption(field(), "Медиана");
    expect(bars()).toBe("Янв 40, Фев 60, Мар 90");
    expect(onComplete).not.toHaveBeenCalled();
    await chooseSelectOption(field(), "Среднее");
    await render(false);
    await render(true);
    expect(field().textContent).toBe("Среднее");
    expect(bars()).toBe("Янв 40, Фев 60, Мар 90");
    expect(onComplete).toHaveBeenCalledTimes(1);
    await render(true, 1);
    expect(field().textContent).toBe("Сумма");
    expect(field().disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
