import { useState } from "react";
import { boardImageUrl, type BoardImage } from "../../shared/board-images";
import { imageFrame, imageLayout } from "./image-layout";
import "./image-content.css";

type Size = { width: number; height: number };

export default function ImageContent({
  image,
  title,
  lazy,
  size,
}: {
  image: BoardImage;
  title: string;
  lazy?: boolean;
  size: Size;
}) {
  const [failed, setFailed] = useState(false);
  const [natural, setNatural] = useState<Size>();
  const radius = image.cornerRadius ?? 0;
  const framed = !!(image.crop || image.borderWidth ||
    (typeof radius === "number" ? radius : radius.percent));
  const layout = framed && natural ? imageLayout(size, natural, image) : null;
  const frame = layout && imageFrame(layout.visible, image);
  const { original, visible } = layout ?? {};
  return (
    <div
      className="board-image-content"
      aria-busy={framed && !natural && !failed || undefined}
    >
      {failed ? (
        <span
          className="board-image-error"
          role="img"
          aria-label={image.alt || title}
        >
          Изображение недоступно
        </span>
      ) : (
        <div
          className="board-image-window"
          style={visible ? {
            left: visible.x,
            top: visible.y,
            width: visible.width,
            height: visible.height,
            borderRadius: frame?.radius,
          } : undefined}
        >
          <img
            src={boardImageUrl(image.id)}
            alt={image.alt ?? title}
            draggable={false}
            decoding="async"
            loading={lazy ? "lazy" : undefined}
            data-cropped={image.crop ? true : undefined}
            style={original && visible && natural ? {
              // Keep a small crop of a large image within CSS layout limits.
              width: natural.width,
              height: natural.height,
              transformOrigin: "top left",
              transform: `translate(${original.x - visible.x}px, ${original.y - visible.y}px) scale(${original.width / natural.width})`,
            } : {
              objectFit: image.fit ?? "contain",
              visibility: framed ? "hidden" : undefined,
            }}
            onLoad={({ currentTarget }) => setNatural({
              width: currentTarget.naturalWidth,
              height: currentTarget.naturalHeight,
            })}
            onError={() => setFailed(true)}
          />
          {frame && frame.border > 0 && (
            <span style={{ border: `${frame.border}px solid ${frame.color}` }} />
          )}
        </div>
      )}
    </div>
  );
}
