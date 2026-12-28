import { afterCameraMove } from "./after-camera-move";

export type NoteLayout = { fontSize: number; height: number; overflow: boolean };
const minFont = 14;
export const maxNoteFont = 56;

interface Note {
  container: HTMLElement;
  mirror: HTMLElement;
  width: number;
  height: number;
  limit: number;
  apply: (layout: NoteLayout) => void;
  setSize: (size: number) => void;
}

function startFit(note: Note, breakWords = false) {
  const { limit } = note;
  return { note, breakWords, low: Math.min(minFont, limit), high: limit, size: limit };
}

function fitTogether(notes: Set<Note>) {
  const tests = [];
  for (const note of notes) {
    const width = note.container.clientWidth - 40;
    const height = note.container.clientHeight - 40;
    if (width <= 0 || height <= 0 || (note.width === width && note.height === height)) continue;
    note.width = width;
    note.height = height;
    tests.push(startFit(note));
  }
  // A single layout resolves every mirror in this round of the binary search.
  let pending = tests;
  while (pending.length) {
    for (const { note, size, breakWords } of pending) {
      // Measure natural line breaks first. With "anywhere", even a single
      // word split across two lines can look like a successful fit.
      note.mirror.style.overflowWrap = breakWords ? "anywhere" : "normal";
      note.setSize(size);
    }
    const next = [];
    for (const test of pending) {
      const { note, size } = test;
      const textHeight = note.mirror.scrollHeight;
      const tooWide = note.mirror.scrollWidth > note.width;
      const overflow = textHeight > note.height || tooWide;
      if (!overflow) test.low = size;
      else test.high = Math.max(test.low, Math.ceil(size) - 1);
      if (size === test.low && test.low === test.high) {
        if (tooWide && !test.breakWords) {
          // A URL or an explicitly sized word can exceed the width even
          // at the minimum. Use the available lines rather than clipping it.
          next.push(startFit(note, true));
          continue;
        }
        note.apply({ fontSize: size, height: Math.min(note.height, textHeight + 2), overflow });
      } else {
        test.size = Math.ceil((test.low + test.high) / 2);
        next.push(test);
      }
    }
    pending = next;
  }
}

class NoteQueue {
  private pending = new Set<Note>();
  private notes = new Map<Element, Note>();
  private scheduled = false;
  private cancelWait?: () => void;
  private resize = new ResizeObserver(entries => {
    for (const { target } of entries) {
      const note = this.notes.get(target);
      if (note) this.schedule(note);
    }
  });
  private fontsChanged = () => {
    for (const note of this.notes.values()) {
      note.width = 0;
      this.schedule(note);
    }
  };

  constructor(private viewport: Element) {}

  add(note: Note) {
    if (!this.notes.size) this.viewport.ownerDocument.fonts?.addEventListener?.("loadingdone", this.fontsChanged);
    this.notes.set(note.container, note);
    this.resize.observe(note.container);
    this.schedule(note);
  }

  private schedule(note: Note) {
    this.pending.add(note);
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      if (!this.pending.size) {
        this.scheduled = false;
        return;
      }
      this.cancelWait = afterCameraMove(this.viewport, () => {
        this.scheduled = false;
        this.cancelWait = undefined;
        const batch = this.pending;
        this.pending = new Set();
        fitTogether(batch);
      });
    });
  }

  remove(note: Note) {
    this.notes.delete(note.container);
    this.resize.unobserve(note.container);
    if (!this.notes.size) {
      this.resize.disconnect();
      this.viewport.ownerDocument.fonts?.removeEventListener?.("loadingdone", this.fontsChanged);
    }
    this.pending.delete(note);
    if (!this.pending.size && this.cancelWait) {
      this.cancelWait();
      this.cancelWait = undefined;
      this.scheduled = false;
    }
  }
}

const queues = new WeakMap<Element, NoteQueue>();

export function observeNoteFit(
  container: HTMLElement, mirror: HTMLElement, apply: Note["apply"], limit = maxNoteFont,
  setSize: Note["setSize"] = size => { mirror.style.fontSize = size + "px"; },
) {
  const viewport = container.closest(".react-flow__viewport") ?? container.ownerDocument.documentElement;
  let queue = queues.get(viewport);
  if (!queue) {
    queue = new NoteQueue(viewport);
    queues.set(viewport, queue);
  }
  const note: Note = { container, mirror, width: 0, height: 0, limit, apply, setSize };
  queue.add(note);
  return () => queue.remove(note);
}
