import { getLocale, getLocalePreference, LOCALE_STORAGE_KEY, setLocalePreference, t, type Locale } from "@doriface/ui";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { initWebI18n } from "../i18n/init.ts";
import { AgentInvite } from "./agent-invite.tsx";
import { matchSettings } from "./setting-rows.ts";
import { FromTerminalDetails } from "./settings-body.tsx";
import { findRow } from "./settings-hits.tsx";
import { matchSections } from "./settings-search.ts";
import { CONNECT_GROUP, SECTIONS } from "./settings-sections.tsx";
import { LocalMcpCard, RemoteMcpSection, remoteMcpUrl } from "./remote-mcp-section.tsx";

function FakeHtmlElement() {
  // Minimal constructor so `instanceof HTMLElement` works in Bun's non-DOM test runner.
}

class MemoryStorage {
  readonly #map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.#map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.#map.set(key, value);
  }
  removeItem(key: string): void {
    this.#map.delete(key);
  }
  clear(): void {
    this.#map.clear();
  }
}

describe("settings refactor & i18n integration", () => {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  let storage: MemoryStorage;
  let documentElement: { lang: string };

  beforeEach(async () => {
    storage = new MemoryStorage();
    documentElement = { lang: "en" };
    Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true, writable: true });
    Object.defineProperty(globalThis, "document", {
      value: { documentElement },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "navigator", {
      value: { language: "en-US", userAgent: "Mozilla/5.0" },
      configurable: true,
      writable: true,
    });
    await setLocalePreference("en");
  });

  afterEach(async () => {
    await setLocalePreference("en");
    if (originalLocalStorage !== undefined) Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
    if (originalDocument !== undefined) Object.defineProperty(globalThis, "document", originalDocument);
    else Reflect.deleteProperty(globalThis, "document");
    if (originalNavigator !== undefined) Object.defineProperty(globalThis, "navigator", originalNavigator);
    else Reflect.deleteProperty(globalThis, "navigator");
  });

  test("initWebI18n lazy-loads zh-CN, persists preference, updates <html lang>, and syncs desktop bridge", async () => {
    const synced: Locale[] = [];
    const scope = { doriface: { setLocale: (locale: Locale) => synced.push(locale) } };

    // System with English browser -> mounts synchronously as en
    storage.setItem(LOCALE_STORAGE_KEY, "system");
    expect(await initWebI18n(scope)).toBe("en");
    expect(documentElement.lang).toBe("en");
    expect(synced).toEqual(["en"]);
    expect(t("Language")).toBe("Language");

    // Live switch to zh-CN -> persists, updates <html lang>, syncs desktop, translates immediately
    expect(await setLocalePreference("zh-CN")).toBe("zh-CN");
    expect(storage.getItem(LOCALE_STORAGE_KEY)).toBe("zh-CN");
    expect(getLocalePreference()).toBe("zh-CN");
    expect(getLocale()).toBe("zh-CN");
    expect(documentElement.lang).toBe("zh-CN");
    expect(synced).toEqual(["en", "zh-CN"]);
    expect(t("Language")).toBe("语言");
    expect(t("Device behavior")).toBe("设备行为");
    expect(t("Updates & About")).toBe("更新与关于");

    // Switching to System under a Chinese browser resolves to zh-CN
    Object.defineProperty(globalThis, "navigator", {
      value: { language: "zh-CN", userAgent: "Mozilla/5.0" },
      configurable: true,
      writable: true,
    });
    expect(await setLocalePreference("system")).toBe("zh-CN");
    expect(storage.getItem(LOCALE_STORAGE_KEY)).toBe("system");
    expect(documentElement.lang).toBe("zh-CN");

    // Switching explicitly to English overrides Chinese OS locale
    expect(await setLocalePreference("en")).toBe("en");
    expect(storage.getItem(LOCALE_STORAGE_KEY)).toBe("en");
    expect(documentElement.lang).toBe("en");
    expect(synced).toEqual(["en", "zh-CN", "en"]);
    expect(t("Language")).toBe("Language");
  });

  test("bilingual search hits settings in both English and Chinese and resolves stable anchors", async () => {
    await initWebI18n({});
    await setLocalePreference("zh-CN");

    for (const [query, expectedSection, expectedAnchor] of [
      ["语言", "general", "setting-language"],
      ["language", "general", "setting-language"],
      ["主题", "appearance", "setting-appearance-mode"],
      ["theme", "appearance", "setting-appearance-mode"],
      ["更新", "general", "setting-update-channel"],
      ["update", "general", "setting-update-channel"],
      ["中继", "device", "setting-relay"],
      ["relay", "device", "setting-relay"],
      ["mcp", "mcp", "setting-remote-mcp-url"],
      ["预测", "terminal", "setting-predict-typing"],
      ["predict", "terminal", "setting-predict-typing"],
    ] as const) {
      const hits = matchSettings(query);
      expect(
        hits.some((hit) => hit.section === expectedSection && hit.anchor === expectedAnchor),
        query,
      ).toBe(true);
      expect(
        matchSections(SECTIONS, query).map((section) => section.id),
        query,
      ).toContain(expectedSection);
    }

    // findRow locates rows by stable anchor id even when UI text is in Chinese
    const fakeRow = {
      closest: () => fakeRow,
    } as unknown as HTMLElement;
    const originalHtmlElement = globalThis.HTMLElement;
    const FakeElement = FakeHtmlElement as unknown as typeof HTMLElement;
    Object.setPrototypeOf(fakeRow, FakeElement.prototype);
    (fakeRow as unknown as { closest: (selector: string) => unknown }).closest = (selector: string) =>
      selector === "[data-setting-hits]" ? null : fakeRow;
    Object.defineProperty(globalThis, "HTMLElement", { value: FakeElement, configurable: true, writable: true });
    Object.defineProperty(globalThis, "CSS", {
      value: { escape: (value: string) => value },
      configurable: true,
      writable: true,
    });
    try {
      const body = {
        querySelector: (selector: string) => (selector === '[id="setting-language"]' ? fakeRow : null),
        querySelectorAll: () => [],
      } as unknown as Element;
      const hit = matchSettings("语言").find((entry) => entry.anchor === "setting-language");
      expect(hit).toBeDefined();
      if (hit !== undefined) {
        expect(findRow(body, hit)).toBe(fakeRow);
      }
    } finally {
      Object.defineProperty(globalThis, "HTMLElement", {
        value: originalHtmlElement,
        configurable: true,
        writable: true,
      });
    }
  });

  test("MCP page renders Remote Cluster MCP endpoint + authorized OAuth clients, Local stdio card, and zero OmO", () => {
    expect(remoteMcpUrl("https://term.example.com")).toBe("https://term.example.com/mcp");
    expect(remoteMcpUrl("https://term.example.com/")).toBe("https://term.example.com/mcp");

    const remoteHtml = renderToStaticMarkup(
      <RemoteMcpSection
        joinedBrowser={false}
        origin="https://term.example.com"
        meshRevoke={null}
        devices={[
          {
            deviceId: "dev-1",
            displayName: "claude-desktop",
            clientName: "Claude",
            meshId: "mesh-1",
            hostId: "host-1",
            signPub: "pub-1",
            createdAt: Date.now() - 60_000,
            lastCallAt: Date.now() - 10_000,
            revokedAt: null,
          },
        ]}
      />,
    );
    expect(remoteHtml).toContain("Remote Cluster MCP (OAuth 2.1)");
    expect(remoteHtml).toContain("https://term.example.com/mcp");
    expect(remoteHtml).toContain("ChatGPT, Gemini, Claude, Cursor, or Antigravity");
    expect(remoteHtml).toContain("claude-desktop");
    expect(remoteHtml).toContain("Revoke");
    expect(remoteHtml.toLowerCase()).not.toContain("omo");

    const localHtml = renderToStaticMarkup(<LocalMcpCard joinedBrowser={false} hostId="h4xq9k2m" />);
    expect(localHtml).toContain("Local Host MCP (stdio)");
    expect(localHtml).toContain("Claude Code");
    expect(localHtml).toContain("Codex");
    expect(localHtml).toContain("Cursor");
    expect(localHtml).toContain("Other");
    expect(localHtml).toContain("h4xq9k2m");
    expect(localHtml.toLowerCase()).not.toContain("omo");
    expect(localHtml).not.toContain(".omo/agent/mcp.json");

    const inviteHtml = renderToStaticMarkup(
      <AgentInvite
        pair={async () => ({ state: "none" })}
        offer={{
          view: {
            kind: "offer",
            expired: false,
            offer: {
              code: "ABCD1234",
              link: "doriface://pair#p=abc",
              opens: "desktop",
              hostId: "h4xq9k2m",
              fingerprint: "aa bb cc dd",
              expiresAt: Date.now() + 600_000,
              slot: "registered",
              codeUsable: true,
            },
          },
          hostId: "h4xq9k2m",
          now: Date.now(),
          again: () => undefined,
        }}
      />,
    );
    expect(inviteHtml).toContain("Claude Code");
    expect(inviteHtml).toContain("Codex");
    expect(inviteHtml).toContain("Cursor");
    expect(inviteHtml.toLowerCase()).not.toContain("omo");
    expect(inviteHtml).not.toContain(".omo/agent/mcp.json");
  });

  test("Machines collapses From a terminal CLI by default and auto-expands when expandConnect is true", () => {
    const collapsed = renderToStaticMarkup(<FromTerminalDetails defaultOpen={false} />);
    expect(collapsed).toContain(`id="${CONNECT_GROUP}"`);
    expect(collapsed).not.toContain(`<details id="${CONNECT_GROUP}" open=""`);
    expect(collapsed).toContain("From a terminal");

    const expanded = renderToStaticMarkup(<FromTerminalDetails defaultOpen />);
    expect(expanded).toContain(`<details id="${CONNECT_GROUP}" open=""`);
    expect(expanded).toContain("Open an invite on your host");
  });
});
