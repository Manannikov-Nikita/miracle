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

export function gridIdSelector(attribute: GridIdAttribute, id: string) {
  const value = id.replace(/[&<>"']/g, char => entities[char]);
  return `[${attribute}="${CSS.escape(value)}"]`;
}
