import { registerTranslations, setLocalePreference } from "@doriface/ui";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { hostFailure } from "../connection/host-failure.ts";
import { CrashScreen } from "../crash/crash-screen.tsx";
import { ZH_CN_FLOWS } from "../i18n/locales/zh-CN-flows.ts";
import { OAuthAuthorizeView, type OAuthAuthorizeController } from "../oauth/oauth-authorize.tsx";
import { InstallGuideCard, installHostCommand } from "./install-guide-card.tsx";
import { JoinLanding } from "./join-landing.tsx";
import { MESH_PAIR_COMMAND, MeshJoinGuide } from "./mesh-join-guide.tsx";
import { type StorageMark, storageMarkStore } from "../storage/storage-mark.ts";
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from "@tanstack/react-router";

test("a stranger with empty storage is offered Join a mesh, existing-mesh guide, Paste invite, then install guide", () => {
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const html = renderToStaticMarkup(
    <RouterContextProvider router={router}>
      <JoinLanding />
    </RouterContextProvider>,
  );
  expect(html).toContain("Join a mesh");
  expect(html).toContain("Already have a mesh? Get an invite");
  expect(html).toContain(MESH_PAIR_COMMAND);
  expect(html).toContain("Connect a device → Phone or browser");
  expect(html).toContain("Paste invite");
  expect(html).toContain("No mesh yet? Set up your first machine");
  expect(html).toContain("curl -fsSL https://dori.ninehills.tech | sh");
  expect(html).toContain('href="/get"');
  expect(html).toContain('href="/dl/mac-arm64.dmg"');
  expect(html).toContain('href="/dl/mac-x64.dmg"');
  expect(html).toContain('href="/dl/linux-x64.AppImage"');
  expect(html).toContain('href="/dl/linux-x64.deb"');
  expect(html).toContain('href="/dl/win-x64.exe"');
  expect(html).toContain('href="/dl/host-linux-x64"');
  expect(html).toContain('href="/dl/host-linux-arm64"');
  expect(html).toContain('href="/dl/host-mac-arm64"');
  expect(html).toContain('href="/dl/host-mac-x64"');
  expect(html).not.toContain("Pair it again");
  // Existing-mesh join flow appears before the first-machine install/download card.
  const guideIdx = html.indexOf('data-slot="mesh-join-guide"');
  const pasteIdx = html.indexOf("Paste invite");
  const installIdx = html.indexOf('data-slot="install-guide-card"');
  expect(guideIdx).toBeGreaterThan(-1);
  expect(pasteIdx).toBeGreaterThan(guideIdx);
  expect(installIdx).toBeGreaterThan(pasteIdx);
});

test("MeshJoinGuide shows both desktop and CLI mesh pair instructions", () => {
  const html = renderToStaticMarkup(<MeshJoinGuide />);
  expect(html).toContain("Already have a mesh? Get an invite");
  expect(html).toContain("Connect a device → Phone or browser");
  expect(html).toContain(MESH_PAIR_COMMAND);
  expect(html).toContain(">Copy<");
});

test("InstallGuideCard renders the configured origin command, copy button, download links, and /get link", () => {
  expect(installHostCommand("https://term.example.org")).toBe("curl -fsSL https://term.example.org | sh");
  const html = renderToStaticMarkup(<InstallGuideCard origin="https://term.example.org" />);
  expect(html).toContain("No mesh yet? Set up your first machine");
  expect(html).toContain("curl -fsSL https://term.example.org | sh");
  expect(html).toContain(">Copy<");
  expect(html).toContain('href="/get"');
  expect(html).toContain("8-character pairing code");
  expect(html).toContain("doriface-host mesh join");
  expect(html).toContain("macOS (Apple Silicon)");
  expect(html).toContain('href="/dl/mac-arm64.dmg"');
  expect(html).toContain('href="/dl/mac-x64.dmg"');
  expect(html).toContain('href="/dl/linux-x64.AppImage"');
  expect(html).toContain('href="/dl/linux-x64.deb"');
  expect(html).toContain('href="/dl/win-x64.exe"');
  expect(html).toContain('href="/dl/host-linux-x64"');
  expect(html).toContain('href="/dl/host-linux-arm64"');
  expect(html).toContain('href="/dl/host-mac-arm64"');
  expect(html).toContain('href="/dl/host-mac-x64"');
});

function render(): string {
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return renderToStaticMarkup(
    <RouterContextProvider router={router}>
      <JoinLanding />
    </RouterContextProvider>,
  );
}

test.each([
  { mark: { kind: "new" }, shown: null },
  { mark: { kind: "cleared", container: "app", kept: "kept" }, shown: "cleared-app" },
  { mark: { kind: "cleared", container: null, kept: null }, shown: "cleared" },
  { mark: { kind: "cleared", container: "tab", kept: "best-effort" }, shown: "cleared-tab" },
  { mark: { kind: "sibling", from: "tab" }, shown: "sibling-tab" },
  { mark: { kind: "sibling", from: "app" }, shown: "sibling-app" },
] satisfies { mark: StorageMark; shown: string | null }[])(
  "Join a mesh for an empty launch with mark $mark shows $shown",
  ({ mark, shown }) => {
    storageMarkStore.set(mark);
    const html = render();
    storageMarkStore.set({ kind: "new" });
    expect(html).toContain("Join a mesh");
    const found = /data-storage-mark="([a-z-]+)"/.exec(html)?.[1] ?? null;
    expect(found).toBe(shown);
  },
);

test("renders unpaired landing, OAuth authorize, host failure, and crash screens in zh-CN with a locale toggle", async () => {
  registerTranslations("zh-CN", ZH_CN_FLOWS);
  await setLocalePreference("zh-CN");
  try {
    const landingHtml = render();
    expect(landingHtml).toContain("data-locale-toggle");
    expect(landingHtml).toContain("加入集群");
    expect(landingHtml).toContain("已有集群？获取邀请");
    expect(landingHtml).toContain("连接设备 → 手机或浏览器");
    expect(landingHtml).toContain("粘贴邀请");
    expect(landingHtml).toContain("还没有集群？配置你的第一台机器");
    expect(landingHtml).toContain("全部下载与校验和");
    expect(landingHtml).toContain("桌面端：");
    expect(landingHtml).toContain("主机 CLI：");

    const oauthController: OAuthAuthorizeController = {
      phase: {
        kind: "ready",
        info: {
          clientId: "client_1",
          clientName: "ChatGPT",
          redirectUri: "https://chatgpt.com/oauth/callback",
          suggestedDeviceName: "chatgpt-mcp",
          state: "st_1",
          scope: "mcp",
          resource: "https://dori.ninehills.tech/mcp",
          pinnedMeshId: null,
        },
      },
      paired: false,
      deviceName: "chatgpt-mcp",
      deviceNameError: undefined,
      inviteText: "",
      inviteError: undefined,
      dialing: false,
      actionError: undefined,
      setDeviceName: () => {},
      setInviteText: () => {},
      approveConnected: async () => {},
      submitInvite: async () => {},
      confirmCode: async () => {},
      deny: async () => {},
      retry: () => {},
    };
    const oauthHtml = renderToStaticMarkup(<OAuthAuthorizeView controller={oauthController} />);
    expect(oauthHtml).toContain("data-locale-toggle");
    expect(oauthHtml).toContain("授权 ChatGPT");
    expect(oauthHtml).toContain("完成后将返回 chatgpt.com");
    expect(oauthHtml).toContain("允许访问集群内所有机器的终端、命令与文件");
    expect(oauthHtml).toContain("集群邀请链接或 8 位配对码");
    expect(oauthHtml).toContain(">继续<");
    expect(oauthHtml).toContain(">拒绝<");

    expect(hostFailure(Object.assign(new Error("offline"), { code: 4404 }))).toBe(
      "主机当前未连接。请确认该电脑已唤醒且 doriface-host 正在运行。",
    );

    const crashHtml = renderToStaticMarkup(<CrashScreen error={new Error("boom")} />);
    expect(crashHtml).toContain("Doriterm 渲染中断");
    expect(crashHtml).toContain("重新加载");
    expect(crashHtml).toContain("复制详情");
  } finally {
    await setLocalePreference("system");
  }
});

test("ZH_CN_FLOWS preserves exact placeholder names for every template key", () => {
  const placeholderRe = /\{(\w+)\}/g;
  for (const [english, chinese] of Object.entries(ZH_CN_FLOWS)) {
    const enVars = [...english.matchAll(placeholderRe)].map((m) => m[1]).toSorted();
    const zhVars = [...chinese.matchAll(placeholderRe)].map((m) => m[1]).toSorted();
    expect(zhVars).toEqual(enVars);
  }
});
