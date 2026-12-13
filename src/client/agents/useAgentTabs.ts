import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { AgentChat, AgentTurn } from "../../shared/agents";
import {
  isChatPane,
  openBeside,
  orderedPanes,
  panesInTabGroup,
  placePaneTab,
  setPaneVisible,
  type ChatPane,
  type Pane,
  type PaneView,
} from "../workspace-panes";

export type AgentTab = {
  key: string;
  chatId?: string;
  slot: ChatPane | null;
  profileId?: string;
  number?: number;
};

export type AgentCatalog = {
  chats: AgentChat[];
  activeTurns: AgentTurn[];
  loading: boolean;
  error: string;
};

export type AgentHandle = {
  open: (resetSelection?: boolean) => void;
  collapse: () => void;
  hasDraft: () => boolean;
  isOpen: () => boolean;
  refresh: () => void;
};

type AgentTabs = {
  tabs: AgentTab[];
  selected: Partial<Record<ChatPane, string>>;
  recentlyClosed: string[];
};

const recentLimit = 5;
const slots: ChatPane[] = ["chat", "chat2"];
const other = (slot: ChatPane) => (slot === "chat" ? "chat2" : "chat");
const emptyCatalog: AgentCatalog = {
  chats: [],
  activeTurns: [],
  loading: true,
  error: "",
};
const safeKey = (id: unknown): id is string =>
  typeof id === "string" && /^[\w-]{1,128}$/.test(id);

export function readAgentTabs(saved: unknown, view: PaneView): AgentTabs {
  const tabs: AgentTab[] = [];
  const selected: AgentTabs["selected"] = {};
  const data = saved as Partial<AgentTabs> | null;
  if (Array.isArray(data?.tabs)) {
    for (const tab of data.tabs) {
      if (
        !tab ||
        !safeKey(tab.key) ||
        (tab.slot === null
          ? tabs.some((t) => t.slot === null)
          : !isChatPane(tab.slot)) ||
        (tab.chatId !== undefined &&
          tab.chatId !== "" &&
          !safeKey(tab.chatId)) ||
        tabs.some(
          (t) => t.key === tab.key || (tab.chatId && t.chatId === tab.chatId),
        )
      )
        continue;
      tabs.push({
        key: tab.key,
        chatId: tab.slot === null ? tab.chatId : tab.chatId || "",
        slot: tab.slot,
        profileId: safeKey(tab.profileId) ? tab.profileId : undefined,
        number: Number.isSafeInteger(tab.number) ? tab.number : tabs.length + 1,
      });
    }
  }
  for (const slot of slots) {
    const group = tabs.filter((t) => t.slot === slot);
    const current =
      group.find((t) => t.key === data?.selected?.[slot]) ?? group[0];
    if (current) selected[slot] = current.key;
    else if (
      orderedPanes(view).some((p) => panesInTabGroup(view, p).includes(slot))
    ) {
      // Restore the old single-chat layout even before the user has saved any tabs.
      const key = crypto.randomUUID();
      tabs.push({
        key,
        slot,
        chatId: tabs.length ? "" : undefined,
        number: tabs.length + 1,
      });
      selected[slot] = key;
    }
  }
  if (!tabs.length)
    tabs.push({ key: crypto.randomUUID(), slot: null, number: 1 });
  const recent = Array.isArray(data?.recentlyClosed) ? data.recentlyClosed : [];
  const recentlyClosed = [...new Set(recent.filter(safeKey))]
    .filter((id) => !tabs.some((tab) => tab.slot && tab.chatId === id))
    .slice(0, recentLimit);
  return { tabs, selected, recentlyClosed };
}

export function assignAgentTab(
  layout: AgentTabs,
  item: AgentTab,
  remove = false,
): AgentTabs {
  const selected = { ...layout.selected };
  const existing = layout.tabs.find((tab) => tab.key === item.key);
  const tabs = remove
    ? layout.tabs.filter((tab) => tab.key !== item.key)
    : existing
      ? layout.tabs.map((tab) => (tab === existing ? item : tab))
      : [...layout.tabs, item];
  if (
    existing?.slot &&
    selected[existing.slot] === existing.key &&
    (remove || existing.slot !== item.slot)
  ) {
    const slot = existing.slot;
    selected[slot] = tabs.filter((tab) => tab.slot === slot).at(-1)?.key;
  }
  if (item.slot && !remove) selected[item.slot] = item.key;
  const recentlyClosed =
    item.slot && item.chatId && !remove
      ? layout.recentlyClosed.filter((id) => id !== item.chatId)
      : layout.recentlyClosed;
  return { tabs, selected, recentlyClosed };
}

type OpenChat = {
  key?: string;
  resetSelection?: boolean;
  chatId?: string;
  profileId?: string;
  target?: Pane;
  beside?: boolean;
  edge?: "left" | "right";
};

export function useAgentTabs(
  view: PaneView,
  setView: Dispatch<SetStateAction<PaneView>>,
  hideSlot: (slot: ChatPane) => void,
  rememberView: () => void,
) {
  const [layout, setLayout] = useState<AgentTabs>({
    tabs: [],
    selected: {},
    recentlyClosed: [],
  });
  const [catalog, setCatalog] = useState<AgentCatalog>(emptyCatalog);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [secondHost, setSecondHost] = useState<HTMLDivElement | null>(null);
  const handles = useRef(new Map<string, AgentHandle>());
  const [focus, setFocus] = useState<{
    key: string;
    resetSelection?: boolean;
  }>();
  const { tabs, selected } = layout;
  const panes = orderedPanes(view);
  const groupSlot = (pane: Pane) =>
    panesInTabGroup(view, pane).find(isChatPane);
  const shown = panes.map(groupSlot).filter(isChatPane);
  const docked = shown.length > 0;
  const active =
    (view.focusedPane && groupSlot(view.focusedPane)) ?? shown[0] ?? "chat";
  const floating = tabs.find((tab) => !tab.slot);
  const current =
    (!docked && floating) ||
    tabs.find((tab) => tab.key === selected[active]) ||
    tabs[0];
  const launcher = floating ?? (!docked ? current : undefined);
  const currentPane = isChatPane(view.focusedPane)
    ? view.focusedPane
    : panes.find(isChatPane);
  const visible = (tab: AgentTab) =>
    tab === launcher
      ? !!handles.current.get(tab.key)?.isOpen()
      : !!tab.slot &&
        panes.includes(tab.slot) &&
        selected[tab.slot] === tab.key;

  const identify = useCallback((key: string, chatId: string) => {
    setLayout((prev) => {
      if (!prev.tabs.some((t) => t.key === key && t.chatId !== chatId))
        return prev;
      return {
        ...prev,
        tabs: prev.tabs.map((t) => (t.key === key ? { ...t, chatId } : t)),
      };
    });
  }, []);
  useLayoutEffect(() => {
    if (!focus) return;
    handles.current.get(focus.key)?.open(focus.resetSelection);
    setFocus(undefined);
  }, [focus]);

  function open({
    key,
    resetSelection,
    chatId,
    profileId,
    target,
    beside,
    edge,
  }: OpenChat = {}) {
    const found = tabs.find((t) =>
      key ? t.key === key : !!chatId && t.chatId === chatId,
    );
    if (key && !found) return;
    const anchor = target ?? view.focusedPane ?? panes[0];
    const neighbor = anchor && groupSlot(anchor);
    const adjacent = beside || !!edge;
    const source = found?.slot;
    const single = source && tabs.filter((t) => t.slot === source).length === 1;
    let destination: ChatPane;
    if (!adjacent && !target && source && shown.includes(source))
      destination = source;
    else if (adjacent && neighbor) destination = other(neighbor);
    else if (target && !adjacent && !neighbor && shown.length)
      destination = single && source ? source : other(shown[0]);
    else destination = neighbor ?? shown[0] ?? source ?? "chat";
    const item: AgentTab = found
      ? { ...found, slot: destination }
      : {
          key: crypto.randomUUID(),
          chatId: chatId ?? "",
          profileId,
          slot: destination,
        };
    let next = layout;
    if (!docked && floating && floating !== found) {
      // Keep any work in the floating composer when another tab is opened.
      const panel = handles.current.get(floating.key);
      next = assignAgentTab(
        layout,
        { ...floating, slot: destination },
        !panel?.isOpen() && !panel?.hasDraft(),
      );
    }
    if (!found) {
      const numbers = new Set(
        next.tabs.filter((t) => !t.chatId).map((t) => t.number),
      );
      item.number = 1;
      while (numbers.has(item.number)) item.number++;
    }
    next = assignAgentTab(next, item);
    setLayout(next);
    if (!docked) rememberView();
    let result = view;
    const owner = panes.find((p) => groupSlot(p) === destination);
    const opposite = panes.find((p) => p !== anchor);
    if (!anchor) result = { mode: destination, focusedPane: destination };
    else if (edge || (target && !adjacent))
      result = placePaneTab(view, destination, anchor, edge);
    else if (owner) result = placePaneTab(view, destination, owner);
    else if (opposite && (adjacent || neighbor))
      result = placePaneTab(view, destination, opposite);
    else result = openBeside(view, anchor, destination);
    if (source && source !== destination && !next.selected[source])
      result = setPaneVisible(result, source, false);
    setView({ ...result, focusedPane: destination });
    setFocus({ key: item.key, resetSelection });
  }

  function remove(tab: AgentTab, popOut = false) {
    const slot = tab.slot;
    if (!slot) return;
    const panel = handles.current.get(tab.key);
    // The launcher owns the last tab. Keep its live subscription, pending
    // requests and draft in memory, even when the user closes the column.
    const collapse = !popOut && tabs.length === 1;
    if (
      !popOut &&
      !collapse &&
      panel?.hasDraft() &&
      !window.confirm(
        "Закрыть вкладку «" +
          title(tab) +
          "» и удалить неотправленный черновик?",
      )
    )
      return;
    if (collapse) panel?.collapse();
    const next = assignAgentTab(
      layout,
      { ...tab, slot: null },
      !popOut && !collapse,
    );
    if (!popOut && tab.chatId) {
      next.recentlyClosed = [
        tab.chatId,
        ...layout.recentlyClosed.filter((id) => id !== tab.chatId),
      ].slice(0, recentLimit);
    }
    setLayout(next);
    if (!next.selected[slot]) hideSlot(slot);
    if (popOut) setFocus({ key: tab.key });
    else if (
      next.selected[slot] &&
      selected[slot] === tab.key &&
      panes.includes(slot)
    )
      setFocus({ key: next.selected[slot] });
  }
  function title(tab: AgentTab) {
    const saved =
      tab.chatId && catalog.chats.find((chat) => chat.id === tab.chatId);
    if (saved && saved.title) return saved.title;
    return tab.number && tab.number > 1
      ? "Чат с агентом " + tab.number
      : "Чат с агентом";
  }
  function status(tab: AgentTab): "running" | "waiting" | undefined {
    const value = catalog.activeTurns.find(
      (turn) => turn.chatId === tab.chatId,
    )?.status;
    return value === "running" || value === "waiting" ? value : undefined;
  }
  function openComposer() {
    if (currentPane && selected[currentPane]) {
      handles.current.get(selected[currentPane]!)?.open(true);
    } else if (docked) open({ key: current?.key, resetSelection: true });
    else if (launcher) handles.current.get(launcher.key)?.open(true);
  }
  return {
    layout,
    tabs,
    selected,
    title,
    status,
    catalog,
    setCatalog,
    handles,
    identify,
    launcher,
    docked,
    open,
    remove,
    visible,
    current,
    currentPane,
    floating,
    openComposer,
    host,
    secondHost,
    setHost,
    setSecondHost,
    restore(saved: unknown, view: PaneView) {
      setCatalog(emptyCatalog);
      setLayout(readAgentTabs(saved, view));
    },
  };
}
