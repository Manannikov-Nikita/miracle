import { memo, useId, useState, type ReactNode } from "react";
import Markdown, { defaultUrlTransform, type Components } from "react-markdown";
import { markdownRemarkPlugins, markdownRehypePlugins } from "../markdown-math";
import "katex/dist/katex.min.css";
import {
  parseAgentObjectLink,
  type AgentObjectLink,
} from "../../shared/agent-object-link";
import { AgentMessageActions } from "./AgentMessageActions";
import { openAgentObjectLink } from "./AgentWindowBridge";
import type { AgentQuote, QuoteAuthor } from "./agent-quote";

function ObjectLink({
  target,
  children,
}: {
  target: AgentObjectLink;
  children: ReactNode;
}) {
  const [error, setError] = useState("");
  const errorId = useId();
  async function open() {
    setError("");
    try {
      await openAgentObjectLink(target);
    } catch (reason) {
      if (reason instanceof Error && reason.name === "AbortError") return;
      setError(
        reason instanceof Error && reason.message
          ? reason.message
          : "Не удалось открыть объект.",
      );
    }
  }
  return (
    <>
      <button
        type="button"
        role="link"
        className="agent-object-link"
        aria-describedby={error ? errorId : undefined}
        onClick={open}
      >
        {children}
      </button>
      {error && (
        <span id={errorId} role="status" className="agent-object-link-error">
          {error}
        </span>
      )}
    </>
  );
}

const messageComponents: Components = {
  img: ({ alt }) => <span>{alt || "Изображение"}</span>,
  a: ({ children, href = "" }) => {
    const target = parseAgentObjectLink(href);
    if (target)
      return <ObjectLink key={href} target={target}>{children}</ObjectLink>;
    const safeHref = defaultUrlTransform(href);
    if (!safeHref) return <>{children}</>;
    return (
      <a href={safeHref} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  },
};

const MessageContent = memo(function MessageContent({ content, author, messageId, onQuote }: {
  content: string;
  author?: QuoteAuthor;
  messageId?: string;
  onQuote?: (quote: AgentQuote) => void;
}) {
  const body = (
    <div className="agent-markdown">
      <Markdown
        remarkPlugins={markdownRemarkPlugins}
        rehypePlugins={markdownRehypePlugins}
        urlTransform={(url, key, node) =>
          node.tagName === "a" && key === "href" ? url : defaultUrlTransform(url)
        }
        components={messageComponents}
      >
        {content}
      </Markdown>
    </div>
  );
  if (!onQuote || !messageId || !author || !content.trim()) return body;
  return (
    <AgentMessageActions author={author} messageId={messageId} content={content} onQuote={onQuote}>
      {body}
    </AgentMessageActions>
  );
});

export default MessageContent;
