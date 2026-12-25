export function normalizeSettingsText(value: string) {
  return value
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/(\p{L})[-‐‑–—](?=\p{L})/gu, "$1 ");
}

export function settingsTerms(query: string) {
  return normalizeSettingsText(query).trim().split(/\s+/).filter(Boolean);
}
