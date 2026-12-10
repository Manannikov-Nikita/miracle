// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import LegendPositionPicker from "../src/client/board/LegendPositionPicker";

afterEach(() => vi.unstubAllGlobals());

it("offers the legend placements on demand in Markdown chart controls", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  host.className = "md-result-settings";
  document.body.append(host);
  const root = createRoot(host);
  const onChange = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(LegendPositionPicker, { disabled: false, onChange }),
      ),
    );
    const trigger = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Положение легенды"]',
    );
    expect(trigger).not.toBeNull();
    expect(trigger!.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector('[role="menuitemradio"]')).toBeNull();

    await act(async () => {
      trigger!.focus();
      trigger!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(trigger!.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(8);
    const left = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
    ].find((option) => option.textContent?.trim() === "Слева по центру");
    expect(left).toBeDefined();
    await act(async () => left!.click());
    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      legendPosition: "left",
      legendAlign: "center",
    });
    expect(trigger!.getAttribute("aria-expanded")).toBe("false");
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
