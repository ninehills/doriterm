import { afterEach, describe, expect, test } from "bun:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { CopyBlock } from "./components/copy-block.tsx";
import { NeedsYouPill } from "./components/needs-you-pill.tsx";
import { FakeElement, FakeText, type FakeNode } from "./components/scroll-area-test-dom.ts";
import { createDomHarness } from "./components/scroll-area-test-harness.ts";
import { StatusChip } from "./components/status.tsx";
import {
  ensureLocaleLoaded,
  getLocale,
  getLocalePreference,
  initI18n,
  LOCALE_STORAGE_KEY,
  onLocaleChange,
  registerLocaleLoader,
  registerTranslations,
  resolveLocale,
  setLocalePreference,
  t,
  useLocale,
  useLocalePreference,
  useT,
  type Locale,
} from "./i18n.ts";

class MemoryStorage {
  private readonly entries = new Map<string, string>();
  getItem(key: string): string | null {
    return this.entries.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.entries.set(key, value);
  }
  removeItem(key: string): void {
    this.entries.delete(key);
  }
  clear(): void {
    this.entries.clear();
  }
}

function readText(node: FakeNode): string {
  if (node instanceof FakeText) {
    const value = (node as FakeText & { readonly nodeValue?: string }).nodeValue;
    return typeof value === "string" ? value : node.textContent;
  }
  if (node instanceof FakeElement) {
    if (node.childNodes.length === 0) {
      const direct = (node as FakeElement & { readonly textContent?: string }).textContent;
      return typeof direct === "string" ? direct : "";
    }
    return node.childNodes.map(readText).join("");
  }
  return "";
}

const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");

function restoreGlobal(name: string, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor === undefined) Reflect.deleteProperty(globalThis, name);
  else Object.defineProperty(globalThis, name, descriptor);
}

function setNavigatorLanguage(language: string | undefined): void {
  if (language === undefined) {
    Reflect.deleteProperty(globalThis, "navigator");
    return;
  }
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { language },
  });
}

afterEach(async () => {
  restoreGlobal("navigator", originalNavigator);
  restoreGlobal("localStorage", originalLocalStorage);
  restoreGlobal("document", originalDocument);
  registerLocaleLoader("zh-CN", async () => ({}));
  await setLocalePreference("system");
});

describe("resolveLocale", () => {
  test("honors explicit preferences and falls back to en when navigator is absent", () => {
    setNavigatorLanguage(undefined);
    expect(resolveLocale("en")).toBe("en");
    expect(resolveLocale("zh-CN")).toBe("zh-CN");
    expect(resolveLocale("system")).toBe("en");
  });

  test("resolves system preference from navigator.language", () => {
    for (const lang of ["zh", "zh-CN", "zh-Hans", "zh-TW", "ZH-cn"]) {
      setNavigatorLanguage(lang);
      expect(resolveLocale("system")).toBe("zh-CN");
    }
    for (const lang of ["en", "en-US", "ja-JP", "fr-FR", "zhx", ""]) {
      setNavigatorLanguage(lang);
      expect(resolveLocale("system")).toBe("en");
    }
  });
});

describe("persistence, document.lang, and notifications", () => {
  test("persists preference to localStorage, syncs documentElement.lang without touching translate=no, and restores on initI18n", async () => {
    const storage = new MemoryStorage();
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
    const documentElement = { lang: "en", translate: "no" };
    Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement } });

    const seen: Locale[] = [];
    const unsubscribe = onLocaleChange((locale) => seen.push(locale));
    try {
      expect(await setLocalePreference("zh-CN")).toBe("zh-CN");
      expect(storage.getItem(LOCALE_STORAGE_KEY)).toBe("zh-CN");
      expect(getLocalePreference()).toBe("zh-CN");
      expect(getLocale()).toBe("zh-CN");
      expect(documentElement.lang).toBe("zh-CN");
      expect(documentElement.translate).toBe("no");
      expect(seen).toEqual(["zh-CN"]);

      // Reset in-memory state via another preference, then restore from storage via initI18n.
      storage.setItem(LOCALE_STORAGE_KEY, "zh-CN");
      await setLocalePreference("en");
      expect(documentElement.lang).toBe("en");
      expect(documentElement.translate).toBe("no");

      storage.setItem(LOCALE_STORAGE_KEY, "zh-CN");
      expect(await initI18n()).toBe("zh-CN");
      expect(getLocalePreference()).toBe("zh-CN");
      expect(documentElement.lang).toBe("zh-CN");
      expect(documentElement.translate).toBe("no");
      expect(seen).toEqual(["zh-CN", "en", "zh-CN"]);

      // Invalid stored value falls back cleanly to system -> en.
      storage.setItem(LOCALE_STORAGE_KEY, "invalid-locale");
      expect(await initI18n()).toBe("en");
      expect(getLocalePreference()).toBe("system");
    } finally {
      unsubscribe();
    }

    await setLocalePreference("zh-CN");
    expect(seen).toEqual(["zh-CN", "en", "zh-CN", "en"]);
  });

  test("survives a refusing localStorage without throwing", async () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem() {
          throw new Error("SecurityError");
        },
        setItem() {
          throw new Error("QuotaExceededError");
        },
      },
    });
    expect(await initI18n()).toBe("en");
    expect(await setLocalePreference("zh-CN")).toBe("zh-CN");
    expect(getLocale()).toBe("zh-CN");
  });
});

describe("lazy loading, translation lookup, interpolation, and fallback", () => {
  test("loads a locale lazily once, caches the promise, retries after failure, and merges dictionaries", async () => {
    let attempts = 0;
    registerLocaleLoader("zh-CN", async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("offline");
      return {
        "Hello {name}": "你好，{name}",
        "{count} tabs": "{count} 个标签页",
      };
    });

    await expect(ensureLocaleLoaded("zh-CN")).rejects.toThrow("offline");
    expect(attempts).toBe(1);

    await Promise.all([ensureLocaleLoaded("zh-CN"), ensureLocaleLoaded("zh-CN")]);
    await ensureLocaleLoaded("zh-CN");
    expect(attempts).toBe(2);

    registerTranslations("zh-CN", { Details: "详情" });

    // English always returns the English template even with zh-CN loaded.
    await setLocalePreference("en");
    expect(t("Hello {name}", { name: "Dori" })).toBe("Hello Dori");
    expect(t("Details")).toBe("Details");

    await setLocalePreference("zh-CN");
    expect(t("Hello {name}", { name: "Dori" })).toBe("你好，Dori");
    expect(t("{count} tabs", { count: 4 })).toBe("4 个标签页");
    expect(t("Details")).toBe("详情");
    // Unregistered key falls back to English with placeholders interpolated.
    expect(t("Untranslated {n} items {unknown} {toString}", { n: 2 })).toBe(
      "Untranslated 2 items {unknown} {toString}",
    );
  });
});

function ReactProbe() {
  const locale = useLocale();
  const pref = useLocalePreference();
  const tr = useT();
  return createElement(
    "div",
    null,
    createElement("span", { "data-meta": "" }, `${locale}/${pref}:${tr("Greeting {who}", { who: "user" })}`),
    createElement(StatusChip, { status: "blocked" }),
    createElement(NeedsYouPill, { count: 3, onOpen: () => {} }),
    createElement(CopyBlock, { text: "echo hi", label: "cmd", copied: false, onCopy: () => {} }),
  );
}

describe("React integration with real components", () => {
  test("re-renders mounted hooks and UI components live when switching locales and registering translations", async () => {
    let loadCalls = 0;
    registerLocaleLoader("zh-CN", async () => {
      loadCalls += 1;
      return {
        "Needs you": "需要你处理",
        "{count} needs you": "{count} 个需要你处理",
        "{count} needs you, open the next": "{count} 个需要你处理，打开下一个",
        "Open the next terminal that needs you": "打开下一个需要你处理的终端",
        Copy: "复制",
        Copied: "已复制",
      };
    });

    const h = createDomHarness();
    const originalHTMLElement = Object.getOwnPropertyDescriptor(globalThis, "HTMLElement");
    Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: FakeElement });
    if (h.doc.defaultView !== null) Object.assign(h.doc.defaultView, { HTMLElement: FakeElement });
    const root = createRoot(h.container as unknown as Element);
    try {
      await setLocalePreference("en");
      await act(async () => root.render(createElement(ReactProbe)));

      const initialText = readText(h.container);
      expect(initialText).toContain("en/en:Greeting user");
      expect(initialText).toContain("Needs you");
      expect(initialText).toContain("3 needs you");
      expect(initialText).toContain("Copy");
      expect(loadCalls).toBe(0);

      await act(async () => {
        await setLocalePreference("zh-CN");
      });

      const zhText = readText(h.container);
      expect(loadCalls).toBe(1);
      expect(zhText).toContain("zh-CN/zh-CN:Greeting user");
      expect(zhText).toContain("需要你处理");
      expect(zhText).toContain("3 个需要你处理");
      expect(zhText).toContain("复制");
      expect(zhText).toContain("已复制");

      // Incremental translation registration also triggers live re-render.
      await act(async () => {
        registerTranslations("zh-CN", { "Greeting {who}": "你好 {who}" });
      });
      expect(readText(h.container)).toContain("zh-CN/zh-CN:你好 user");

      // Switching back to English restores original wording immediately.
      await act(async () => {
        await setLocalePreference("en");
      });
      const backToEn = readText(h.container);
      expect(backToEn).toContain("en/en:Greeting user");
      expect(backToEn).toContain("Needs you");
      expect(backToEn).toContain("3 needs you");
      expect(backToEn).toContain("Copy");
    } finally {
      await act(async () => root.unmount());
      restoreGlobal("HTMLElement", originalHTMLElement);
      h.teardown();
    }
  });
});
