import type { BoardImage } from "../../shared/board-images";
import type { StoredNotebookOutput } from "../../shared/notebook-output";
import {
  notebookImageInput,
  notebookSnapshotNodes,
  staticNotebookOutput,
  validateNotebookImages,
  type DisplayOutput,
} from "../../shared/notebook-snapshot";
import type { BoardNode } from "../../shared/types";
import { api, json } from "../api";

export {
  normalizeOutputs,
  type DisplayOutput,
} from "../../shared/notebook-snapshot";

export const NOTEBOOK_OUTPUT_MIME = "application/x-miracle-notebook-output";
export type DroppedOutput = { title: string; items: readonly DisplayOutput[] };
// Keep notebook data inside this window while dragging, including large plots.
let activeDrag: { id: string; output: DroppedOutput } | undefined;
export function startOutputDrag(
  transfer: Pick<DataTransfer, "setData" | "effectAllowed">,
  output: DroppedOutput,
) {
  activeDrag = { id: crypto.randomUUID(), output };
  transfer.effectAllowed = "copy";
  transfer.setData(NOTEBOOK_OUTPUT_MIME, activeDrag.id);
}
export function readOutputDrag(
  transfer: Pick<DataTransfer, "getData">,
): DroppedOutput | null {
  return activeDrag && transfer.getData(NOTEBOOK_OUTPUT_MIME) === activeDrag.id
    ? activeDrag.output
    : null;
}
export function endOutputDrag() {
  activeDrag = undefined;
}

type Upload = (
  image: ReturnType<typeof notebookImageInput>,
) => Promise<BoardImage>;
const uploadImage: Upload = (image) =>
  api<BoardImage>("/api/board-images", { method: "POST", body: json(image) });

export async function saveDroppedOutput(
  { title, items }: DroppedOutput,
  position: BoardNode["position"],
  upload: Upload = uploadImage,
): Promise<BoardNode[]> {
  validateNotebookImages(items);
  const outputs: StoredNotebookOutput[] = [];
  for (const item of items) {
    if (item.type === "inline-image") {
      const image = await upload(notebookImageInput(item, outputs.length));
      outputs.push({ type: "image", image });
    } else {
      outputs.push(staticNotebookOutput(item));
    }
  }
  return notebookSnapshotNodes(crypto.randomUUID(), title, outputs, position);
}
