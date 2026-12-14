import { memo, useEffect, useState } from "react";
import Markdown, { defaultUrlTransform } from "react-markdown";
import { BOARD_IMAGE_MIME_TYPES } from "../../shared/board-images";
import { api } from "../api";
import { fileOpenEvents } from "../file-open-events";
import { markdownRehypePlugins, markdownRemarkPlugins } from "../markdown-math";
import { remarkWikiLinks } from "../markdown-wiki";
import { NotebookTable } from "./NotebookTable";
import { connectionPath } from "./useJupyterNotebook";
import "katex/dist/katex.min.css";

function rasterUrl(type: unknown, content: unknown) {
  if (!BOARD_IMAGE_MIME_TYPES.some((mime) => mime === type)) return;
  const text =
    Array.isArray(content) && content.every((v) => typeof v === "string")
      ? content.join("")
      : content;
  if (typeof text !== "string") return;
  const data = text.replace(/\s/g, "");
  if (data && /^[A-Za-z0-9+/]+={0,2}$/.test(data))
    return `data:${type};base64,${data}`;
}

function attachmentUrl(src: string, attachments: unknown) {
  if (!attachments || typeof attachments !== "object") return;
  let name: string;
  try {
    name = decodeURIComponent(src.slice("attachment:".length));
  } catch {
    return;
  }
  const bundle = Object.getOwnPropertyDescriptor(attachments, name)?.value;
  if (!bundle || typeof bundle !== "object") return;
  for (const mime of BOARD_IMAGE_MIME_TYPES) {
    const url = rasterUrl(mime, bundle[mime]);
    if (url) return url;
  }
}

// Resolve against the remote notebook directory, never the Miracle web origin.
function notebookRelativePath(path: string, url: string) {
  if (!url || /^(?:[a-z][a-z\d+.-]*:|\/\/|#|\?)/i.test(url)) return;
  try {
    const base = "https://notebook.invalid/";
    const resolved = new URL(
      url,
      base + path.split("/").map(encodeURIComponent).join("/"),
    );
    if (resolved.origin === new URL(base).origin)
      return decodeURIComponent(resolved.pathname.slice(1));
  } catch {
    /* malformed notebook reference */
  }
}

function RemoteImage({ endpoint, alt }: { endpoint: string; alt: string }) {
  const [image, setImage] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    void api<{
      type: string;
      format: string;
      mimetype: string;
      content: unknown;
    }>(endpoint, { signal: controller.signal })
      .then((file) => {
        if (
          !controller.signal.aborted &&
          file.type === "file" &&
          file.format === "base64"
        )
          setImage(rasterUrl(file.mimetype, file.content));
      })
      .catch(() => {});
    return () => controller.abort();
  }, [endpoint]);
  return image ? <img src={image} alt={alt} /> : <span>{alt}</span>;
}

export interface NotebookMarkdownLocation {
  path: string;
  connectionId: string;
  onOpen: (path: string, append?: boolean) => void;
  onOpenWiki?: (target: string, append?: boolean) => void;
}

const notebookRemarkPlugins = [...markdownRemarkPlugins, remarkWikiLinks];

export const NotebookMarkdown = memo(function NotebookMarkdown({
  source,
  attachments,
  path = "",
  connectionId,
  onOpen,
  onOpenWiki,
}: {
  source: string;
  attachments?: unknown;
} & Partial<NotebookMarkdownLocation>) {
  return (
    <div className="jupyter-markdown">
      {source.trim() ? (
        <Markdown
          remarkPlugins={onOpenWiki ? notebookRemarkPlugins : markdownRemarkPlugins}
          rehypePlugins={markdownRehypePlugins}
          skipHtml
          urlTransform={(url, key) =>
            key === "src" && url.startsWith("attachment:")
              ? url
              : defaultUrlTransform(url)
          }
          components={{
            table: NotebookTable,
            button: ({ title, children }) =>
              onOpenWiki && title ? (
                <button
                  type="button"
                  className="jupyter-markdown-link"
                  title={title}
                  {...fileOpenEvents((append) => onOpenWiki(title, append))}
                >
                  {children}
                </button>
              ) : <span>{children}</span>,
            img: ({ src, alt = "" }) => {
              if (typeof src !== "string") return <span>{alt}</span>;
              if (src.startsWith("attachment:")) {
                const url = attachmentUrl(src, attachments);
                return url ? <img src={url} alt={alt} /> : <span>{alt}</span>;
              }
              if (/^https?:\/\//i.test(src))
                return (
                  <img
                    src={src}
                    alt={alt}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                );
              const file = notebookRelativePath(path, src);
              if (
                !connectionId ||
                !file ||
                !/\.(?:png|jpe?g|gif|webp)$/i.test(file)
              )
                return <span>{alt}</span>;
              const endpoint =
                connectionPath(connectionId) +
                "/contents?path=" +
                encodeURIComponent(file);
              return (
                <RemoteImage key={endpoint} endpoint={endpoint} alt={alt} />
              );
            },
            a: ({ href = "", children }) => {
              const file = notebookRelativePath(path, href);
              if (onOpen && file?.toLowerCase().endsWith(".ipynb"))
                return (
                  <button
                    type="button"
                    className="jupyter-markdown-link"
                    {...fileOpenEvents((append) => onOpen(file, append))}
                  >
                    {children}
                  </button>
                );
              if (/^(https?:\/\/|mailto:)/i.test(href))
                return (
                  <a href={href} target="_blank" rel="noopener noreferrer">
                    {children}
                  </a>
                );
              return <span>{children}</span>;
            },
          }}
        >
          {source}
        </Markdown>
      ) : (
        <span className="muted">Пустая ячейка Markdown</span>
      )}
    </div>
  );
});
