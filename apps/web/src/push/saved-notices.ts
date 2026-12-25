import { DEFAULT_PUSH_PREFS, parsePushClientLine, type PushPrefs } from "@doriface/protocol";

export const DESKTOP_NOTICES_KEY = "doriface.desktop-notices";

export interface SavedNotices {
  readonly on: boolean;
  readonly prefs: PushPrefs;
}

/** What Settings saved here; anything unreadable is notifications off with every event. */
export function parseSavedNotices(raw: string | null): SavedNotices {
  const off: SavedNotices = { on: false, prefs: DEFAULT_PUSH_PREFS };
  try {
    const value: unknown = JSON.parse(raw ?? "null");
    if (typeof value !== "object" || value === null) return off;
    const prefs: unknown = Reflect.get(value, "prefs");
    const line = parsePushClientLine(JSON.stringify({ t: "prefs", endpoint: "https://prefs.invalid/", prefs }));
    return { on: Reflect.get(value, "on") === true, prefs: line.t === "prefs" ? line.prefs : DEFAULT_PUSH_PREFS };
  } catch {
    return off;
  }
}

export interface NoticeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
