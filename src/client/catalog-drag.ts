export const catalogDragType = "application/x-miracle-catalog-entry";

export type CatalogFile =
  | { kind: "project"; path: string }
  | { kind: "notebook" | "remote"; connectionId: string; path: string };

export function startCatalogDrag(
  data: DataTransfer,
  workspaceId: string,
  file: CatalogFile,
) {
  data.setData(catalogDragType, JSON.stringify({ workspaceId, ...file }));
  data.effectAllowed = "copyMove";
}

export function readCatalogDrag(
  data: DataTransfer,
  workspaceId: string,
): CatalogFile | undefined {
  try {
    const file = JSON.parse(data.getData(catalogDragType));
    if (
      file?.workspaceId !== workspaceId ||
      typeof file.path !== "string" ||
      !file.path
    )
      return;
    if (file.kind === "project") return { kind: "project", path: file.path };
    if (
      (file.kind === "notebook" || file.kind === "remote") &&
      typeof file.connectionId === "string"
    )
      return {
        kind: file.kind,
        connectionId: file.connectionId,
        path: file.path,
      };
  } catch {
    // Unrelated browser drags do not carry a project file.
  }
}
