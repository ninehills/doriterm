/**
 * The variable that keeps a packaged app from looking for, downloading or installing an update. The e2e launch helper
 * sets it on every launch: a release smoke must test the exact file the draft ships, and an update installed as the app
 * quits replaces that file (electron-updater overwrites a running AppImage in place, #3997).
 */
export const UPDATES_ENV = "DORITERM_UPDATES";

/** Whether this launch watches for updates: on, unless its environment says exactly `off`. */
export function updatesOn(env: Readonly<Record<string, string | undefined>>): boolean {
  return env[UPDATES_ENV] !== "off";
}
