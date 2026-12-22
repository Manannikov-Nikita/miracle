import { act } from "react";
import { expect } from "vitest";

async function press(element: HTMLElement, key: string) {
  await act(async () => {
    element.focus();
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}

export async function chooseSelectOption(trigger: HTMLElement, label: string) {
  // Radix scrolls the active option into view when its portal opens in jsdom.
  const stubScroll = !HTMLElement.prototype.scrollIntoView;
  if (stubScroll) HTMLElement.prototype.scrollIntoView = () => {};
  try {
    await press(trigger, "ArrowDown");
    const option = [
      ...document.querySelectorAll<HTMLElement>(
        '[role="listbox"] [role="option"]',
      ),
    ].find((item) => item.textContent?.trim() === label);
    expect(option, `option ${label}`).toBeDefined();
    await press(option!, "Enter");
  } finally {
    if (stubScroll)
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
}
