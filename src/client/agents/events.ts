import type { ProjectEvent } from "../../shared/agents";

/** Split only the arriving chunk. A large snapshot can span many reads. */
export class EventFrameReader {
  private readonly parts: string[] = [];
  private tail = "";

  push(chunk: string) {
    const text = this.tail + chunk;
    const frames: string[] = [];
    let start = 0;
    for (const match of text.matchAll(/\r?\n\r?\n/g)) {
      const end = match.index! + match[0].length;
      this.parts.push(text.slice(start, end));
      frames.push(this.parts.join(""));
      this.parts.length = 0;
      start = end;
    }
    // The longest incomplete separator is CR LF CR.
    const split = Math.max(start, text.length - 3);
    if (split > start) this.parts.push(text.slice(start, split));
    this.tail = text.slice(split);
    return frames;
  }
}

export class ProjectEventReader {
  private readonly reader = new EventFrameReader();
  constructor(private readonly onPressure?: (low: boolean) => void) {}

  push(chunk: string, after: number) {
    const events: ProjectEvent[] = [];
    let cursor = after;
    for (const frame of this.reader.push(chunk)) {
      if (frame.startsWith(":")) {
        const memory = /^: memory (low|normal)\r?$/m.exec(frame);
        if (memory) this.onPressure?.(memory[1] === "low");
      }
      const parsed = parseEventFrames(frame, cursor);
      events.push(...parsed.events);
      cursor = parsed.cursor;
    }
    return { events, cursor };
  }
}

export function frameData(frame: string) {
  return frame.split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trimStart())
    .join("\n");
}

export function parseEventFrames(input: string, after: number) {
  const frames = input.replace(/\r\n/g, "\n").split("\n\n");
  const rest = frames.pop() || "",
    events: ProjectEvent[] = [];
  let cursor = after;
  for (const frame of frames) {
    const data = frameData(frame);
    if (!data) continue;
    const event = JSON.parse(data) as ProjectEvent;
    if (Number.isSafeInteger(event.id) && event.id > cursor) {
      events.push(event);
      cursor = event.id;
    }
  }
  return { events, rest, cursor };
}
