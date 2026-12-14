// Offsets are measured in seconds. Use a single clock even for transient elements
// so that scrubbing backwards always reconstructs the same frame.
export function clipTimeline(host: HTMLElement, duration: number) {
  function track(selector: string, frames: [number, Keyframe][]) {
    const element = host.querySelector(selector)!;
    const timeline = frames.map(([time, style]) => ({
      ...style,
      offset: time / duration,
    }));
    if (timeline[0].offset > 0) timeline.unshift({ ...timeline[0], offset: 0 });
    if (timeline[timeline.length - 1].offset < 1)
      timeline.push({ ...timeline[timeline.length - 1], offset: 1 });
    const animation = element.animate(timeline, {
      duration: duration * 1000,
      fill: "both",
    });
    animation.pause();
    animation.currentTime = 0;
  }
  function show(selector: string, start: number, end = duration) {
    const keys: [number, Keyframe][] = [];
    if (start > 0) keys.push([start - 0.12, { opacity: 0 }]);
    keys.push([start, { opacity: 1 }], [end, { opacity: 1 }]);
    if (end < duration) keys.push([end + 0.12, { opacity: 0 }]);
    track(selector, keys);
  }
  function type(selector: string, start: number, end: number) {
    const count = host.querySelector(selector)!.textContent!.length;
    track(selector, [
      [
        start,
        { clipPath: "inset(0 100% 0 0)", easing: `steps(${count}, end)` },
      ],
      [end, { clipPath: "inset(0 0% 0 0)" }],
    ]);
  }
  function pointer(points: [number, number, number, number?][]) {
    track(
      ".wc-cursor",
      points.map(([t, x, y, opacity = 1]) => [
        t,
        {
          left: x + "%",
          top: y + "%",
          opacity,
          easing: "ease-in-out",
        },
      ]),
    );
  }
  return { track, show, type, pointer };
}
