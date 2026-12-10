import { useSyncExternalStore } from "react";

export type Locale = "en" | "zh-CN";
export type LocalePreference = "system" | Locale;
export type TranslationDict = Readonly<Record<string, string>>;
export type LocaleLoader = () => Promise<TranslationDict>;

export const LOCALE_STORAGE_KEY = "doriface.locale";

const dicts: Partial<Record<Locale, Record<string, string>>> = {};
const loaders: Partial<Record<Locale, LocaleLoader>> = {};
const inflight: Partial<Record<Locale, Promise<void>>> = {};
const storeListeners = new Set<() => void>();
const localeListeners = new Set<(locale: Locale) => void>();

const isPreference = (value: unknown): value is LocalePreference =>
  value === "system" || value === "en" || value === "zh-CN";

function readStoredPreference(): LocalePreference {
  try {
    const stored = typeof localStorage === "undefined" ? null : localStorage.getItem(LOCALE_STORAGE_KEY);
    return isPreference(stored) ? stored : "system";
  } catch {
    return "system";
  }
}

function writeStoredPreference(pref: LocalePreference): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(LOCALE_STORAGE_KEY, pref);
  } catch {
    // Storage may be unavailable or refused.
  }
}

function syncDocumentLang(locale: Locale): void {
  try {
    if (typeof document !== "undefined" && document.documentElement !== null) {
      document.documentElement.lang = locale;
    }
  } catch {
    // Non-DOM environment.
  }
}

export function resolveLocale(pref: LocalePreference): Locale {
  if (pref === "en" || pref === "zh-CN") return pref;
  return typeof navigator !== "undefined" && typeof navigator.language === "string" && /^zh\b/i.test(navigator.language)
    ? "zh-CN"
    : "en";
}

let preference: LocalePreference = readStoredPreference();
let currentT: typeof t = (english, vars) => t(english, vars);

function notifyStore(): void {
  currentT = (english, vars) => t(english, vars);
  for (const listener of storeListeners) listener();
}

function notifyLocale(locale: Locale): void {
  for (const listener of localeListeners) listener(locale);
}

export function getLocalePreference(): LocalePreference {
  return preference;
}

export function getLocale(): Locale {
  return resolveLocale(preference);
}

export function registerLocaleLoader(locale: Locale, loader: LocaleLoader): void {
  loaders[locale] = loader;
  delete inflight[locale];
}

export function registerTranslations(locale: Locale, dict: TranslationDict): void {
  dicts[locale] = { ...dicts[locale], ...dict };
  notifyStore();
}

export function ensureLocaleLoaded(locale?: Locale): Promise<void> {
  const target = locale ?? getLocale();
  const loader = loaders[target];
  if (loader === undefined) return Promise.resolve();
  const cached = inflight[target];
  if (cached !== undefined) return cached;
  const pending = loader().then(
    (dict) => registerTranslations(target, dict),
    (error: unknown) => {
      if (inflight[target] === pending) delete inflight[target];
      throw error;
    },
  );
  inflight[target] = pending;
  return pending;
}

export function onLocaleChange(listener: (locale: Locale) => void): () => void {
  localeListeners.add(listener);
  return () => {
    localeListeners.delete(listener);
  };
}

async function applyPreference(pref: LocalePreference): Promise<Locale> {
  preference = pref;
  const resolved = resolveLocale(pref);
  syncDocumentLang(resolved);
  if (resolved === "zh-CN") {
    try {
      await ensureLocaleLoaded("zh-CN");
    } catch {
      // Keep English fallback strings when the lazy locale chunk fails to load.
    }
  }
  if (preference !== pref) return getLocale();
  notifyStore();
  notifyLocale(resolved);
  return resolved;
}

export function setLocalePreference(pref: LocalePreference): Promise<Locale> {
  writeStoredPreference(pref);
  return applyPreference(pref);
}

export function initI18n(): Promise<Locale> {
  return applyPreference(readStoredPreference());
}

export function t(english: string, vars?: Readonly<Record<string, string | number>>): string {
  const locale = getLocale();
  const template = locale === "en" ? english : (dicts[locale]?.[english] ?? english);
  if (vars === undefined) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (Object.hasOwn(vars, key) ? String(vars[key]) : match));
}

function subscribe(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

const getT = (): typeof t => currentT;

export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, getLocale);
}

export function useLocalePreference(): LocalePreference {
  return useSyncExternalStore(subscribe, getLocalePreference, getLocalePreference);
}

export function useT(): typeof t {
  return useSyncExternalStore(subscribe, getT, getT);
}
