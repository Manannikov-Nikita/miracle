import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { isLocalFont, type TextFont } from "../shared/text-style";
import type { BoardNode } from "../shared/types";
import {
  fontLabel,
  fontOption,
  isSystemFont,
  textFontOptions,
} from "./board/text-fonts";

// Keep only family names in memory, never font bytes or the system inventory
// in preferences, documents, or requests to the local server.
type FontQuery = () => Promise<ReadonlyArray<{ family: string }>>;
type Catalog = {
  status: "idle" | "loading" | "ready" | "denied" | "error";
  options: ReturnType<typeof fontOption>[];
};
const empty: Catalog = { status: "idle", options: [] };
let catalog = empty;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(next: Catalog) {
  catalog = next;
  for (const listener of listeners) listener();
}
export function useSystemFonts() {
  return useSyncExternalStore(
    subscribe,
    () => catalog,
    () => empty,
  );
}
function fontQuery() {
  return typeof window === "undefined"
    ? undefined
    : (window as Window & { queryLocalFonts?: FontQuery }).queryLocalFonts;
}
export function canListFonts() {
  return typeof fontQuery() === "function";
}

export function additionalFonts(faces: ReadonlyArray<{ family: string }>) {
  const known = new Set(
    textFontOptions.map(({ label }) => label.toLowerCase()),
  );
  const options = [];
  for (const { family } of faces) {
    const name = family.trim();
    const id = "local:" + name;
    if (!isLocalFont(id) || known.has(name.toLowerCase())) continue;
    known.add(name.toLowerCase());
    options.push(fontOption(id));
  }
  return options.sort((a, b) => a.label.localeCompare(b.label));
}

// Call only from the user's button press. Browsers require transient activation.
export async function listSystemFonts() {
  const query = fontQuery();
  if (!query || catalog.status === "loading") return;
  publish({ status: "loading", options: [] });
  try {
    const options = additionalFonts(await query.call(window));
    publish({ status: "ready", options });
  } catch (error) {
    const denied =
      error instanceof DOMException &&
      (error.name === "NotAllowedError" || error.name === "SecurityError");
    publish({ status: denied ? "denied" : "error", options: [] });
  }
}

const aliases: Partial<Record<TextFont, string>> = {
  arial: "ArialMT",
  arialBlack: "Arial-Black",
  helveticaNeue: "HelveticaNeue",
};

// CSS local() accepts face/PostScript names. A saved family may have just a
// regular face, and can still be used by name without listing the computer.
export async function missingFont(value: TextFont) {
  if (!isSystemFont(value) || typeof FontFace === "undefined") return false;
  const name = fontLabel(value);
  if (catalog.options.some((option) => option.label === name)) return false;
  const sources = [
    name,
    name + " Regular",
    aliases[value] ?? name.replaceAll(" ", "") + "-Regular",
  ];
  try {
    await new FontFace(
      "MiracleLocalCheck",
      sources.map((face) => `local("${face}")`).join(", "),
    ).load();
    return false;
  } catch {
    return true;
  }
}

export function useMissingFont(value?: TextFont | "") {
  const [missing, setMissing] = useState<TextFont>();
  const { options } = useSystemFonts();
  useEffect(() => {
    if (!value || !isSystemFont(value)) return;
    let active = true;
    void missingFont(value).then((unavailable) => {
      if (active) setMissing(unavailable ? value : undefined);
    });
    return () => {
      active = false;
    };
  }, [value, options]);
  return Boolean(value && missing === value);
}

export function useFontChoices(value: TextFont | "", choices = textFontOptions) {
  const { options } = useSystemFonts();
  const missing = useMissingFont(value);
  const fonts = useMemo(() => {
    const all = [...choices, ...options];
    // A project may name a font even before local discovery is authorized.
    if (value && !all.some(item => item.value === value)) all.push(fontOption(value));
    return all;
  }, [value, choices, options]);
  return { fonts, missing };
}

export async function unavailableBoardFonts(nodes: BoardNode[]) {
  const used = new Set<TextFont>();
  const add = (value?: TextFont) => {
    if (value && isSystemFont(value)) used.add(value);
  };
  for (const { data } of nodes) {
    if (data.sourceOnly) continue;
    add(data.textStyle?.fontFamily);
    add(data.shape?.fontFamily);
    add(data.table?.appearance?.headerFontFamily);
    add(data.table?.appearance?.rowFontFamily);
    for (const rule of data.visualTable?.formatting ?? []) add(rule.style.fontFamily);
    for (const rule of data.table?.formatting ?? []) add(rule.style.fontFamily);
    for (const run of data.textRuns ?? []) add(run.fontFamily);
  }
  const absent: string[] = [];
  for (const value of used) {
    if (await missingFont(value)) absent.push(fontLabel(value));
    if (absent.length === 4) break;
  }
  return absent;
}
