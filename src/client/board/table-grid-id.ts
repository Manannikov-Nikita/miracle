// AG Grid writes HTML-escaped IDs into DOM attributes, but its API and the
// saved table use the original strings. Pivot keys contain JSON quotes.
export type GridIdAttribute = "col-id" | "row-id";

const entities: Record<string, string> = {
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
};
const characters = Object.fromEntries(Object.entries(entities).map(([char, entity]) => [entity, char]));

export function readGridId(element: Element | null, attribute: GridIdAttribute) {
  // Decode once so a literal "&quot;" in a category stays intact.
  return element?.getAttribute(attribute)?.replace(/&(?:amp|lt|gt|quot|#39);/g, entity => characters[entity]);
}

export function findGridItem(grid: Element, selector: string, attribute: GridIdAttribute, id: string) {
  // Avoid a second escape language for serialized pivot IDs and row keys.
  // Only scan rendered grid items, retaining direct lookup for plain IDs.
  if (/^[\w.:-]+$/.test(id)) return grid.querySelector(`${selector}[${attribute}="${id}"]`);
  const value = id.replace(/[&<>"']/g, char => entities[char]);
  for (const element of grid.querySelectorAll(`${selector}[${attribute}]`)) {
    if (element.getAttribute(attribute) === value) return element;
  }
  return null;
}
