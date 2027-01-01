export const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
export const ms = (value: number) => Math.round(value * 10) / 10;

export function medianIdle(intervals: number[]) {
  const last = intervals.slice(-6).sort((a, b) => a - b);
  return ms((last[2] + last[3]) / 2);
}

export async function sampleIdle() {
  let last = await frame();
  const gaps = [];
  for (let j = 0; j < 6; j++) {
    const now = await frame();
    gaps.push(now - last);
    last = now;
  }
  return medianIdle(gaps);
}
