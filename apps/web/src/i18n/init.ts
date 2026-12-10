import { initI18n, onLocaleChange, registerLocaleLoader, type Locale } from "@doriface/ui";
import { setDesktopLocale } from "../desktop/bridge.ts";

let stopSync: (() => void) | null = null;

/**
 * Bootstraps web i18n before the first render: registers the lazy Simplified Chinese locale bundle (kept out of the
 * initial chunk via dynamic `import()`), syncs every locale change to the desktop shell, and awaits `initI18n()`.
 */
export async function initWebI18n(scope: object = globalThis): Promise<Locale> {
  registerLocaleLoader("zh-CN", async () => (await import("./locales/zh-CN.ts")).ZH_CN);
  stopSync?.();
  let lastSynced: Locale | null = null;
  const sync = (locale: Locale): void => {
    if (locale === lastSynced) return;
    lastSynced = locale;
    setDesktopLocale(locale, scope);
  };
  stopSync = onLocaleChange(sync);
  const locale = await initI18n();
  sync(locale);
  return locale;
}
