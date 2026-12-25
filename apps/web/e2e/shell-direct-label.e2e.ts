import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { type FakeRelayHost, startFakeRelayHost } from "./relay-route.ts";

// #1435 item 1: the desktop shell's connection path label in the status bar. A regular browser stays Relay-only,
// while the desktop shell (with its main-process ciphertext forwarder) probes direct candidates and hot-switches to
// Direct once the host's `/v1/e2ee` listener answers.
test.use({ serviceWorkers: "block" });

const SETTINGS_KEY = "doriface.connection";
/** The saved Direct address: another machine, so the page cannot dial it itself and asks the forwarder. */
const DIRECT_ADDRESS = "ws://studio.lan:7681/v1/e2ee";

/** Pairs over the relay, then keeps those settings across loads with the Direct address added. */
async function pairWithDirectAddress(page: Page, host: FakeRelayHost): Promise<void> {
  await host.route(page);
  await page.goto(await host.pairingLink());
  await page.getByRole("button", { name: "They match" }).click({ timeout: 30_000 });
  await expect(page.getByRole("status").getByText("Paired")).toBeVisible({ timeout: 30_000 });
  const paired = await page.evaluate((key) => localStorage.getItem(key), SETTINGS_KEY);
  if (paired === null) throw new Error("pairing saved no connection");
  const parsed: unknown = JSON.parse(paired);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error("pairing saved no connection settings");
  const settings: Record<string, unknown> = {};
  for (const key of Object.keys(parsed)) settings[key] = Reflect.get(parsed, key);
  settings["directUrl"] = DIRECT_ADDRESS;
  const seeded: readonly [string, string] = [SETTINGS_KEY, JSON.stringify(settings)];
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), seeded);
}

/**
 * The shell's forwarder, stubbed: `forward` is what each forward answers. The targets the page asks to forward are kept
 * on the window, so the spec can verify which candidates were probed.
 */
async function withForwarder(page: Page, forward: { readonly url: string }) {
  await page.addInitScript((answer) => {
    const targets: string[] = [];
    const recorded = { targets, atBoot: undefined as string[] | undefined };
    Reflect.set(window, "__directTargets", recorded);
    Reflect.set(window, "doriface", {
      // The desktop boot path requires this method. The paired relay session should never call it.
      startLocalHost: () => {
        throw new Error("unexpected local host start");
      },
      // The first window paint ends synchronous desktop setup. Later store updates also report a target.
      setWindowBackground: () => {
        recorded.atBoot ??= [...targets];
      },
      setDirectTarget: (target: string) => {
        if (target !== "") targets.push(target);
        return Promise.resolve(true);
      },
      forwardDirect: (target?: string) => {
        if (typeof target === "string" && target !== "") targets.push(target);
        return Promise.resolve(answer);
      },
      cancelDirectForward: () => Promise.resolve(true),
    });
  }, forward);
}

const directTargets = (page: Page) =>
  page.evaluate(() => Reflect.get(window, "__directTargets") as { targets: string[]; atBoot?: string[] });

test.describe("the desktop shell's connection path label (#1435)", () => {
  let host: FakeRelayHost;
  test.beforeAll(async () => {
    test.setTimeout(60_000);
    host = await startFakeRelayHost({ direct: true });
  });
  test.afterAll(async () => host.stop());

  test("the desktop shell opens on Relay and automatically hot-switches to Direct when the forwarder reaches the host", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await pairWithDirectAddress(page, host);
    await withForwarder(page, { url: host.directUrl });
    await page.goto("/");
    const path = page.locator("[data-connection-path]");
    await expect(path).toHaveAttribute("data-connection-path", "direct", { timeout: 30_000 });
    await expect(path).toHaveText(/^(Direct|Local)$/);
    const { targets } = await directTargets(page);
    expect(Array.isArray(targets) && targets.length > 0).toBe(true);
  });

  test("a regular browser without the desktop forwarder stays Relay and never dials the direct listener", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await pairWithDirectAddress(page, host);
    const sockets: string[] = [];
    page.on("websocket", (socket) => sockets.push(socket.url()));
    await page.goto("/");
    const path = page.locator("[data-connection-path]");
    await expect(path).toHaveAttribute("data-connection-path", "relay", { timeout: 30_000 });
    await expect(path).toHaveText("Relay");
    expect(sockets).not.toContain(host.directUrl);
  });
});
