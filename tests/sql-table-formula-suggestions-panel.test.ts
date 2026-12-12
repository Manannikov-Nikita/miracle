// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import SqlTableFormulaSuggestions from "../src/client/board/SqlTableFormulaSuggestions";

it("accepts a pointed option without taking focus from the formula", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const formula = document.createElement("textarea");
  document.body.append(formula, host);
  const root = createRoot(host);
  const onActivate = vi.fn();
  const onAccept = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(SqlTableFormulaSuggestions, {
          listId: "suggestions",
          items: [
            {
              kind: "column",
              id: "quantity",
              label: "Количество",
              columnType: "number",
              formula: "[Остаток] / 2",
            },
            {
              kind: "column",
              id: "title",
              label: "Название",
              columnType: "text",
            },
          ],
          activeIndex: 0,
          onActivate,
          onAccept,
        }),
      ),
    );
    formula.focus();
    expect(
      [...host.querySelectorAll("#suggestions-detail code")].map(
        (node) => node.textContent,
      ),
    ).toEqual(['"Количество"', '"Остаток" / 2']);
    const option = host.querySelector<HTMLElement>("#suggestions-1")!;
    option.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    const mouseDown = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    option.dispatchEvent(mouseDown);
    option.click();

    expect(onActivate).toHaveBeenCalledWith(1);
    expect(mouseDown.defaultPrevented).toBe(true);
    expect(onAccept).toHaveBeenCalledWith(1);
    expect(document.activeElement).toBe(formula);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    formula.remove();
    vi.unstubAllGlobals();
  }
});
