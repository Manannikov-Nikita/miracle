import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, Quotes, WarningCircle, X } from "@phosphor-icons/react";
import { quoteExcerpt, type AgentQuote, type QuoteAuthor } from "./agent-quote";
import type { AgentChatState } from "./useAgentChat";

function CopyAnswer({ content }: { content: string }) {
  const [status, setStatus] = useState<"copied" | "failed">();
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(undefined), 2200);
    return () => clearTimeout(timer);
  }, [status]);
  const label = status === "copied" ? "Скопировано" :
    status === "failed" ? "Не удалось скопировать" : "Копировать ответ";
  const Icon = status === "copied" ? Check : status === "failed" ? WarningCircle : Copy;
  return (
    <button
      type="button"
      className="agent-icon-button"
      aria-label={label}
      data-tooltip={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(content);
          setStatus("copied");
        } catch {
          setStatus("failed");
        }
      }}
    >
      <Icon size={16} aria-hidden="true" />
      {status && <span role="status">{label}</span>}
    </button>
  );
}

function selectionIn(body: HTMLElement) {
  const selection = body.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount ||
      !body.contains(selection.anchorNode) || !body.contains(selection.focusNode)) return;
  const text = quoteExcerpt(selection.toString());
  if (text) return { text, range: selection.getRangeAt(0) };
}

export function AgentMessageActions({ children, author, messageId, content, onQuote }: {
  children: ReactNode;
  author: QuoteAuthor;
  messageId: string;
  content: string;
  onQuote: (quote: AgentQuote) => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  const [fragment, setFragment] = useState<{ pane: HTMLElement; top: number; left: number; text: string }>();
  const select = () => {
    const element = body.current!;
    const pane = element.closest<HTMLElement>(".agent-transcript");
    const selected = selectionIn(element);
    if (!pane || !selected) return;
    const bounds = selected.range.getBoundingClientRect?.();
    if (!bounds) return;
    const area = pane.getBoundingClientRect();
    setFragment({
      pane, text: selected.text,
      top: bounds.top - area.top >= 38 ? bounds.top - area.top - 36 :
        Math.max(0, Math.min(area.height - 36, bounds.bottom - area.top + 4)),
      left: Math.max(4, Math.min(bounds.left - area.left, area.width - 126)),
    });
  };
  useEffect(() => {
    if (!fragment) return;
    const { pane } = fragment;
    const hide = () => setFragment(undefined);
    const changed = () => {
      if (body.current && selectionIn(body.current)?.text !== fragment.text) hide();
    };
    pane.addEventListener("scroll", hide, true);
    pane.ownerDocument.addEventListener("selectionchange", changed);
    return () => {
      pane.removeEventListener("scroll", hide, true);
      pane.ownerDocument.removeEventListener("selectionchange", changed);
    };
  }, [fragment]);
  const quote = (excerpt?: string) => {
    const element = body.current!;
    const text = excerpt ?? selectionIn(element)?.text ??
      quoteExcerpt(element.innerText || element.textContent || content);
    if (!text) return;
    setFragment(undefined);
    element.ownerDocument.getSelection()?.removeAllRanges();
    onQuote({ author, messageId, text });
  };
  return (
    <>
      <div ref={body} onMouseUp={select} onKeyUp={select}>{children}</div>
      <div className="agent-message-actions">
        <button type="button" className="agent-icon-button" aria-label="Цитировать сообщение"
          data-tooltip="Цитировать сообщение или выделенный текст"
          onMouseDown={event => event.preventDefault()} onClick={() => quote()}>
          <Quotes size={16} aria-hidden="true" />
        </button>
        {author !== "Вы" && <CopyAnswer content={content} />}
      </div>
      {fragment && createPortal(
        <button type="button" className="agent-quote-selection" aria-label="Цитировать выделенное"
          style={{ top: fragment.top, left: fragment.left }}
          onMouseDown={event => event.preventDefault()} onClick={() => quote(fragment.text)}>
          <Quotes size={15} aria-hidden="true" /> Цитировать
        </button>,
        fragment.pane,
      )}
    </>
  );
}

export function AgentQuotePreview({ quote, state, onRemove }: {
  quote: AgentQuote;
  state: AgentChatState;
  onRemove: () => void;
}) {
  const preview = useRef<HTMLDivElement>(null);
  const [locating, setLocating] = useState(false);
  const lastPage = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!locating || state.loadingEarlier || state.conversation?.chat.id !== state.selected) return;
    const pane = preview.current?.closest(".agent-main-pane");
    const source = Array.from(pane?.querySelectorAll<HTMLElement>("[data-agent-message]") ?? [])
      .find(item => item.dataset.agentMessage === quote.messageId);
    if (source) {
      source.scrollIntoView({ block: "center" });
      source.focus({ preventScroll: true });
    } else {
      // Reopening a chat can leave the quoted turn on an earlier page.
      const before = state.conversation.earlierThan;
      if (before && before !== lastPage.current) {
        lastPage.current = before;
        void state.loadEarlier();
        return;
      }
      if (!before) state.setError("Сообщение отсутствует в истории чата.");
    }
    setLocating(false);
  }, [locating, quote.messageId, state]);
  return (
    <div className="agent-quote-preview" ref={preview}>
      <button type="button" className="agent-quote-source"
        aria-label={`Перейти к сообщению · ${quote.author} · ${quote.text}`}
        data-tooltip={locating ? "Загружаем историю…" : "Перейти к сообщению"}
        disabled={locating}
        onClick={() => {
          lastPage.current = undefined;
          setLocating(true);
        }}>
        <strong>{quote.author}</strong>
        <span>{quote.text}</span>
      </button>
      <button type="button" className="agent-icon-button" aria-label="Убрать цитату"
        data-tooltip="Убрать цитату" onClick={onRemove}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
