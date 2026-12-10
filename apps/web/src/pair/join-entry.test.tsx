import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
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
