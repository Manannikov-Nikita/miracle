import { useSyncExternalStore } from "react";
import { DATE_ALIAS_PATTERN, DEFAULT_DATE_ALIAS } from "../shared/date-batch";

const key = "miracle.sql-editor.date-alias";

function read() {
  try {
    const value = window.localStorage.getItem(key);
    if (value && DATE_ALIAS_PATTERN.test(value)) return value;
  } catch { /* The default remains available without browser storage. */ }
  return DEFAULT_DATE_ALIAS;
}

function subscribe(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key === key) listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(key, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(key, listener);
  };
}

export function useDateAlias() {
  return useSyncExternalStore(subscribe, read, () => DEFAULT_DATE_ALIAS);
}

export function saveDateAlias(value: string) {
  const name = value.trim().replace(/^\{\{(.*)\}\}$/, "$1");
  if (!DATE_ALIAS_PATTERN.test(name))
    throw new Error("Введите от 1 до 64 букв, цифр или знаков подчёркивания. Первый символ — буква или подчёркивание.");
  window.localStorage.setItem(key, name);
  window.dispatchEvent(new Event(key));
  return name;
}
