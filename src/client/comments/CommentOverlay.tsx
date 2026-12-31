import {
  useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent,
} from "react";
import { ArrowUp, Check, Trash, X } from "@phosphor-icons/react";
import {
  COMMENT_TEXT_LIMIT, commentLabel, type AgentComment, type CommentBox, type CommentTarget,
} from "../../shared/agent-comments";
import { DeleteButton, useTimedDelete } from "../components/DeleteUndo";
import { useComments } from "./Comments";

type Point = { x: number; y: number };
export type Pin = Point & { outlines?: CommentBox[] };
export const intersects = (a: CommentBox, b: CommentBox) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
export const pointBox = (x: number, y: number): CommentBox => ({ x, y, width: 0, height: 0 });
const frame = (a: Point, b: Point) => ({
  x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y),
});
const boxStyle = (box: CommentBox) => ({ left: box.x, top: box.y, width: box.width, height: box.height });
const pinRadius = 15;
const pinStep = 2 * pinRadius + 4;
// A block's comment belongs on its edge. Keep the actual hit coordinates in
// the target for the chat, including points placed explicitly with Alt.
function placePin(location: Pin, size: { width: number; height: number }, spots: Point[], active: boolean) {
  const { outlines } = location;
  let { x, y } = location;
  if (outlines?.length) {
    x = Math.max(...outlines.map(box => box.x + box.width));
    y = Math.min(...outlines.map(box => box.y));
    if (!active && !outlines.some(box => intersects(box, { x: 0, y: 0, ...size }))) return;
    x += 11;
    y -= 11;
  } else if (!active && (x < 0 || x > size.width || y < 0 || y > size.height)) return;
  x = Math.max(pinRadius, Math.min(size.width - pinRadius, x));
  y = Math.max(pinRadius, Math.min(size.height - pinRadius, y));
  // Stack notes for one block along the edge, including near the viewport bottom.
  const start = y;
  const occupied = () => spots.some(point => Math.abs(point.x - x) < pinStep && Math.abs(point.y - y) < pinStep);
  while (occupied() && y + pinStep <= size.height - pinRadius) y += pinStep;
  if (occupied()) {
    y = start;
    while (occupied() && y >= pinRadius + pinStep) y -= pinStep;
  }
  spots.push({ x, y });
  return { ...location, x, y };
}
const local = (event: ReactPointerEvent<HTMLElement>) => {
  const box = event.currentTarget.getBoundingClientRect();
  return { x: event.clientX - box.left, y: event.clientY - box.top };
};
type Editor = { note: AgentComment; draft?: string; attach: boolean; existing: boolean };

export default function CommentOverlay({ scope, enabled, matches, project, hit, selected, reveal, finish, restore, scroll }: {
  scope: string;
  enabled: boolean;
  matches: (target: CommentTarget) => boolean;
  project: (target: CommentTarget) => Pin | undefined;
  hit: (box: CommentBox, free: boolean) => CommentTarget | undefined;
  selected: () => CommentTarget | undefined;
  reveal: (target: CommentTarget) => void;
  finish: () => void;
  restore: () => void;
  scroll?: (dx: number, dy: number) => void;
}) {
  const store = useComments()!;
  const area = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLFormElement>(null);
  const cursor = useRef<{ id: number; start: Point } | null>(null);
  const [region, setRegion] = useState<CommentBox>();
  const [hover, setHover] = useState<CommentTarget>();
  const [editor, setEditor] = useState<Editor>();
  const [error, setError] = useState("");
  const [size, setSize] = useState({ width: 0, height: 0 });
  const deletion = useTimedDelete<AgentComment>(scope, note => {
    if (!store.entries.some(item => item.note.id === note.id && item.note.text === note.text)) return;
    store.actions.remove(note.id);
    setEditor(state => state?.note.id === note.id ? undefined : state);
  });
  const notes = store.entries.filter(entry => matches(entry.note.target));
  const open = (target: CommentTarget, note?: AgentComment) => {
    const draft = store.actions.active();
    const previous = note && notes.find(item => item.note.id === note.id);
    setError("");
    setHover(undefined);
    setEditor({
      note: note ?? { id: crypto.randomUUID(), text: "", target },
      existing: !!previous, draft,
      attach: previous ? !!draft && previous.drafts.includes(draft) : !note,
    });
  };
  const cancel = () => {
    setEditor(undefined);
    setHover(undefined);
    setRegion(undefined);
    cursor.current = null;
    finish();
    restore();
  };
  useLayoutEffect(() => {
    if (!enabled) {
      setEditor(undefined);
      setRegion(undefined);
      setHover(undefined);
      cursor.current = null;
      return;
    }
    const target = selected();
    if (target) open(target);
    else area.current?.focus({ preventScroll: true });
  }, [enabled, scope]);
  const focus = store.focus;
  useEffect(() => {
    if (!focus || !matches(focus.note.target)) return;
    reveal(focus.note.target);
    const saved = notes.find(entry => entry.note.id === focus.note.id)?.note;
    const note = saved ?? focus.note;
    open(note.target, note);
    store.actions.focused();
  }, [focus]);
  useLayoutEffect(() => {
    const element = area.current;
    if (!element) return;
    const update = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const spots: Point[] = [];
  const pins = [];
  let anchor: Pin | undefined;
  // Outside comment mode only show the note explicitly opened from chat.
  const visibleNotes = enabled ? notes : [];
  const entries = editor && (!enabled || !editor.existing)
    ? [...visibleNotes, { note: editor.note, drafts: [] }]
    : visibleNotes;
  for (const { note, drafts } of entries) {
    const active = editor?.note.id === note.id;
    const location = project(note.target);
    if (!location) continue;
    const position = placePin(location, size, spots, active);
    if (!position) continue;
    if (active) anchor = position;
    const label = (drafts.length ? "В черновике · " : "") + commentLabel(note.target) + " · " + note.text;
    pins.push(<button type="button" className="comment-pin" key={note.id}
      aria-expanded={active} title={active ? "Закрыть · Esc" : label} aria-label={active ? "Закрыть" : label}
      style={{ left: position.x, top: position.y }}
      onMouseEnter={() => { if (!editor) setHover(note.target); }}
      onMouseLeave={() => setHover(undefined)}
      onClick={() => active ? cancel() : open(note.target, note)}>
      <span aria-hidden="true">Я</span>
      {active && <X size={15} weight="bold" aria-hidden="true" />}
    </button>);
  }
  useLayoutEffect(() => {
    const field = panel.current?.querySelector("textarea");
    if (!field || globalThis.CSS?.supports?.("field-sizing", "content")) return;
    field.style.height = "auto";
    field.style.height = field.scrollHeight + "px";
  }, [editor?.note.id, editor?.note.text, size.width, !!anchor]);
  useLayoutEffect(() => {
    const element = panel.current;
    if (!element || !anchor || !area.current) return;
    const { x, y } = anchor;
    const place = () => {
      const { offsetWidth: width, offsetHeight: height } = element;
      const gap = pinRadius + 8;
      const fitsRight = x + gap + width <= size.width - 8;
      const fitsLeft = x - gap - width >= 8;
      const left = fitsRight ? x + gap : fitsLeft ? x - gap - width : x - width / 2;
      const top = fitsRight || fitsLeft ? y - 18 :
        y <= size.height / 2 ? y + gap : y - gap - height;
      element.style.left = Math.max(8, Math.min(size.width - width - 8, left)) + "px";
      element.style.top = Math.max(8, Math.min(size.height - height - 8, top)) + "px";
    };
    place();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(element);
    return () => observer.disconnect();
  }, [anchor?.x, anchor?.y, size, editor?.note.id]);
  useEffect(() => {
    if (!editor) return;
    const outside = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || area.current?.contains(e.target)) return;
      setEditor(undefined);
      if (enabled && !e.target.closest("[data-comment-toggle]")) finish();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [editor, enabled, finish]);
  const highlighted = !region && (enabled && hover ? project(hover) : anchor);
  const pending = editor && deletion.find(editor.note.id);
  return (
    <div ref={area} className="comment-overlay nodrag nopan nokey" tabIndex={-1}
      data-writing={enabled || undefined}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        event.stopPropagation();
        if (event.key === "Escape" || (event.target === area.current && !event.repeat &&
            !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
            (event.code === "KeyC" || /^[cс]$/iu.test(event.key)))) {
          event.preventDefault();
          cancel();
        }
      }}>
      {enabled && <div className="comment-hit-area" aria-label="Выберите элемент, точку или область"
        onWheel={event => { if (scroll) scroll(event.deltaX, event.deltaY); }}
        onPointerDown={event => {
          if (cursor.current || event.button !== 0 || event.isPrimary === false) return;
          event.preventDefault();
          cursor.current = { id: event.pointerId, start: local(event) };
          event.currentTarget.setPointerCapture(event.pointerId);
          setHover(undefined);
        }}
        onPointerMove={event => {
          const point = local(event);
          if (!cursor.current) {
            if (event.pointerType !== "touch" && !editor) setHover(hit(pointBox(point.x, point.y), event.altKey));
            return;
          }
          if (cursor.current.id !== event.pointerId) return;
          const box = frame(cursor.current.start, point);
          if (box.width + box.height >= 5) setRegion(box);
        }}
        onPointerLeave={() => setHover(undefined)}
        onPointerUp={event => {
          if (cursor.current?.id !== event.pointerId) return;
          const point = local(event);
          const box = frame(cursor.current.start, point);
          cursor.current = null;
          setRegion(undefined);
          const target = hit(box.width + box.height >= 5 ? box : pointBox(point.x, point.y), event.altKey);
          if (target) open(target);
        }}
        onLostPointerCapture={() => { cursor.current = null; setRegion(undefined); }}
      />}
      {region && <div className="comment-region" style={boxStyle(region)} />}
      {highlighted && highlighted.outlines?.map((box, i) => <div key={i} className="comment-outline"
        style={boxStyle(box)} />)}
      {pins}
      {enabled && !editor && !region && <div className="comment-hint">
        Выберите элемент или выделите область <kbd>Esc</kbd>
      </div>}
      {editor && anchor && <form key={editor.note.id} ref={panel} className="comment-editor"
        aria-label={commentLabel(editor.note.target)}
        onPointerDown={e => e.stopPropagation()}
        onSubmit={event => {
          event.preventDefault();
          if (!editor.note.text.trim() || pending) return;
          try {
            store.actions.save(editor.note, editor.draft, editor.attach);
            setEditor(undefined);
            if (enabled) area.current?.focus({ preventScroll: true });
            else restore();
          } catch (reason) { setError((reason as Error).message); }
        }}>
        <textarea rows={1} autoFocus readOnly={!!pending} aria-label="Комментарий" placeholder="Комментарий…"
          maxLength={COMMENT_TEXT_LIMIT} value={editor.note.text}
          onChange={event => setEditor({ ...editor, note: { ...editor.note, text: event.target.value } })}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }} />
        {error && <div role="alert">{error}</div>}
        <div className="comment-editor-footer">
          <label>
            <input type="checkbox" checked={editor.attach}
              onChange={event => setEditor({ ...editor, attach: event.target.checked })} />
            <Check size={13} weight="bold" aria-hidden="true" />
            Добавить в чат
          </label>
          {editor.existing && (pending ? <DeleteButton task={pending} /> :
            <button type="button" title="Удалить комментарий" aria-label="Удалить комментарий"
              onClick={() => {
                const original = notes.find(entry => entry.note.id === editor.note.id)?.note;
                if (original) deletion.start(original.id, original.text, original);
              }}>
              <Trash size={16} />
            </button>)}
          {!pending && (
            <button type="submit" disabled={!editor.note.text.trim()}
              title="Сохранить комментарий · Enter" aria-label="Сохранить комментарий">
              <ArrowUp size={18} />
            </button>
          )}
        </div>
      </form>}
    </div>
  );
}
