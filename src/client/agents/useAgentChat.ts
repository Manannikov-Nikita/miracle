import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AgentChat,
  AgentConversation,
  AgentMessage,
  AgentProfile,
  AgentTurn,
  AgentTargetContext,
  AgentImageInput,
  AgentModelSettings,
  ProjectContext,
} from "../../shared/agents";
import { api, json } from "../api";
import { useProjectSync } from "./ProjectSync";
import type { AgentContextUpdate } from "../../shared/agent-context";
import type { WalkthroughAction } from "../../shared/agent-walkthrough";
type Snapshot<T> = { value: T; cursor?: number };
async function readSnapshot<T>(path: string): Promise<Snapshot<T>> {
  let cursor: number | undefined;
  const value = await api<T>(path, { onEventCursor: id => { cursor = id; } });
  return { value, cursor };
}
const covered = (event: number | undefined, snapshot: number | undefined) =>
  event !== undefined && snapshot !== undefined && event <= snapshot;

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

type ChatUpdate = AgentChat | Pick<AgentChat, "id" | "updatedAt">;
function mergeChat(previous: AgentChat | undefined, change: ChatUpdate) {
  if ("profileId" in change) return change;
  return previous && previous.updatedAt < change.updatedAt ? { ...previous, ...change } : previous;
}

function upsertChat(chats: AgentChat[], chat: AgentChat) {
  const index = chats.findIndex(item => item.id === chat.id);
  if (index >= 0 && chats[index].updatedAt === chat.updatedAt) {
    const next = chats.slice();
    next[index] = chat;
    return next;
  }
  const next = chats.filter(item => item.id !== chat.id);
  const position = next.findIndex(item => item.updatedAt < chat.updatedAt);
  next.splice(position === -1 ? next.length : position, 0, chat);
  return next;
}

export function useAgentChat() {
  const project = useProjectSync();
  const [resolvedApprovals, setResolvedApprovals] = useState(
    new Map<string, "allow" | "deny">(),
  );
  const [profiles, setProfiles] = useState<AgentProfile[]>([]),
    [chats, setChats] = useState<AgentChat[]>([]);
  const [projectRoot, setProjectRoot] = useState(""),
    [selected, setSelected] = useState("");
  const [conversation, setConversation] = useState<AgentConversation | null>(
      null,
    ),
    [active, setActive] = useState<AgentTurn | null>(null);
  const [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false);
  const [unread, setUnread] = useState(false),
    [open, setOpen] = useState(false);
  const show = useCallback(() => {
    setOpen(true);
    setUnread(false);
  }, []);
  const close = useCallback(() => setOpen(false), []);
  const [newAutoApprove, setNewAutoApprove] = useState(false);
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
  const lastTurnEvent = useRef<number | undefined>(undefined);
  const transcriptTurnCursors = useRef(new Map<string, number>());
  const transcriptRead = useRef<{
    id: string;
    turns: Map<string, Snapshot<AgentTurn>>;
    messages: Map<string, Snapshot<AgentMessage>>;
  } | null>(null);
  const approvalChanging = useRef(false);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const activeRef = useRef(active);
  activeRef.current = active;
  const openRef = useRef(open);
  openRef.current = open;
  const mounted = useRef(true);
  const initialized = useRef(false);
  const startupRead = useRef<Promise<void> | null>(null);
  const turnEpoch = useRef(0);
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
    selectedRef.current = id;
    setSelected(id);
    if (!id) {
      modelDraftRef.current = { profileId: modelDraftRef.current.profileId };
      setNewModelDraft(modelDraftRef.current);
    }
  }, []);
  const sendRequests = useRef(
    new Map<
      string,
      {
        chatId: string;
        turnId?: string;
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
    const profiles = await api<AgentProfile[]>("/api/agent-profiles");
    if (mounted.current && sequence === profileRead.current) setProfiles(profiles);
  }, []);
  const refresh = useCallback(async () => {
    const epoch = turnEpoch.current;
    const changes = new Map<string, Snapshot<ChatUpdate>>();
    listUpdates.current = changes;
    try {
      const [, list, state, context] = await Promise.all([
        refreshProfiles(),
        readSnapshot<AgentChat[]>("/api/chats"),
        readSnapshot<{ activeTurn: AgentTurn | null }>("/api/agent-state"),
        api<ProjectContext>("/api/project"),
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
      for (const [id, cursor] of transcriptTurnCursors.current)
        if (covered(cursor, state.cursor)) transcriptTurnCursors.current.delete(id);
      if (state.cursor === undefined ? epoch === turnEpoch.current :
          lastTurnEvent.current === undefined || covered(lastTurnEvent.current, state.cursor)) {
        const next = s.activeTurn && !terminalTurns.current.has(s.activeTurn.id) ? s.activeTurn : null;
        setActive(current => {
          if (current && covered(state.cursor, transcriptTurnCursors.current.get(current.chatId))) return current;
          if (next && covered(state.cursor, transcriptTurnCursors.current.get(next.chatId))) return current;
          return next;
        });
      }
      setProjectRoot(context.projectRoot);
      const firstLoad = !initialized.current;
      initialized.current = true;
      setSelected(id => c.some(x => x.id === id) ? id : firstLoad ? s.activeTurn?.chatId || c[0]?.id || "" : "");
    } finally {
      if (listUpdates.current === changes) listUpdates.current = null;
    }
  }, [refreshProfiles]);
  const receiveMessage = useCallback((incoming: AgentMessage, cursor?: number) => {
    const snapshot = currentTranscript.current;
    if (snapshot?.id === incoming.chatId && covered(cursor, snapshot.cursor)) return;
    const pending = transcriptRead.current;
    if (pending?.id === incoming.chatId) {
      const previous = pending.messages.get(incoming.id);
      pending.messages.set(incoming.id, { value: previous ? latestMessage(previous.value, incoming) : incoming, cursor });
    }
    if (selectedRef.current !== incoming.chatId) return;
    const message = incoming.details?.contextUsage === undefined ? applyContextUpdate(incoming) : incoming;
    setConversation(current => {
      if (current?.chat.id !== message.chatId) return current;
      const index = current.messages.findIndex(item => item.id === message.id);
      const messages = current.messages.slice();
      if (index < 0) messages.push(message);
      else messages[index] = latestMessage(messages[index], message);
      return { ...current, messages };
    });
  }, []);
  const loadConversation = useCallback(async (id: string) => {
    if (!id) {
      transcriptRead.current = null;
      currentTranscript.current = null;
      setConversation(null);
      return;
    }
    const read = { id, turns: new Map<string, Snapshot<AgentTurn>>(), messages: new Map<string, Snapshot<AgentMessage>>() };
    transcriptRead.current = read;
    const contextAtRead = contextEpoch.current, metadataEpoch = chatEpoch.current;
    try {
      const { value, cursor } = await readSnapshot<AgentConversation>(`/api/chats/${id}`);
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
      let turns = value.turns;
      if (read.turns.size) {
        const merged = new Map(turns.map(turn => [turn.id, turn]));
        for (const { value: turn, cursor: eventId } of read.turns.values())
          if (!covered(eventId, cursor)) merged.set(turn.id, turn);
        turns = [...merged.values()];
      }
      if (cursor !== undefined && !covered(cursor, stateCursor.current)) {
        transcriptTurnCursors.current.set(id, cursor);
        if (lastTurnEvent.current === undefined || covered(lastTurnEvent.current, cursor)) {
          const running = turns.find(turn => turn.status === "running" || turn.status === "waiting");
          setActive(current => running ?? (current?.chatId === id ? null : current));
        }
      }
      setConversation({ ...value, chat, turns, messages: messages.map(message => applyContextUpdate(message, contextAtRead)) });
      for (const [messageId, update] of contextUpdates.current)
        if (update.chatId === id && (update.epoch <= contextAtRead || covered(update.eventId, cursor))) contextUpdates.current.delete(messageId);
    } finally {
      if (transcriptRead.current === read) transcriptRead.current = null;
    }
  }, [receiveChat]);
  useEffect(() => {
    mounted.current = true;
    startupRead.current = refresh();
    void startupRead.current
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
    return () => {
      mounted.current = false;
    };
  }, [refresh]);
  useEffect(() => {
    setConversation(null);
    void loadConversation(selected).catch((e) => setError(e.message));
  }, [selected, loadConversation]);
  useEffect(() => {
    if (!project) return;
    const reconnect = project.onReconnect(firstConnection => {
      if (firstConnection && startupRead.current) {
        void startupRead.current.catch(() => { if (mounted.current) return refresh(); }).catch(e => setError(e.message));
        return;
      }
      void refresh()
        .then(() => loadConversation(selectedRef.current))
        .catch((e) => setError(e.message));
    });
    const unsubscribe = project.subscribe((event) => {
      if (event.type === "agent.context.updated") {
        const update = event.data as AgentContextUpdate;
        if (
          !update?.chatId ||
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
        if (update.chatId === selectedRef.current)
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
        if (!covered(event.id, stateCursor.current) && !covered(event.id, transcriptTurnCursors.current.get(turn.chatId))) {
          turnEpoch.current++;
          lastTurnEvent.current = event.id;
          const running = turn.status === "running" || turn.status === "waiting";
          if (!running) terminalTurns.current.add(turn.id);
          setActive(current => running && !terminalTurns.current.has(turn.id) ? turn :
            current?.id === turn.id ? null : current);
        }
        if (currentTranscript.current?.id === turn.chatId && covered(event.id, currentTranscript.current.cursor)) return;
        if (!openRef.current) setUnread(true);
        const read = transcriptRead.current;
        if (read?.id === turn.chatId) read.turns.set(turn.id, { value: turn, cursor: event.id });
        if (turn.chatId === selectedRef.current)
          setConversation(current => current?.chat.id === turn.chatId
            ? { ...current, turns: replaceTurn(current.turns, turn) } : current);
      }
      if (event.type === "agent.event") {
        const message = event.data as AgentMessage;
        receiveChat({ id: message.chatId, updatedAt: message.createdAt }, event.id);
        if (currentTranscript.current?.id === message.chatId && covered(event.id, currentTranscript.current.cursor)) return;
        if (!openRef.current || message.chatId !== selectedRef.current) setUnread(true);
        receiveMessage(message, event.id);
      }
      if (event.type === "chat.updated") {
        const chat = event.data as AgentChat;
        if (chat?.id && chat.profileId) receiveChat(chat, event.id);
        else void refresh().catch(e => setError(e.message));
      }
      if (event.type === "profiles.changed")
        void refreshProfiles().catch(e => setError(e.message));
    });
    return () => {
      reconnect();
      unsubscribe();
    };
  }, [project, refresh, loadConversation, receiveChat, receiveMessage, refreshProfiles]);
  const action = async (fn: () => Promise<void>, interaction = false) => {
    const setPending = interaction ? setInteractionBusy : setBusy;
    setPending(true);
    if (!interaction) busyRef.current = true;
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
      throw e;
    } finally {
      setPending(false);
      if (!interaction) busyRef.current = false;
    }
  };
  const create = async (profileId: string) => {
    const modelSettings =
      modelDraftRef.current.profileId === profileId
        ? modelDraftRef.current.settings
        : undefined;
    const chat = await api<AgentChat>("/api/chats", {
      method: "POST",
      body: json({ profileId, autoApprove: newAutoApprove, modelSettings }),
    });
    receiveChat(chat);
    selectChat(chat.id);
    setNewAutoApprove(false);
    modelDraftRef.current = { profileId };
    setNewModelDraft(modelDraftRef.current);
    return chat;
  };
  const patchChat = async (id: string, patch: Pick<AgentChat, "autoApprove" | "modelSettings">) => {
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
  const setModelSettings = async (
    settings: AgentModelSettings,
    profileId: string,
  ) => {
    const id = selectedRef.current;
    if (activeRef.current?.chatId === id && id)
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
      const settingsWrite = modelSaving.current;
      if (settingsWrite?.chatId === selectedChat) await settingsWrite.promise;
      const retry = sendRequests.current.get(clientRequestId);
      // Capture the destination before flushing editor/board writes. A turn
      // ending while prepare() awaits must not turn this input into a new task.
      const activeTurn = activeRef.current;
      if (!retry && activeTurn && activeTurn.chatId !== selectedChat)
        throw new Error("Откройте работающий чат, чтобы направить агента");
      const turnId = retry ? retry.turnId : activeTurn?.id;
      const context =
        retry?.context ||
        (await project?.prepare(references)) ||
        structuredClone(references);
      let chatId = retry?.chatId || selectedChat;
      if (!chatId) {
        const chat = await create(profileId);
        chatId = chat.id;
        onCreated?.(chat.id);
      }
      sendRequests.current.set(clientRequestId, { chatId, turnId, context });
      const turn = await api<AgentTurn>(
        turnId
          ? `/api/agent-turns/${turnId}/steer`
          : `/api/chats/${chatId}/messages`,
        {
          method: "POST",
          body: json({ content, context, clientRequestId, images }),
        },
      );
      if (
        ["running", "waiting"].includes(turn.status) &&
        !terminalTurns.current.has(turn.id)
      )
        setActive(turn);
      sendRequests.current.delete(clientRequestId);
      await loadConversation(chatId).catch((e) => setError(e.message));
    });
  return {
    profiles,
    modelSettings: selected
      ? (
          chats.find((chat) => chat.id === selected) ??
          (conversation?.chat.id === selected ? conversation.chat : undefined)
        )?.modelSettings
      : newModelDraft.settings,
    modelSettingsBusy,
    setModelSettings,
    setModelProfile,
    autoApprove: selected
      ? Boolean(
          chats.find((chat) => chat.id === selected)?.autoApprove ??
          (conversation?.chat.id === selected && conversation.chat.autoApprove),
        )
      : newAutoApprove,
    approvalBusy,
    interactionBusy,
    setAutoApprove: async (enabled: boolean) => {
      if (approvalChanging.current) return;
      const id = selectedRef.current;
      if (!id) {
        setNewAutoApprove(enabled);
        return;
      }
      approvalChanging.current = true;
      setApprovalBusy(true);
      setError("");
      try {
        await patchChat(id, { autoApprove: enabled });
      } catch (error) {
        setError((error as Error).message);
        throw error;
      } finally {
        approvalChanging.current = false;
        setApprovalBusy(false);
      }
    },
    resolvedApprovals,
    chats,
    projectRoot,
    selected,
    setSelected: selectChat,
    conversation,
    active,
    error,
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
        if (!active) return;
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
