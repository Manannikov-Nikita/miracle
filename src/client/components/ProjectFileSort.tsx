import { createContext, useState, useSyncExternalStore } from "react";
import { ArrowDown, ArrowUp } from "@phosphor-icons/react";

type Column = "name" | "modified";
type Sort = { column: Column; descending: boolean };
const initial: Sort = { column: "name", descending: false };
const key = "miracle.projectFileSort";
export const ProjectSortContext = createContext<Sort | undefined>(undefined);

const showKey = "miracle.showModifiedTime";
function subscribe(listener: () => void) {
  window.addEventListener(showKey, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(showKey, listener);
    window.removeEventListener("storage", listener);
  };
}
function readVisibility() {
  try {
    return localStorage.getItem(showKey) === "true";
  } catch {
    return false;
  }
}
export function useModifiedTime() {
  return useSyncExternalStore(subscribe, readVisibility, () => false);
}
export function saveModifiedTime(show: boolean) {
  try {
    localStorage.setItem(showKey, String(show));
    window.dispatchEvent(new Event(showKey));
    return true;
  } catch {
    return false;
  }
}

function readSort(): Sort {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      (value?.column === "name" || value?.column === "modified") &&
      typeof value.descending === "boolean"
    )
      return value;
  } catch {
    /* Storage may be disabled. */
  }
  return initial;
}

export function useProjectSort() {
  const [sort, setSort] = useState(readSort);
  function toggle(column: Column) {
    const descending =
      column === sort.column ? !sort.descending : column === "modified";
    const next = { column, descending };
    setSort(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Keep the selection for this session. */
    }
  }
  return { sort, toggle };
}

export function ProjectSortHeader({
  sort,
  toggle,
}: ReturnType<typeof useProjectSort>) {
  const pointsUp =
    sort.column === "modified" ? sort.descending : !sort.descending;
  const Arrow = pointsUp ? ArrowUp : ArrowDown;
  return (
    <div className="project-sort" role="group" aria-label="Сортировка файлов">
      {(["name", "modified"] as const).map((column) => {
        const active = sort.column === column;
        const label = column === "name" ? "Имя" : "Изменено";
        const direction =
          column === "modified"
            ? sort.descending
              ? "сначала новые"
              : "сначала старые"
            : sort.descending
              ? "по убыванию"
              : "по возрастанию";
        return (
          <button
            key={column}
            type="button"
            aria-pressed={active}
            aria-label={active ? label + ", " + direction : label}
            onClick={() => toggle(column)}
          >
            {label}
            {active && <Arrow size={12} aria-hidden="true" />}
          </button>
        );
      })}
    </div>
  );
}

const names = new Intl.Collator("en", { numeric: true });
export function sortEntries<T extends { name: string }>(
  entries: readonly T[],
  sort: Sort,
  modified: (entry: T) => string | undefined,
) {
  const sign = sort.descending ? -1 : 1;
  return entries
    .map((entry) => ({
      entry,
      time: sort.column === "modified" ? Date.parse(modified(entry) ?? "") : 0,
    }))
    .sort((a, b) => {
      if (sort.column === "modified") {
        const missing = Number(isNaN(a.time)) - Number(isNaN(b.time));
        if (missing) return missing;
        const delta = a.time - b.time;
        if (delta) return sign * delta;
      }
      const x = a.entry.name,
        y = b.entry.name;
      const order = names.compare(x, y) || (x < y ? -1 : x > y ? 1 : 0);
      return sort.column === "name" ? sign * order : order;
    })
    .map((item) => item.entry);
}

const date = new Intl.DateTimeFormat("ru", { dateStyle: "short" });
const time = new Intl.DateTimeFormat("ru", { timeStyle: "short" });
const timestamp = new Intl.DateTimeFormat("ru", {
  dateStyle: "short",
  timeStyle: "medium",
});

export function fileRowLabel(name: string, value?: string) {
  const stamp = new Date(value ?? "");
  return {
    "aria-label": name,
    "aria-description": isNaN(stamp.getTime())
      ? undefined
      : "Изменено " + timestamp.format(stamp),
  };
}

export function ModifiedTime({ value }: { value?: string }) {
  const stamp = new Date(value ?? "");
  if (isNaN(stamp.getTime()))
    return <span className="project-modified">—</span>;
  const today = stamp.toDateString() === new Date().toDateString();
  return (
    <time
      className="project-modified"
      dateTime={value}
      title={timestamp.format(stamp)}
    >
      {(today ? time : date).format(stamp)}
    </time>
  );
}
