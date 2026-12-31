import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentChat,
  AgentConversation,
  AgentMessage,
  AgentProfile,
  AgentTurn,
  AgentTargetContext,
  AgentImageInput,
  AgentModelSettings,
  AgentPermissionMode,
  ProjectContext,
} from "../../shared/agents";
import { appendAgentText, type AgentTextDelta } from "../../shared/agents";
import { api, json } from "../api";
import type { TabStatus } from "../components/TabStatus";
import { readSqlFormatLayers, type SqlFormatLayers } from "../sql-format-preferences";
import { readAppearance, readBoardBackground } from "../appearance";
import { readFonts } from "../font-preferences";
import { defaultFonts } from "../../shared/font-preferences";
import { getProjectSettings, readLibrary } from "../shared-settings";
import { waitingForAnswer } from "./AgentQuestion";
import { useProjectSync, type ProjectSync } from "./ProjectSync";
import type { AgentContextUpdate } from "../../shared/agent-context";
import type { WalkthroughAction } from "../../shared/agent-walkthrough";
type Snapshot<T> = { value: T; cursor?: number };
type AgentState = { activeTurn: AgentTurn | null; activeTurns?: AgentTurn[] };
function readAgentAppearance() {
  const { settings } = getProjectSettings();
  const { text, shape, table, textStyles } = readFonts();
  const customized = textStyles || text !== defaultFonts.text ||
    shape !== defaultFonts.shape || table !== defaultFonts.table;
  const view = {
    theme: readAppearance(), boardBackground: readBoardBackground(),
    ...(!settings?.fonts && customized && { fonts: { text, shape, table, textStyles } }),
  };
  // The server reads project overrides directly, including edits during a turn.
  if (settings?.palettes) return view;
  try {
    const palettes = readLibrary();
    return palettes.colors.length || palettes.sets.length ? { ...view, palettes } : view;
  } catch {
    // A damaged or inaccessible personal library must never prevent sending.
    return view;
  }
}
const outcomes = {
  completed: { state: "success", label: "Задача выполнена" },
  failed: { state: "error", label: "Ошибка выполнения" },
  interrupted: { state: "interrupted", label: "Выполнение прервано" },
  cancelled: { state: "cancelled", label: "Выполнение отменено" },
} satisfies Record<Exclude<AgentTurn["status"], "running" | "waiting">, TabStatus>;
async function readSnapshot<T>(path: string, paged = false): Promise<Snapshot<T>> {
  let cursor: number | undefined;
  const value = await api<T>(path, { ...(paged && { headers: { "X-Miracle-History": "paged" } }), onEventCursor: id => { cursor = id; } });
  return { value, cursor };
}
// Restoring tabs and reconnecting the event stream refresh every chat in the
// same dispatch. Share just that batch of directory reads, never transcripts.
function sharedRead<T>(read: () => Promise<T>) {
  const pending = new WeakMap<ProjectSync, Promise<T>>();
  return (project: ProjectSync | null) => {
    if (!project) return read();
    const request = pending.get(project);
    if (request) return request;
    const value = read();
    pending.set(project, value);
    queueMicrotask(() => pending.delete(project));
    return value;
  };
}
const readProfiles = sharedRead(() => api<AgentProfile[]>("/api/agent-profiles"));
const readDirectory = sharedRead(() => Promise.all([
  readSnapshot<AgentChat[]>("/api/chats"),
  readSnapshot<AgentState>("/api/agent-state"),
  api<ProjectContext>("/api/project"),
]));
const covered = (event: number | undefined, snapshot: number | undefined) =>
  event !== undefined && snapshot !== undefined && event <= snapshot;

export function turnEnded(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "AGENT_TURN_ENDED";
}

function latestMessage(current: AgentMessage, incoming: AgentMessage) {
  const before = current.details?.walkthrough?.revision;
  const after = incoming.details?.walkthrough?.revision;
  return before !== undefined && after !== undefined && before > after
    ? current
    : incoming;
}
function replaceTurn(turns: AgentTurn[], turn: AgentTurn) {
  const index = turns.findIndex(item => item.id === turn.id);
  if (index < 0) return [...turns, turn];
  const next = turns.slice();
  next[index] = turn;
  return next;
}

// A chat has at most one running or waiting turn. A late completion of the
// previous turn must not clear a newer turn in the same chat.
function updateActiveTurn(turns: AgentTurn[], turn: AgentTurn) {
  if (turn.status !== "running" && turn.status !== "waiting")
    return turns.filter(item => item.id !== turn.id);
  const index = turns.findIndex(item => item.chatId === turn.chatId);
  if (index < 0) return [...turns, turn];
  const next = turns.slice();
  next[index] = turn;
  return next;
}

type ChatUpdate = AgentChat | Pick<AgentChat, "id" | "updatedAt">;
function mergeChat(previous: AgentChat | undefined, change: ChatUpdate) {
  if ("profileId" in change) return change;
  return previous && previous.updatedAt < change.updatedAt ? { ...previous, ...change } : previous;
}

function upsertChat(chats: AgentChat[], chat: AgentChat) {
  const index = chats.findIndex((item) => item.id === chat.id);
  if (index >= 0 && chats[index].updatedAt === chat.updatedAt) {
    const next = chats.slice();
    next[index] = chat;
    return next;
  }
  const next = chats.filter((item) => item.id !== chat.id);
  // New activity goes first even when two events have the same timestamp.
  // The early return above preserves order for metadata-only refreshes.
  const position = next.findIndex((item) => item.updatedAt <= chat.updatedAt);
  next.splice(position === -1 ? next.length : position, 0, chat);
  return next;
}

/** Omit the argument to restore the most recent chat, or pass "" for a fresh tab. */
export function useAgentChat(initialChatId?: string) {
  const project = useProjectSync();
  const [resolvedApprovals, setResolvedApprovals] = useState(
    new Map<string, "allow" | "deny">(),
  );
  const [profiles, setProfiles] = useState<AgentProfile[]>([]),
    [chats, setChats] = useState<AgentChat[]>([]);
  const [projectRoot, setProjectRoot] = useState(""),
    [selected, setSelected] = useState(initialChatId ?? "");
  const [conversation, setConversation] = useState<AgentConversation | null>(
      null,
    ),
    [activeTurns, setActiveTurns] = useState<AgentTurn[]>([]);
  const active = activeTurns.find(turn => turn.chatId === selected) ?? null;
  const [completion, setCompletion] = useState<{ chatId: string; outcome: TabStatus }>();
  const liveTurn = useRef<string | undefined>(undefined);
  const trackTurn = useCallback((id: string | undefined) => {
    liveTurn.current = id;
    setCompletion(undefined);
  }, []);
  useEffect(() => {
    if (active) trackTurn(active.id);
  }, [active?.id, trackTurn]);
  const awaitingAnswer = active?.status === "waiting" && conversation?.chat.id === selected &&
    waitingForAnswer(conversation.messages, active);
  const tabStatus = useMemo<TabStatus | undefined>(() => {
    if (active?.status === "waiting")
      return { state: "waiting", label: awaitingAnswer ? "Ожидает ответа" : "Ожидает разрешения" };
    if (active) return { state: "running", label: "Работает" };
    if (completion?.chatId !== selected) return;
    return {
      ...completion.outcome,
      dismiss: () => setCompletion(current => current === completion ? undefined : current),
    };
  }, [active, awaitingAnswer, completion, selected]);
  const [error, setError] = useState(""),
    [connectionError, setConnectionError] = useState(""),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false);
  const [unread, setUnread] = useState(false),
    [open, setOpen] = useState(false);
  const show = useCallback(() => {
    setOpen(true);
    setUnread(false);
  }, []);
  const close = useCallback(() => setOpen(false), []);
  const [newPermissionMode, setNewPermissionMode] = useState<AgentPermissionMode>("manual");
  const permissionDraft = useRef<AgentPermissionMode>("manual");
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [interactionBusy, setInteractionBusy] = useState(false);
  const [modelSettingsBusy, setModelSettingsBusy] = useState(false);
  const [newModelDraft, setNewModelDraft] = useState<{
    profileId: string;
    settings?: AgentModelSettings;
  }>({ profileId: "" });
  const modelDraftRef = useRef(newModelDraft);
  const modelSaving = useRef<{ chatId: string; promise: Promise<void> } | null>(
    null,
  );
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const chatEpoch = useRef(0);
  // Fold only events that race the current HTTP snapshot into its response.
  const listUpdates = useRef<Map<string, Snapshot<ChatUpdate>> | null>(null);
  const listCursor = useRef<number | undefined>(undefined);
  const chatCursors = useRef(new Map<string, number>());
  const currentTranscript = useRef<{ id: string; cursor?: number } | null>(null);
  const stateCursor = useRef<number | undefined>(undefined);
  // A transcript or a live update can be newer than the global state for
  // just one chat. Preserve that chat without discarding the other results.
  const turnCursors = useRef(new Map<string, number>());
  const pendingTurnChanges = useRef<Set<string> | null>(null);
  const streamed = useRef<AgentMessage | undefined>(undefined);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const transcriptRead = useRef<{
    id: string;
    turns: Map<string, Snapshot<AgentTurn>>;
    messages: Map<string, Snapshot<AgentMessage>>;
    deltas: Snapshot<AgentTextDelta>[];
  } | null>(null);
  const approvalSaving = useRef<{ chatId: string; promise: Promise<void> } | null>(null);
  const selectedRef = useRef(selected);
  const selectionVersion = useRef(0);
  selectedRef.current = selected;
  const activeTurnsRef = useRef(activeTurns);
  activeTurnsRef.current = activeTurns;
  const openRef = useRef(open);
  openRef.current = open;
  const mounted = useRef(true);
  const initialized = useRef(initialChatId !== undefined);
  const startupRead = useRef<Promise<void> | null>(null);
  const profileRead = useRef(0);
  const terminalTurns = useRef(new Set<string>());
  const contextEpoch = useRef(0);
  const contextUpdates = useRef(
    new Map<string, AgentContextUpdate & { epoch: number; eventId: number }>(),
  );
  const applyContextUpdate = (message: AgentMessage, after = -1) => {
    const update = contextUpdates.current.get(message.id);
    const snapshot = currentTranscript.current;
    return update && update.chatId === message.chatId && update.epoch > after &&
      !(snapshot?.id === message.chatId && covered(update.eventId, snapshot.cursor))
      ? {
          ...message,
          details: { ...message.details, contextUsage: update.contextUsage },
        }
      : message;
  };
  const setModelProfile = useCallback((profileId: string) => {
    if (modelDraftRef.current.profileId === profileId) return;
    modelDraftRef.current = { profileId };
    setNewModelDraft(modelDraftRef.current);
  }, []);
  const selectChat = useCallback((id: string) => {
    initialized.current = true;
    selectionVersion.current++;
    if (selectedRef.current !== id) {
      setUnread(false);
      trackTurn(undefined);
      contextUpdates.current.clear();
    }
    selectedRef.current = id;
    setSelected(id);
    if (!id) {
      permissionDraft.current = "manual";
      setNewPermissionMode("manual");
      modelDraftRef.current = { profileId: modelDraftRef.current.profileId };
      setNewModelDraft(modelDraftRef.current);
    }
  }, [trackTurn]);
  const sendRequests = useRef(
    new Map<
      string,
      {
        chatId: string;
        turnId?: string;
        sqlFormat?: SqlFormatLayers;
        colorContext?: ReturnType<typeof readAgentAppearance>;
        context: import("../../shared/agents").AgentTargetContext;
      }
    >(),
  );
  const receiveChat = useCallback((change: ChatUpdate, cursor?: number) => {
    if (covered(cursor, listCursor.current) || covered(cursor, chatCursors.current.get(change.id))) return;
    if (cursor !== undefined && "profileId" in change) chatCursors.current.set(change.id, cursor);
    const pending = listUpdates.current;
    if (pending) {
      // A newer activity timestamp must not promote older settings past the snapshot.
      const key = ("profileId" in change ? "chat:" : "activity:") + change.id;
      const buffered = pending.get(key);
      if ("profileId" in change || !buffered || buffered.value.updatedAt < change.updatedAt) {
        pending.delete(key);
        pending.set(key, { value: change, cursor });
      }
    }
    const previous = chatsRef.current.find(chat => chat.id === change.id);
    const chat = mergeChat(previous, change);
    if (!chat || chat === previous) return;
    if ("profileId" in change) chatEpoch.current++;
    chatsRef.current = upsertChat(chatsRef.current, chat);
    setChats(chatsRef.current);
    setConversation(current => current?.chat.id === chat.id ? { ...current, chat } : current);
  }, []);
  const refreshProfiles = useCallback(async () => {
    const sequence = ++profileRead.current;
    const profiles = await readProfiles(project);
    if (mounted.current && sequence === profileRead.current) setProfiles(profiles);
  }, [project]);
  const refresh = useCallback(async () => {
    const turnChanges = new Set<string>();
    pendingTurnChanges.current = turnChanges;
    const changes = new Map<string, Snapshot<ChatUpdate>>();
    listUpdates.current = changes;
    try {
      const [, [list, state, context]] = await Promise.all([
        refreshProfiles(),
        readDirectory(project),
      ]);
      if (!mounted.current || changes !== listUpdates.current) return;
      const s = state.value;
      let c = list.value;
      listCursor.current = list.cursor;
      for (const [id, cursor] of chatCursors.current)
        if (covered(cursor, list.cursor)) chatCursors.current.delete(id);
      for (const { value: change, cursor } of changes.values()) {
        if (covered(cursor, list.cursor)) continue;
        const chat = mergeChat(c.find(item => item.id === change.id), change);
        if (chat) c = upsertChat(c, chat);
      }
      chatEpoch.current++;
      chatsRef.current = c;
      setChats(c);
      setConversation((current) => {
        const chat = c.find((item) => item.id === current?.chat.id);
        return current && chat ? { ...current, chat } : current;
      });
      stateCursor.current = state.cursor;
      for (const [id, cursor] of turnCursors.current)
        if (covered(cursor, state.cursor)) turnCursors.current.delete(id);
      const keep = state.cursor === undefined ? turnChanges : new Set(turnCursors.current.keys());
      const running = s.activeTurns ?? (s.activeTurn ? [s.activeTurn] : []);
      const next = running.filter(turn => !keep.has(turn.chatId) && !terminalTurns.current.has(turn.id));
      setActiveTurns(current => [...next, ...current.filter(turn => keep.has(turn.chatId))]);
      setProjectRoot(context.projectRoot);
      const firstLoad = !initialized.current;
      initialized.current = true;
      const initial = firstLoad ? running[0]?.chatId || c[0]?.id || "" : "";
      setSelected(id => c.some(x => x.id === id) ? id : initial);
    } finally {
      if (listUpdates.current === changes) listUpdates.current = null;
      if (pendingTurnChanges.current === turnChanges) pendingTurnChanges.current = null;
    }
  }, [project, refreshProfiles]);
  const receiveMessage = useCallback((incoming: AgentMessage, cursor?: number) => {
    const snapshot = currentTranscript.current;
    if (snapshot?.id === incoming.chatId && covered(cursor, snapshot.cursor)) return;
    const pending = transcriptRead.current;
    if (pending?.id === incoming.chatId) {
      const previous = pending.messages.get(incoming.id);
      pending.messages.set(incoming.id, { value: previous ? latestMessage(previous.value, incoming) : incoming, cursor });
    }
    if (selectedRef.current !== incoming.chatId) return;
    if (incoming.role === "assistant") streamed.current = incoming;
    const message = incoming.details?.contextUsage === undefined ? applyContextUpdate(incoming) : incoming;
    setConversation(current => {
      if (current?.chat.id !== message.chatId) return current;
      const index = current.messages.at(-1)?.id === message.id
        ? current.messages.length - 1
        : current.messages.findIndex(item => item.id === message.id);
      const messages = current.messages.slice();
      if (index < 0) messages.push(message);
      else messages[index] = latestMessage(messages[index], message);
      return { ...current, messages };
    });
  }, []);
  const loadConversation = useCallback(async function load(id: string): Promise<void> {
    if (id !== selectedRef.current) return;
    if (!id) {
      transcriptRead.current = null;
      currentTranscript.current = null;
      setConversation(null);
      return;
    }
    const read = { id, turns: new Map<string, Snapshot<AgentTurn>>(), messages: new Map<string, Snapshot<AgentMessage>>(), deltas: [] as Snapshot<AgentTextDelta>[] };
    transcriptRead.current = read;
    const contextAtRead = contextEpoch.current, metadataEpoch = chatEpoch.current;
    try {
      const { value, cursor } = await readSnapshot<AgentConversation>(`/api/chats/${encodeURIComponent(id)}`, true);
      if (!mounted.current || transcriptRead.current !== read || id !== selectedRef.current) return;
      const knownChat = chatsRef.current.find(item => item.id === id);
      currentTranscript.current = { id, cursor };
      const useKnown = cursor === undefined ? metadataEpoch !== chatEpoch.current :
        covered(cursor, listCursor.current) || covered(cursor, chatCursors.current.get(id));
      const chat = useKnown && knownChat ? knownChat : knownChat && knownChat.updatedAt > value.chat.updatedAt
        ? { ...value.chat, updatedAt: knownChat.updatedAt } : value.chat;
      if (!useKnown && knownChat) receiveChat(chat, cursor);
      let messages = value.messages;
      if (read.messages.size) {
        const merged = new Map(messages.map(message => [message.id, message]));
        for (const { value: message, cursor: eventId } of read.messages.values()) {
          if (covered(eventId, cursor)) continue;
          const saved = merged.get(message.id);
          // Later live text may omit the usage snapshot returned with history.
          const incoming = saved?.details?.contextUsage !== undefined && message.details?.contextUsage === undefined
            ? { ...message, details: { ...message.details, contextUsage: saved.details.contextUsage } }
            : message;
          merged.set(message.id, saved ? latestMessage(saved, incoming) : incoming);
        }
        messages = [...merged.values()];
      }
      if (read.deltas.length) {
        const byId = new Map(messages.map((message, index) => [message.id, index]));
        for (const { value: delta, cursor: eventId } of read.deltas) {
          if (covered(eventId, cursor)) continue;
          const index = byId.get(delta.id);
          const base = index === undefined ? undefined : messages[index];
          const content = base?.role === "assistant" ? appendAgentText(base.content, delta) : undefined;
          if (!base || index === undefined || content === undefined) {
            // Read after the gap. A committed SSE event always precedes its
            // next HTTP cursor, even when the previous snapshot was in flight.
            return await load(id);
          }
          messages[index] = { ...base, content };
        }
      }
      streamed.current = undefined;
      for (let index = messages.length - 1; index >= 0; index--) {
        if (messages[index].role === "assistant") { streamed.current = messages[index]; break; }
      }
      let turns = value.turns;
      if (read.turns.size) {
        const merged = new Map(turns.map(turn => [turn.id, turn]));
        for (const { value: turn, cursor: eventId } of read.turns.values())
          if (!covered(eventId, cursor)) merged.set(turn.id, turn);
        turns = [...merged.values()];
      }
      if (cursor !== undefined && !covered(cursor, stateCursor.current) && !covered(cursor, turnCursors.current.get(id))) {
        turnCursors.current.set(id, cursor);
        pendingTurnChanges.current?.add(id);
        const running = turns.find(turn => turn.status === "running" || turn.status === "waiting");
        setActiveTurns(current => running
          ? updateActiveTurn(current, running)
          : current.filter(turn => turn.chatId !== id));
      }
      setConversation({ ...value, chat, turns, messages: messages.map(message => applyContextUpdate(message, contextAtRead)) });
      for (const [messageId, update] of contextUpdates.current)
        if (update.chatId === id && (update.epoch <= contextAtRead || covered(update.eventId, cursor))) contextUpdates.current.delete(messageId);
    } catch (error) {
      if (mounted.current && transcriptRead.current === read && selectedRef.current === id)
        throw error;
    } finally {
      if (transcriptRead.current === read) transcriptRead.current = null;
    }
  }, [receiveChat]);
  const loadEarlier = async () => {
    if (loadingEarlier || !conversation?.earlierThan) return;
    const { earlierThan, chat } = conversation;
    setLoadingEarlier(true);
    try {
      const earlier = await api<AgentConversation>(
        `/api/chats/${encodeURIComponent(chat.id)}?before=${earlierThan}`,
      );
      if (!mounted.current || selectedRef.current !== chat.id) return;
      setConversation(current => {
        if (current?.chat.id !== chat.id || current.earlierThan !== earlierThan) return current;
        const seen = new Set(current.messages.map(message => message.id));
        return {
          ...current, earlierThan: earlier.earlierThan,
          turns: [...earlier.turns, ...current.turns],
          messages: [...earlier.messages.filter(message => !seen.has(message.id)), ...current.messages],
        };
      });
    } catch (error) {
      if (mounted.current && selectedRef.current === chat.id) setError((error as Error).message);
    } finally {
      if (mounted.current) setLoadingEarlier(false);
    }
  };
  // Refreshing just the directory won't retry a failed transcript read when
  // the selection is unchanged. Newly listed chats load via the effect below.
  const reconnect = useCallback(async () => {
    const id = selectedRef.current;
    const listed = chatsRef.current.some(chat => chat.id === id);
    setConnectionError("");
    try {
      await refresh();
      if (listed && chatsRef.current.some(chat => chat.id === id))
        await loadConversation(id);
    } catch (e) {
      setConnectionError((e as Error).message);
    }
  }, [refresh, loadConversation]);
  useEffect(() => {
    mounted.current = true;
    startupRead.current = refresh();
    void startupRead.current
      .catch((e) => setConnectionError(e.message))
      .finally(() => setLoading(false));
    return () => {
      mounted.current = false;
    };
  }, [refresh]);
  const selectedInHistory = chats.some(chat => chat.id === selected);
  useEffect(() => {
    streamed.current = undefined;
    setConversation(null);
    if (!selected || selectedInHistory)
      void loadConversation(selected).catch((e) => setConnectionError(e.message));
  }, [selected, selectedInHistory, loadConversation]);
  useEffect(() => {
    if (!project) return;
    const unsubscribeReconnect = project.onReconnect(firstConnection => {
      if (firstConnection && startupRead.current) {
        void startupRead.current.catch(() => { if (mounted.current) return reconnect(); });
        return;
      }
      void reconnect();
    });
    const unsubscribe = project.subscribe((event) => {
      if (event.type === "agent.context.updated") {
        const update = event.data as AgentContextUpdate;
        if (
          !update?.chatId ||
          update.chatId !== selectedRef.current ||
          !update.messageId ||
          update.contextUsage === undefined
        )
          return;
        if (currentTranscript.current?.id === update.chatId && covered(event.id, currentTranscript.current.cursor)) return;
        contextUpdates.current.set(update.messageId, {
          ...update,
          epoch: ++contextEpoch.current,
          eventId: event.id,
        });
        setConversation((current) =>
          current?.chat.id === update.chatId
            ? {
                ...current,
                messages: current.messages.map((message) =>
                  message.id === update.messageId ? applyContextUpdate(message) : message,
                ),
              }
            : current,
        );
      }
      if (event.type === "turn.updated") {
        const turn = event.data as AgentTurn;
        const { status } = turn;
        const fresh = !covered(event.id, stateCursor.current) && !covered(event.id, turnCursors.current.get(turn.chatId));
        const running = status === "running" || status === "waiting";
        const ended = terminalTurns.current.has(turn.id);
        if (fresh) {
          turnCursors.current.set(turn.chatId, event.id);
          pendingTurnChanges.current?.add(turn.chatId);
          if (!running) terminalTurns.current.add(turn.id);
          else if (ended) return;
          setActiveTurns(current => updateActiveTurn(current, turn));
        }
        if (turn.chatId !== selectedRef.current) return;
        // A fast turn can start and finish in one render. Track events directly
        // and never promote an old transcript entry to a new tab notification.
        if (running) {
          if (fresh) trackTurn(turn.id);
        } else if (!ended && (liveTurn.current ? liveTurn.current === turn.id : fresh)) {
          liveTurn.current = undefined;
          setCompletion({ chatId: turn.chatId, outcome: outcomes[status] });
        }
        if (currentTranscript.current?.id === turn.chatId && covered(event.id, currentTranscript.current.cursor)) return;
        if (!openRef.current) setUnread(true);
        const read = transcriptRead.current;
        if (read?.id === turn.chatId) read.turns.set(turn.id, { value: turn, cursor: event.id });
        setConversation(current => current?.chat.id === turn.chatId
          ? { ...current, turns: replaceTurn(current.turns, turn) } : current);
      }
      if (event.type === "agent.delta") {
        const delta = event.data as AgentTextDelta;
        if (delta.chatId !== selectedRef.current) return;
        const snapshot = currentTranscript.current;
        if (snapshot?.id === delta.chatId && covered(event.id, snapshot.cursor)) return;
        if (!openRef.current) setUnread(true);
        const read = transcriptRead.current;
        if (read?.id === delta.chatId) read.deltas.push({ value: delta, cursor: event.id });
        const base = streamed.current;
        const content = base?.id === delta.id ? appendAgentText(base.content, delta) : undefined;
        if (!base || content === undefined) {
          if (read?.id !== delta.chatId)
            void loadConversation(delta.chatId).catch(error => setConnectionError(error.message));
          return;
        }
        if (content !== base.content) receiveMessage({ ...base, content }, event.id);
      }
      if (event.type === "agent.event") {
        const message = event.data as AgentMessage;
        receiveChat({ id: message.chatId, updatedAt: message.createdAt }, event.id);
        if (message.chatId !== selectedRef.current) return;
        if (currentTranscript.current?.id === message.chatId && covered(event.id, currentTranscript.current.cursor)) return;
        if (!openRef.current) setUnread(true);
        receiveMessage(message, event.id);
      }
      if (event.type === "chat.updated") {
        const chat = event.data as AgentChat;
        if (chat?.id && chat.profileId) receiveChat(chat, event.id);
        else void refresh().catch(e => setConnectionError(e.message));
      }
      if (event.type === "profiles.changed")
        void refreshProfiles().catch(e => setConnectionError(e.message));
    });
    return () => {
      unsubscribeReconnect();
      unsubscribe();
    };
  }, [project, refresh, reconnect, receiveChat, receiveMessage, refreshProfiles, loadConversation, trackTurn]);
  const action = async (fn: () => Promise<void>, interaction = false) => {
    const setPending = interaction ? setInteractionBusy : setBusy;
    setPending(true);
    if (!interaction) busyRef.current = true;
    setError("");
    try {
      await fn();
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === "AGENT_CLAUDE_PROJECT_CHANGED") {
        // The composer shows the review link until the profile is trusted again.
        // Keep the draft and require another explicit send after review.
        await refreshProfiles().catch(error => setConnectionError(error.message));
      } else if (code !== "INVALID_QUESTION_ANSWERS") {
        // The question form shows validation feedback next to its submit button.
        setError((e as Error).message);
      }
      throw e;
    } finally {
      setPending(false);
      if (!interaction) busyRef.current = false;
    }
  };
  const create = async (
    profileId: string,
    selection = selectionVersion.current,
    permissionMode = permissionDraft.current,
  ) => {
    const modelSettings =
      modelDraftRef.current.profileId === profileId
        ? modelDraftRef.current.settings
        : undefined;
    const chat = await api<AgentChat>("/api/chats", {
      method: "POST",
      body: json({ profileId, permissionMode, modelSettings }),
    });
    receiveChat(chat);
    // Completing a POST must not navigate away from another selection made
    // while the editor was flushing or the new conversation was being saved.
    if (selection !== selectionVersion.current) return chat;
    selectChat(chat.id);
    permissionDraft.current = "manual";
    setNewPermissionMode("manual");
    modelDraftRef.current = { profileId };
    setNewModelDraft(modelDraftRef.current);
    return chat;
  };
  const patchChat = async (id: string, patch: Pick<AgentChat, "permissionMode" | "modelSettings">) => {
    const before = chatsRef.current.find(chat => chat.id === id);
    const saved = await api<AgentChat>(`/api/chats/${id}`, { method: "PATCH", body: json(patch) });
    if (!mounted.current) return;
    const current = chatsRef.current.find(chat => chat.id === id);
    if (!current || current === before || saved.updatedAt > current.updatedAt) receiveChat(saved);
    else if (saved.updatedAt === current.updatedAt && JSON.stringify(saved) !== JSON.stringify(current)) {
      // Two windows may commit different settings within the same timestamp.
      const list = await api<AgentChat[]>("/api/chats");
      const latest = list.find(chat => chat.id === id);
      if (mounted.current && latest && chatsRef.current.find(chat => chat.id === id) === current)
        receiveChat(latest);
    }
  };
  const setPermissionMode = async (permissionMode: AgentPermissionMode) => {
    const id = selectedRef.current;
    if (busyRef.current) throw new Error("Дождитесь завершения отправки сообщения.");
    if (activeTurnsRef.current.some(turn => turn.chatId === id))
      throw new Error("Дождитесь завершения задачи, чтобы изменить разрешения чата.");
    if (approvalSaving.current) return approvalSaving.current.promise;
    if (!id) {
      permissionDraft.current = permissionMode;
      setNewPermissionMode(permissionMode);
      return;
    }
    setApprovalBusy(true);
    setError("");
    const promise = patchChat(id, { permissionMode }).catch(error => {
      if (mounted.current && selectedRef.current === id) setError((error as Error).message);
      throw error;
    }).finally(() => {
      approvalSaving.current = null;
      if (mounted.current) setApprovalBusy(false);
    });
    approvalSaving.current = { chatId: id, promise };
    return promise;
  };
  const setModelSettings = async (
    settings: AgentModelSettings,
    profileId: string,
  ) => {
    const id = selectedRef.current;
    if (activeTurnsRef.current.some(turn => turn.chatId === id))
      throw new Error(
        "Дождитесь завершения текущей задачи, чтобы изменить модель.",
      );
    if (busyRef.current)
      throw new Error("Дождитесь завершения отправки сообщения.");
    if (modelSaving.current) return modelSaving.current.promise;
    if (!id) {
      modelDraftRef.current = { profileId, settings: { ...settings } };
      setNewModelDraft(modelDraftRef.current);
      return;
    }
    setModelSettingsBusy(true);
    setError("");
    const promise = (async () => {
      try {
        await patchChat(id, { modelSettings: settings });
      } catch (error) {
        if (mounted.current) setError((error as Error).message);
        throw error;
      } finally {
        modelSaving.current = null;
        if (mounted.current) setModelSettingsBusy(false);
      }
    })();
    modelSaving.current = { chatId: id, promise };
    return promise;
  };
  const send = async (
    content: string,
    profileId: string,
    clientRequestId: string,
    onCreated?: (id: string) => void,
    references: Partial<AgentTargetContext> = {},
    images: AgentImageInput[] = [],
  ) =>
    action(async () => {
      const selectedChat = selectedRef.current;
      const selection = selectionVersion.current;
      const settingsWrite = modelSaving.current;
      const permissionsWrite = approvalSaving.current;
      const permissionMode = permissionDraft.current;
      const writes = [settingsWrite, permissionsWrite].filter(write => write?.chatId === selectedChat);
      if (writes.length) await Promise.all(writes.map(write => write?.promise));
      const retry = sendRequests.current.get(clientRequestId);
      // Capture the destination before flushing editor/board writes. A turn
      // ending while prepare() awaits must not turn this input into a new task.
      const activeTurn = activeTurnsRef.current.find(turn => turn.chatId === selectedChat);
      if (retry && retry.chatId !== selectedChat)
        throw new Error("Повторите отправку из исходного чата.");
      const turnId = retry ? retry.turnId : activeTurn?.id;
      // Mutation retries must keep the original formatting, including after a
      // settings change or a steer during an ongoing turn.
      const sqlFormat = retry ? retry.sqlFormat : turnId || content === "/compact"
        ? undefined
        : readSqlFormatLayers();
      const colorContext = retry ? retry.colorContext : content === "/compact" ? undefined : readAgentAppearance();
      const context =
        retry?.context ||
        (content === "/compact" ? {} : await project?.prepare(references)) ||
        structuredClone(references);
      let chatId = retry?.chatId || selectedChat;
      if (!chatId) {
        const chat = await create(profileId, selection, permissionMode);
        chatId = chat.id;
        onCreated?.(chat.id);
      }
      sendRequests.current.set(clientRequestId, { chatId, turnId, context, sqlFormat, colorContext });
      const turn = await api<AgentTurn>(
        turnId
          ? `/api/agent-turns/${turnId}/steer`
          : `/api/chats/${chatId}/messages`,
        {
          method: "POST",
          body: json({
            content, context, clientRequestId, images, colorContext,
            ...(sqlFormat && Object.keys(sqlFormat).length ? { sqlFormat } : {}),
          }),
        },
      ).catch((error) => {
        // Only a definitive rejection frees the next explicit send to start a
        // new turn. A lost response must retry the exact original request.
        if (turnId && turnEnded(error)) {
          sendRequests.current.delete(clientRequestId);
          terminalTurns.current.add(turnId);
          setActiveTurns(current => current.filter(item => item.id !== turnId));
        }
        throw error;
      });
      if (
        ["running", "waiting"].includes(turn.status) &&
        !terminalTurns.current.has(turn.id)
      ) {
        // Live events may already have advanced this turn to a pending prompt.
        // The transcript below can also reach the final event cursor before
        // this running turn gets a render or its event arrives.
        if (selectedRef.current === turn.chatId && !liveTurn.current) trackTurn(turn.id);
        setActiveTurns(current => current.some(item => item.chatId === turn.chatId)
          ? current
          : [...current, turn]);
      }
      sendRequests.current.delete(clientRequestId);
      await loadConversation(chatId).catch((e) => setConnectionError(e.message));
    });
  const selectedChat = chats.find((chat) => chat.id === selected) ??
    (conversation?.chat.id === selected ? conversation.chat : undefined);
  return {
    profiles,
    modelSettings: selected ? selectedChat?.modelSettings : newModelDraft.settings,
    modelSettingsBusy,
    setModelSettings,
    setModelProfile,
    permissionMode: selected ? selectedChat?.permissionMode ?? "manual" : newPermissionMode,
    setPermissionMode,
    approvalBusy,
    interactionBusy,
    resolvedApprovals,
    loadEarlier,
    loadingEarlier,
    chats,
    projectRoot,
    selected,
    setSelected: selectChat,
    conversation: conversation?.chat.id === selected ? conversation : null,
    active,
    activeTurns,
    tabStatus,
    error: connectionError || error,
    connectionError,
    reconnect,
    setError,
    loading,
    busy,
    unread,
    open,
    toggle: () =>
      setOpen((value) => {
        if (!value) setUnread(false);
        return !value;
      }),
    show,
    close,
    refresh,
    refreshProfiles,
    action,
    create,
    send,
    interactWalkthrough: async (
      message: AgentMessage,
      action: WalkthroughAction,
      viewId: string,
    ) => {
      const updated = await api<AgentMessage>(
        `/api/chats/${message.chatId}/walkthroughs/${message.id}`,
        {
          method: "POST",
          body: json({
            action,
            viewId,
            revision: message.details!.walkthrough!.revision,
          }),
        },
      );
      if (!mounted.current || selectedRef.current !== updated.chatId) return;
      receiveMessage(updated);
    },
    answerQuestion: (id: string, answers: Record<string, string[]>) =>
      action(async () => {
        const message = await api<AgentMessage>(`/api/agent-questions/${id}`, {
          method: "POST",
          body: json({ answers }),
        });
        receiveMessage(message);
        await refresh();
      }, true),
    stop: () =>
      action(async () => {
        if (!active || active.chatId !== selectedRef.current) return;
        await api(`/api/agent-turns/${active.id}/cancel`, { method: "POST" });
        await refresh();
      }, true),
    approve: (id: string, decision: "allow" | "deny") =>
      action(async () => {
        await api(`/api/agent-approvals/${id}`, {
          method: "POST",
          body: json({ decision }),
        });
        setResolvedApprovals((items) => new Map(items).set(id, decision));
        await loadConversation(selectedRef.current);
        await refresh();
      }, true),
  };
}
export type AgentChatState = ReturnType<typeof useAgentChat>;
