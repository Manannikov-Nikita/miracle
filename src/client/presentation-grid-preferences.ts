import type { PresentationGrid } from "../shared/types";
import { api, json } from "./api";

const endpoint = "/api/settings/presentation-grid";

export function loadDefaultPresentationGrid() {
  return api<PresentationGrid>(endpoint, { cache: "no-store" });
}

export function saveDefaultPresentationGrid(grid: PresentationGrid) {
  return api<PresentationGrid>(endpoint, { method: "PUT", body: json(grid) });
}
