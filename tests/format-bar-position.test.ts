// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { placeFormatBar } from "../src/client/board/format-bar-position";

const canvas = new DOMRect(180, 56, 1000, 700);
const rect = (x: number, y: number, width = 30, height = 30) =>
  new DOMRect(canvas.left + x, canvas.top + y, width, height);

function place(anchor: DOMRect, options: Parameters<typeof placeFormatBar>[3], width = 320) {
  const bar = document.createElement("div");
  Object.defineProperties(bar, { offsetWidth: { value: width }, offsetHeight: { value: 40 } });
  placeFormatBar(bar, canvas, anchor, options);
  return { left: parseFloat(bar.style.left), top: parseFloat(bar.style.top) };
}

describe("floating format bar", () => {
  it("clears every rotated corner regardless of DOM order", () => {
    const anchor = rect(400, 200, 200, 100);
    const handles = [rect(480, 290), rect(580, 252), rect(521, 149), rect(391, 183)];
    expect(place(anchor, { handles })).toEqual({ left: 340, top: 103 });
    expect(place(anchor, { handles: handles.reverse() })).toEqual({ left: 340, top: 103 });
  });

  it("stays close to the painted shape when the corners are clear", () => {
    const handles = [rect(90, 180), rect(880, 180), rect(460, 40), rect(460, 440)];
    expect(place(rect(100, 200, 800, 200), { handles })).toEqual({ left: 340, top: 145 });
  });

  it("moves beside both upper controls when pinned to the canvas ceiling", () => {
    const handles = [rect(310, 8), rect(490, 18), rect(310, 138), rect(490, 148)];
    expect(place(rect(320, 20, 180, 120), { handles })).toEqual({ left: 526, top: 6 });
  });

  it("clears both pairs of handles when neither side has room", () => {
    const handles = [rect(360, 10), rect(620, 20), rect(375, 69), rect(640, 73)];
    expect(place(rect(380, 25, 240, 50), { handles }, 590)).toEqual({ left: 205, top: 109 });
  });

  it("keeps the existing table badge and expanded back-button clearances", () => {
    const table = rect(150, 200, 220, 100);
    expect(place(table, { badge: rect(250, 168) })).toEqual({ left: 100, top: 122 });
    expect(place(table, { back: rect(0, 0, 130, 40) })).toEqual({ left: 138, top: 2 });
  });
});
