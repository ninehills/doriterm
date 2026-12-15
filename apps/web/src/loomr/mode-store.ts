import { useSyncExternalStore } from "react";
import { guardedLocalStorage } from "../storage/guarded.ts";

export type AppMode = "terminal" | "loomr";

const key = "doriterm.mode";
const storage = guardedLocalStorage();
let mode: AppMode = storage.getItem(key) === "loomr" ? "loomr" : "terminal";
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getAppMode = (): AppMode => mode;

export function useAppMode(): AppMode {
  return useSyncExternalStore(subscribe, getAppMode, getAppMode);
}

export function setAppMode(next: AppMode): void {
  if (next === mode) return;
  mode = next;
  storage.setItem(key, next);
  for (const listener of listeners) listener();
}

export function toggleAppMode(): void {
  setAppMode(mode === "loomr" ? "terminal" : "loomr");
}
