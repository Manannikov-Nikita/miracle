import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from "react";
import { z } from "zod";
import {
  agentCommentSchema, agentCommentsSchema, COMMENT_LIMIT, type AgentComment, type CommentTarget,
} from "../../shared/agent-comments";
import { useProjectSync } from "../agents/ProjectSync";
import { openAgentObjectLink } from "../agents/AgentWindowBridge";
import { NotifyContext } from "../notifications";
import "./comments.css";

const entrySchema = z.object({ note: agentCommentSchema, drafts: z.array(z.string()) });
type Entry = z.infer<typeof entrySchema>;
const empty: Entry[] = [];
function readEntries(raw: string | null): Entry[] {
  try {
    const data: unknown = JSON.parse(raw || "[]");
    if (Array.isArray(data)) return data.flatMap(entry => {
      const parsed = entrySchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    });
  } catch { /* Older or damaged local preferences should not block an editor. */ }
  return [];
}

export const draftAddress = (tabKey: string, chatId?: string) =>
  chatId ? "chat:" + chatId : "tab:" + tabKey;

function createActions(
  entries: () => Entry[],
  write: (next: Entry[]) => void,
  active: () => string | undefined,
  reveal: (note?: AgentComment) => void,
) {
  function replace(id: string, update: (entry: Entry) => Entry) {
    write(entries().map(item => item.note.id === id ? update(item) : item));
  }
  return {
    active,
    focused: () => reveal(),
    save(note: AgentComment, draft: string | undefined, attach: boolean) {
      const parsed = agentCommentSchema.safeParse(note);
      if (!parsed.success) throw new Error("Не удалось определить место комментария. Выберите его заново.");
      const previous = entries().find(item => item.note.id === note.id);
      if (attach && !draft) throw new Error("Чат ещё загружается. Повторите добавление или снимите галочку.");
      if (attach && draft) {
        const other = entries().filter(item => item.drafts.includes(draft) && item.note.id !== note.id);
        if (other.length >= COMMENT_LIMIT)
          throw new Error("В одно сообщение можно добавить до " + COMMENT_LIMIT + " комментариев.");
        const batch = agentCommentsSchema.safeParse([...other.map(item => item.note), parsed.data]);
        if (!batch.success) throw new Error(batch.error.issues[0].message);
      }
      const drafts = previous?.drafts.filter(key => key !== draft) ?? [];
      if (attach && draft) drafts.push(draft);
      const entry = { note: parsed.data, drafts };
      if (previous) replace(note.id, () => entry);
      else write([...entries(), entry]);
    },
    remapCells(connectionId: string, path: string,
      remap: (cell: { id: string; index: number }) => { id: string; index: number }) {
      const previous = entries();
      const next = previous.map(item => {
        const { target } = item.note;
        if (target.kind !== "notebook" || target.connectionId !== connectionId || target.path !== path) return item;
        const cells = target.cells.map(remap);
        if (cells.every((cell, i) => cell === target.cells[i])) return item;
        return { ...item, note: { ...item.note, target: { ...target, cells } } };
      });
      if (next.some((item, index) => item !== previous[index])) write(next);
    },
    remove(id: string) {
      write(entries().filter(item => item.note.id !== id));
    },
    detach(key: string, id?: string) {
      write(entries().map(item => (!id || item.note.id === id) && item.drafts.includes(key)
        ? { ...item, drafts: item.drafts.filter(draft => draft !== key) } : item));
    },
    move(from: string, to: string) {
      if (from === to || !entries().some(item => item.drafts.includes(from))) return;
      write(entries().map(item => item.drafts.includes(from)
        ? { ...item, drafts: [...new Set(item.drafts.map(key => key === from ? to : key))] } : item));
    },
    sent(keys: string[], notes: AgentComment[]) {
      // A steer can stay in flight while the user edits another comment or adds a new one.
      if (!notes.length) return;
      const submitted = new Map(notes.map(note => [note.id, note.text]));
      write(entries().map(item => submitted.get(item.note.id) === item.note.text
        ? { ...item, drafts: item.drafts.filter(draft => !keys.includes(draft)) } : item));
    },
    async show(note: AgentComment) {
      const { target } = note;
      if (target.kind === "notebook") {
        await openAgentObjectLink({ kind: "notebook", connectionId: target.connectionId,
          path: target.path, cellId: target.cells[0]?.id });
      } else {
        const nodeId = target.nodes[0]?.id;
        const link = { id: target.boardId, nodeId, edgeId: nodeId ? undefined : target.edges[0]?.id };
        await openAgentObjectLink(target.kind === "presentation"
          ? { ...link, kind: "presentation", slideId: target.slideId } : { ...link, kind: "board" });
      }
      reveal(note);
    },
  };
}

const Comments = createContext<{
  entries: Entry[];
  actions: ReturnType<typeof createActions>;
  focus?: { note: AgentComment };
} | null>(null);
export const useComments = () => useContext(Comments);
export function useCommentDraft(key: string) {
  const store = useComments();
  const entries = store?.entries ?? empty;
  return useMemo(() => entries.filter(item => item.drafts.includes(key)).map(item => item.note),
    [key, entries]);
}

export function CommentProvider({ workspaceId, activeDraft, children }: {
  workspaceId: string;
  activeDraft: () => string | undefined;
  children: ReactNode;
}) {
  const storage = "miracle:comments:v1:" + workspaceId;
  const notify = useContext(NotifyContext);
  const project = useProjectSync();
  const [entries, setEntries] = useState<Entry[]>(() => {
    try { return readEntries(localStorage.getItem(storage)); } catch { return []; }
  });
  const latest = useRef(entries);
  const current = useRef(activeDraft);
  current.current = activeDraft;
  const [focus, setFocus] = useState<{ note: AgentComment }>();
  const write = useCallback((next: Entry[]) => {
    latest.current = next;
    setEntries(next);
    try {
      localStorage.setItem(storage, JSON.stringify(next));
    } catch {
      notify("Комментарии доступны только до закрытия страницы. Нет места для сохранения.", "error");
    }
  }, [storage, notify]);
  const actions = useMemo(() => createActions(
    () => latest.current, write, () => current.current(), note => setFocus(note && { note }),
  ), [write]);
  useEffect(() => {
    function changed(event: StorageEvent) {
      if (event.key !== storage) return;
      latest.current = readEntries(event.newValue);
      setEntries(latest.current);
    }
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [storage]);
  useEffect(() => project?.subscribe(event => {
    if (event.type !== "jupyter.changed" || !event.entityId) return;
    const change = event.data as { previousPath?: string; path?: string; directory?: boolean } | null;
    if (!change?.previousPath || !change.path) return;
    const { path, previousPath, directory } = change;
    const after = latest.current.map(item => {
      const { target } = item.note;
      if (target.kind !== "notebook" || target.connectionId !== event.entityId ||
          (directory ? !target.path.startsWith(previousPath + "/") : target.path !== previousPath)) return item;
      const next: CommentTarget = { ...target, path: path + target.path.slice(previousPath.length) };
      return { ...item, note: { ...item.note, target: next } };
    });
    if (after.some((item, index) => item !== latest.current[index])) write(after);
  }), [project, write]);
  const value = useMemo(() => ({ entries, actions, focus }), [entries, actions, focus]);
  return <Comments.Provider value={value}>{children}</Comments.Provider>;
}
