import { describe, it, expect } from "vitest";
import { parseEventFrames, ProjectEventReader } from "../src/client/agents/events";
describe("project event stream", () => {
  it("reassembles deltas split at any point in a CRLF delimiter and skips duplicate IDs", () => {
    const event = (id: number) => 'data: ' + JSON.stringify({
      id, type: "agent.delta", data: { id: "m", offset: id - 1, text: "🌻" },
    }) + "\r\n\r\n";
    const stream = ": keepalive\n\n" + event(1) + event(1) + event(2);
    for (const size of [1, 2, 3, 5, 23, 1000]) {
      let cursor = 0;
      const ids: number[] = [];
      const reader = new ProjectEventReader();
      for (let i = 0; i < stream.length; i += size) {
        const result = reader.push(stream.slice(i, i + size), cursor);
        ids.push(...result.events.map(event => event.id));
        cursor = result.cursor;
      }
      expect(ids).toEqual([1, 2]);
      expect(cursor).toBe(2);
    }
  });
  it("buffers split frames, ignores comments and deduplicates replayed IDs", () => {
    const first = parseEventFrames(
      ': keepalive\n\nid: 1\ndata: {"id":1,"type":"chat.updated","data":{}}\n\nid: 2\ndata: {"id":2,',
      0,
    );
    expect(first.events.map((e) => e.id)).toEqual([1]);
    const next = parseEventFrames(
      first.rest +
        '"type":"editor.updated","data":{}}\n\nid: 2\ndata: {"id":2,"type":"editor.updated","data":{}}\n\n',
      first.cursor,
    );
    expect(next.events.map((e) => e.id)).toEqual([2]);
    expect(next.rest).toBe("");
  });
});
