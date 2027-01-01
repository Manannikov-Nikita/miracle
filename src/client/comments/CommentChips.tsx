import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChartBar, ChatCircleText, Check, FileCode, FrameCorners, ImageSquare, MapPin, PencilSimple,
  Selection, Shapes, Table, TextT, Trash, X,
} from "@phosphor-icons/react";
import { commentLabel, COMMENT_TEXT_LIMIT, type AgentComment, type CommentTarget } from "../../shared/agent-comments";
import { useComments } from "./Comments";
import { NotifyContext } from "../notifications";

function TargetIcon({ target }: { target: CommentTarget }) {
  const icon = () => {
    if (target.kind === "notebook") return FileCode;
    if (target.box.width || target.box.height || target.nodes.length + target.edges.length > 1) return Selection;
    switch (target.nodes[0]?.kind) {
      case "image": return ImageSquare;
      case "frame": return FrameCorners;
      case "function-plot": case "chart": return ChartBar;
      case "table": case "result": return Table;
      case "text": case "note": case "markdown": return TextT;
      default: return target.nodes.length || target.edges.length ? Shapes : MapPin;
    }
  };
  const Icon = icon();
  return <Icon size={16} aria-hidden="true" />;
}

export default function CommentChips({ notes, draft }: { notes: AgentComment[]; draft?: string }) {
  const store = useComments();
  const notify = useContext(NotifyContext);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [text, setText] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  function close() {
    setOpen(false);
    setEditing(undefined);
  }
  useLayoutEffect(() => {
    const button = trigger.current, list = panel.current;
    if (!open || !button || !list) return;
    function place() {
      const area = button!.getBoundingClientRect();
      if (!area.width || area.bottom < 0 || area.top > window.innerHeight) { close(); return; }
      const top = area.top, bottom = window.innerHeight - area.bottom;
      const above = top > bottom;
      const style = list!.style;
      style.left = Math.max(10, Math.min(area.left, window.innerWidth - list!.offsetWidth - 10)) + "px";
      style.maxHeight = Math.max(80, (above ? top : bottom) - 16) + "px";
      style.top = above ? "auto" : (area.bottom + 5) + "px";
      style.bottom = above ? (window.innerHeight - top + 5) + "px" : "auto";
    }
    function outside(event: Event) {
      if (event.target instanceof Node && !list!.contains(event.target) && !button!.contains(event.target)) close();
    }
    place();
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    list.focus({ preventScroll: true });
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [open]);
  useEffect(() => { if (!notes.length) close(); }, [notes.length]);
  if (!notes.length || !store) return null;
  const { actions } = store;
  function save(note: AgentComment) {
    if (!draft || !text.trim()) return;
    try {
      actions.save({ ...note, text }, draft, true);
      setEditing(undefined);
    } catch (reason) { notify((reason as Error).message, "error"); }
  }
  return <div className="comment-chips">
    <button ref={trigger} type="button" className="comment-chip" aria-expanded={open}
      aria-controls={open ? id : undefined} aria-haspopup="dialog"
      aria-label={"Комментарии · " + notes.length} onClick={() => open ? close() : setOpen(true)}>
      <ChatCircleText size={16} />
      <span>{notes[0].text}</span>
      {notes.length > 1 && <strong>+{notes.length - 1}</strong>}
    </button>
    {open && createPortal(
      <div className="comment-list nokey" id={id} role="dialog" aria-label="Комментарии"
        tabIndex={-1} ref={panel} onKeyDown={event => {
          event.stopPropagation();
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (editing) setEditing(undefined);
          else { close(); trigger.current?.focus(); }
        }}>
        {notes.map(note => <div className="comment-list-item" key={note.id}>
          <div className="comment-list-line">
            <button type="button" className="comment-target" title={"Перейти · " + commentLabel(note.target)}
              onClick={() => {
                close();
                requestAnimationFrame(() => void actions.show(note).catch(reason => notify(reason.message, "error")));
              }}>
              <TargetIcon target={note.target} />
              <span>{commentLabel(note.target)}</span>
            </button>
            {draft && (editing === note.id ? <>
              <button type="button" title="Сохранить" aria-label="Сохранить" disabled={!text.trim()} onClick={() => save(note)}>
                <Check size={16} />
              </button>
              <button type="button" title="Отменить" aria-label="Отменить" onClick={() => setEditing(undefined)}>
                <X size={16} />
              </button>
            </> : <>
              <button type="button" aria-label="Изменить комментарий" title="Изменить комментарий"
                onClick={() => { setEditing(note.id); setText(note.text); }}>
                <PencilSimple size={16} />
              </button>
              <button type="button" aria-label="Убрать из сообщения" title="Убрать из сообщения"
                onClick={() => actions.detach(draft, note.id)}>
                <Trash size={16} />
              </button>
            </>)}
          </div>
          {editing === note.id ? <textarea autoFocus value={text} aria-label="Изменить комментарий"
            maxLength={COMMENT_TEXT_LIMIT} onChange={event => setText(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                save(note);
              }
            }} /> : <p>{note.text}</p>}
        </div>)}
        {draft && notes.length > 1 && <footer><button type="button"
          onClick={() => { actions.detach(draft); close(); }}>Убрать все из сообщения</button></footer>}
      </div>, document.body,
    )}
  </div>;
}
