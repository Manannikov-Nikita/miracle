// Keep the first field in the original single-column format on disk.
export type SortOrder<Key> = Key & { thenBy?: Key[] };
type Direction = "asc" | "desc";
export type SortPriority = { direction: Direction; priority?: number };
export type TableSortKey = { column: string; direction: Direction };
export type GridSortKey = { columnId: string; direction: Direction; semanticType?: "date" };
type SortKey = TableSortKey | GridSortKey;

export function sortKeys<Key extends SortKey>(sort?: SortOrder<Key>): Key[] {
  if (!sort) return [];
  const { thenBy, ...first } = sort;
  return [first as Key, ...(thenBy ?? [])];
}

export function packSort<Key extends SortKey>(keys: Key[]): SortOrder<Key> | undefined {
  const [first, ...thenBy] = keys;
  return thenBy.length ? { ...first, thenBy } : first;
}

function field(key: SortKey) {
  return "columnId" in key ? key.columnId : key.column;
}

export function uniqueSortColumns(sort: SortOrder<SortKey>) {
  const keys = sortKeys(sort);
  return new Set(keys.map(field)).size === keys.length;
}

// Match the SQL result grid: each click changes just one key, in place.
export function cycleSort<Key extends SortKey>(sort: SortOrder<Key> | undefined, ascending: Key) {
  const keys = sortKeys(sort);
  const index = keys.findIndex(key => field(key) === field(ascending));
  if (index < 0) keys.push(ascending);
  else if (keys[index].direction === "asc") keys[index] = { ...ascending, direction: "desc" };
  else keys.splice(index, 1);
  return packSort(keys);
}

export function sortPriorities(sort?: SortOrder<SortKey>): Map<string, SortPriority> {
  const keys = sortKeys(sort);
  return new Map(keys.map((key, index) => [
    field(key), { direction: key.direction, priority: keys.length > 1 ? index + 1 : undefined },
  ]));
}
