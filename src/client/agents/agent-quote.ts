export type QuoteAuthor = "Вы" | "Codex" | "Claude";
export interface AgentQuote {
  author: QuoteAuthor;
  messageId: string;
  text: string;
}

const limit = 500;

export function quoteExcerpt(text: string) {
  const value = text.trim().replace(/\r\n?/g, "\n");
  if (value.length <= limit) return value;
  // Only inspect enough UTF-16 units to count the first 501 code points.
  const chars = Array.from(value.slice(0, (limit + 1) * 2));
  return chars.length > limit ? chars.slice(0, limit - 1).join("").trimEnd() + "…" : value;
}

// Keep the quote readable in both the chat history and the provider's input.
// The id is only used to locate the source in the current pane.
export function withAgentQuote(content: string, quote?: AgentQuote) {
  if (!quote) return content;
  const author = quote.author === "Вы" ? "Пользователь" : quote.author;
  const lines = quote.text.replaceAll("\n", "\n> ");
  return `> Цитата · ${author}\n> ${lines}${content ? "\n\n" + content : ""}`;
}

export function splitAgentQuote(content: string) {
  const header = /^> Цитата · (Пользователь|Codex|Claude)\n> /.exec(content);
  if (!header) return;
  const end = content.indexOf("\n\n", header[0].length);
  const lines = content.slice(header[0].length, end < 0 ? undefined : end);
  if (lines.length > limit * 4 || /\n(?!> )/.test(lines)) return;
  const text = lines.replaceAll("\n> ", "\n");
  if (!text || quoteExcerpt(text) !== text) return;
  return {
    author: header[1] === "Пользователь" ? "Вы" : header[1],
    text,
    content: end < 0 ? "" : content.slice(end + 2),
  };
}
