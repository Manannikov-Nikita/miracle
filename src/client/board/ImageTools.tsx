import {
  useEffect, useEffectEvent, useLayoutEffect, useRef, useState,
  type SyntheticEvent,
} from "react";
import { useViewport } from "@xyflow/react";
import { Crop } from "@phosphor-icons/react";
import { getNodeRotation, getNodeVisualBounds } from "../../shared/board-geometry";
import { boardValuesEqual } from "../../shared/board-merge";
import {
  BOARD_IMAGE_MIME_TYPES, boardImageUrl, type BoardImage, type ImageCrop,
} from "../../shared/board-images";
import type { BoardNode } from "../../shared/types";
import CanvasFormatBar, { FormatDivider } from "./CanvasFormatBar";
import { ImageCropOverlay } from "./ImageCropOverlay";
import ImageAppearance, { ImageTool, imageAppearanceValues } from "./ImageAppearance";
import { cropImage, imageSize, reframeImage, replaceImage } from "./image-edit";
import { imageLayout } from "./image-layout";
import { uploadBoardImage } from "./image-upload";
import { useProjectedFormatPosition } from "./useProjectedFormatPosition";
import "./image-tools.css";

export type ImagePreview = { source: BoardNode; next: BoardNode };
type Mode = "crop" | "radius" | "border";
type Draft = ImagePreview & { mode: Mode; frame?: ImageCrop };
type Size = Pick<ImageCrop, "width" | "height">;

const stop = (event: SyntheticEvent) => event.stopPropagation();

export default function ImageTools({ node, image, cropRequested, preview, commit, onError }: {
  node: BoardNode;
  image: BoardImage;
  cropRequested?: boolean;
  preview: (value: ImagePreview | null) => void;
  commit: (value: ImagePreview) => void;
  onError: (message: string) => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [natural, setNatural] = useState<Size>();
  const [draft, setDraft] = useState<Draft>();
  const finished = useRef<Draft | null>(null);
  const { x, y, zoom } = useViewport();
  const current = draft?.next ?? node;
  const picture = current.data.image!;
  const size = imageSize(current);
  const layout = natural && imageLayout(size, natural, { fit: picture.fit, crop: picture.crop });
  const mode = draft?.mode;
  const frame = mode === "crop" ? draft?.frame ?? layout?.visible : undefined;
  const src = boardImageUrl(image.id);
  const left = x + current.position.x * zoom;
  const top = y + current.position.y * zoom;
  const project = (rect: ImageCrop) => ({
    x: left + rect.x * zoom, y: top + rect.y * zoom,
    width: rect.width * zoom, height: rect.height * zoom,
  });
  const rotation = getNodeRotation(current);
  const center = { x: left + size.width * zoom / 2, y: top + size.height * zoom / 2 };
  // Keep the bar anchored to the image as the crop shrinks. Only make
  // extra room when expanding a previous crop beyond the old block.
  const box = getNodeVisualBounds(current);
  const cropBounds = draft?.frame ? getNodeVisualBounds(reframeImage(current, draft.frame)) : box;
  const anchorTop = Math.min(box.y, cropBounds.y);
  const anchor = {
    x: x + box.x * zoom, y: y + anchorTop * zoom,
    width: (box.right - box.x) * zoom, height: (Math.max(box.bottom, cropBounds.bottom) - anchorTop) * zoom,
  };

  const { layer, bar } = useProjectedFormatPosition(anchor, { imageRotation: rotation, editing: !!mode });

  // A save acknowledgement can replace the source by an equal copy. An
  // actual concurrent edit invalidates the draft instead of overwriting it.
  useLayoutEffect(() => {
    if (draft && !boardValuesEqual(node, draft.source)) {
      setDraft(undefined);
      preview(null);
    } else if (draft && draft.next !== draft.source) {
      preview({ source: node, next: draft.next });
    } else preview(null);
  }, [draft?.next, node, preview]);
  useLayoutEffect(() => () => preview(null), [preview]);

  function finish(apply: boolean, focus = true) {
    // Both the canvas capture listener and Radix can close the same edit
    // on a single outside press, before React has rendered the new state.
    if (!draft || finished.current === draft) return;
    finished.current = draft;
    const invalid = menu.current?.querySelector('input[aria-invalid="true"]');
    let next = draft.next;
    const crop = draft.frame;
    if (crop && layout && (["x", "y", "width", "height"] as const)
        .some(axis => Math.abs(crop[axis] - layout.visible[axis]) > 1e-6))
      next = cropImage(next, layout.original, crop);
    if (!apply || invalid) next = draft.source;
    if (!boardValuesEqual(next, draft.source)) commit({ source: draft.source, next });
    setDraft(undefined);
    if (focus) layer.current?.closest<HTMLElement>(".board-workspace")?.focus({ preventScroll: true });
    return next;
  }
  const outside = useEffectEvent((event: PointerEvent) => {
    const target = event.target;
    if (!(target instanceof Element) || layer.current?.contains(target) || menu.current?.contains(target) ||
        target.closest(".miracle-color-picker") || menu.current?.querySelector('[aria-expanded="true"]')) return;
    finish(true, false);
  });
  useEffect(() => {
    if (!mode) return;
    const owner = layer.current!.ownerDocument;
    owner.addEventListener("pointerdown", outside, true);
    return () => owner.removeEventListener("pointerdown", outside, true);
  }, [mode]);

  useLayoutEffect(() => {
    if (mode === "crop") bar.current?.focus({ preventScroll: true });
  }, [mode]);

  function open(mode: Mode) {
    // The toolbar stops pointer propagation. A direct switch between
    // triggers must finish the previous edit before starting another.
    const source = finish(true, false) ?? node;
    setDraft({ mode, source, next: source });
  }
  useLayoutEffect(() => {
    // The overlay will appear as soon as the thumbnail supplies its natural size.
    if (cropRequested && !uploading && mode !== "crop") open("crop");
  }, [cropRequested]);
  function resetCrop() {
    if (draft?.mode === "crop" && layout) setDraft({ ...draft, frame: layout.original });
  }
  async function replace(file: File) {
    setUploading(true);
    try {
      const uploaded = await uploadBoardImage(file);
      if (!layer.current || uploaded.image.id === image.id) return;
      commit({ source: node, next: replaceImage(node, uploaded.image) });
      layer.current?.closest<HTMLElement>(".board-workspace")?.focus({ preventScroll: true });
    } catch (error) {
      if (layer.current) onError((error as Error).message);
    } finally {
      if (layer.current) setUploading(false);
    }
  }
  function patch(values: Partial<BoardImage>) {
    if (!draft) return;
    const next = { ...current, data: { ...current.data, image: { ...picture, ...values } } };
    setDraft({ ...draft, next });
  }
  const visible = layout?.visible ?? size;
  const limit = Math.min(visible.width, visible.height) / 2;
  return (
    <div ref={layer} className="image-tools-layer canvas-format-layer nodrag nopan nokey"
      data-cropping={!!frame || undefined}
      onPointerDown={stop} onMouseDown={stop} onClick={stop} onDoubleClick={stop}
      onCopy={stop} onPaste={stop} onCut={stop} onKeyUp={stop}
      onKeyDownCapture={event => {
        if (mode !== "crop" || event.nativeEvent.isComposing || !event.currentTarget.contains(event.target as Node)) return;
        const enter = event.key === "Enter" &&
          !(event.target as Element).closest("button:not([data-crop-handle])");
        const reset = event.key === "Home" && !event.ctrlKey && !event.metaKey && !event.altKey;
        if (event.key === "Escape" || enter || reset) {
          event.preventDefault();
          event.stopPropagation();
          if (reset) resetCrop();
          else finish(enter);
        }
      }}
      onKeyDown={stop}
    >
      {frame && draft && layout && (
        <ImageCropOverlay src={src} original={project(layout.original)} frame={project(frame)}
          zoom={zoom} rotation={rotation} center={center} onReset={resetCrop}
          onChange={rect => setDraft({ ...draft, frame: {
            x: (rect.x - left) / zoom, y: (rect.y - top) / zoom,
            width: rect.width / zoom, height: rect.height / zoom,
          } })} />
      )}
      <CanvasFormatBar ref={bar} className="image-tools" tabIndex={-1}
        aria-label="Форматирование изображения" aria-busy={uploading}
        onMouseDown={event => {
          if (event.currentTarget.contains(event.target as Node) && (event.target as Element).closest("button"))
            event.preventDefault();
        }}>
        <input ref={fileInput} type="file" hidden disabled={uploading}
          accept={BOARD_IMAGE_MIME_TYPES.join(",")} aria-label="Новый файл изображения"
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void replace(file);
          }} />
        <ImageTool label="Заменить изображение" className="image-tools-thumbnail" disabled={uploading}
          onClick={() => {
            finish(true, false);
            fileInput.current?.click();
          }}>
          <img src={src} alt="" draggable={false} onError={() => {
            if (mode === "crop") finish(false);
          }} onLoad={({ currentTarget: img }) =>
            setNatural({ width: img.naturalWidth, height: img.naturalHeight })} />
        </ImageTool>
        <ImageTool label="Обрезать изображение" pressed={mode === "crop"} disabled={!natural || uploading}
          title={mode === "crop" ? "Применить обрезку (Enter) · Отменить (Esc) · Сбросить (Home)" : undefined}
          onClick={() => mode === "crop" ? finish(true) : open("crop")}>
          <Crop size={16} aria-hidden="true" />
        </ImageTool>
        <FormatDivider />
        <ImageAppearance values={imageAppearanceValues(picture)} limit={limit} patch={patch}
          draft={{ mode, menu, disabled: uploading, open, close: cancelled => finish(!cancelled, false) }} />
      </CanvasFormatBar>
    </div>
  );
}
