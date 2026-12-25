// Only the first pipe marks the cursor. Later pipes belong to the source.
export function cursorIn(source: string) {
  const cursor = source.indexOf("|");
  if (cursor < 0) throw new Error("Missing cursor marker in editor fixture");
  return [source.slice(0, cursor) + source.slice(cursor + 1), cursor] as const;
}
